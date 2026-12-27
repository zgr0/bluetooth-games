import { describe, expect, it } from 'vitest';

import { encodeHello, encodeReject } from '../../protocol/codec';
import { MAX_FRAME, PacketType, PROTOCOL_VERSION, RoleIntent, type RoleIntentId } from '../../protocol/constants';
import { hashName } from '../../protocol/joinTicket';
import { ProtocolSession } from '../../protocol/session';
import { createFakeWorld, type FakePhone } from '../../transport/fake/FakeNearby';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { ClassicDevice, Nearby, NearbyError, PeerConnector } from '../../transport/Nearby';
import type { Transport } from '../../transport/Transport';
import { JoinFlow, type JoinState } from '../room/joinFlow';
import { Room } from '../room/room';
import { RefuseReason, RoomCodec, RoomMsgType } from '../room/roomMessages';
import { TickLoop } from '../tickLoop';
import { CODE, oneMove } from './roomHarness';

const PROFILES = ['good', 'typical', 'bad'] as const;
const NAME = "Ayşe'nin Pixel'i";
const GUEST = '99:99';
const SWEEP_MS = 12_000;
/** The fake reports the phones it sees this long after discovery starts. */
const REPORT_MS = 300;
const CONNECT_FAILED = { kind: 'session', failure: { kind: 'connect_failed' } };
const lobby = new RoomCodec();

type Setup = {
  options?: ProfileName;
  seed?: number;
  /** Runs right after a state was noted. */
  onState?: (s: JoinState, flow: JoinFlow) => void;
  wrapNearby?: (n: Nearby) => Nearby;
};

/** A guest with a ticket for the phone called NAME, and as many other phones as a test wants. */
function setup(o: Setup = {}) {
  const seed = o.seed ?? 1;
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed, options: o.options ?? 'good' });
  const loops: TickLoop[] = [];
  const rooms: Room[] = [];
  const drive = (onTick: (tick: number) => void) => {
    const loop = new TickLoop({ timer: sched, onTick });
    loop.start();
    loops.push(loop);
    return loop;
  };
  let stream = 10;
  const entropy = () => {
    const rng = new Xorshift32(deriveSeed(seed, stream++));
    return () => rng.nextU32();
  };

  // --- the other phones ---
  const phone = (address: string, name = NAME): FakePhone => {
    const p = world.phone(name, address);
    p.makeVisible(() => {});
    return p;
  };
  const hostOn = (p: FakePhone, code = CODE): Room => {
    const room = new Room({
      role: 'host', code, clientId: 1, nickname: 'Ayşe', powerSave: false,
      connector: p.listen(), clock: sched, entropy: entropy(), games: [oneMove()],
    });
    rooms.push(room);
    drive((t) => room.tick(t));
    return room;
  };
  /** Listens again after every caller, and does with each connection what the test says. */
  const answering = (p: FakePhone, serve: (t: Transport) => void) => {
    const listener = p.listen();
    const listen = () => {
      const t = listener.open();
      serve(t);
      t.onStateChange((s) => {
        if (s === 'disconnected') sched.after(1, listen);
      });
      t.connect();
    };
    listen();
  };
  /** The same with a session, which says `messages` once established. Returns the types of what it hears. */
  const speaking = (p: FakePhone, messages: readonly Uint8Array[], roleIntent: RoleIntentId = RoleIntent.HOST) => {
    const heard: number[] = [];
    let s: ProtocolSession | null = null;
    drive((t) => s?.pump(t));
    answering(p, (transport) => {
      const mine = new ProtocolSession({ transport, clock: sched, roleIntent, entropy: entropy() });
      s = mine;
      mine.onEstablished(() => {
        for (const m of messages) mine.sendReliable(m);
      });
      mine.onReliable((b, off) => heard.push(b[off]!));
      mine.start();
    });
    return heard;
  };

  // --- the guest ---
  const states: JoinState[] = [];
  const errors: unknown[] = [];
  /** Per discovery: when it started and ended. Per dial: when and whom. */
  const discoveries: { from: number; to: number }[] = [];
  const dials: { at: number; address: string }[] = [];
  let disposed = 0;
  let clashes = 0;
  const open = () => dials.length - disposed;
  const guestPhone = world.phone('Guest', GUEST);
  const inner = o.wrapNearby?.(guestPhone) ?? guestPhone;
  const nearby: Nearby = {
    ...inner,
    discover: (onDevice, onDone) => {
      if (open() > 0) clashes++;
      const d = { from: sched.now(), to: -1 };
      const end = () => {
        if (d.to < 0) d.to = sched.now();
      };
      discoveries.push(d);
      const stop = inner.discover(onDevice, (e) => {
        end();
        onDone(e);
      });
      return () => {
        end();
        stop();
      };
    },
    dial: (address): PeerConnector => {
      if (open() > 0 || discoveries.some((d) => d.to < 0)) clashes++;
      dials.push({ at: sched.now(), address });
      const c = inner.dial(address);
      let done = false;
      return {
        open: () => c.open(),
        dispose: () => {
          if (!done) disposed++;
          done = true;
          c.dispose();
        },
      };
    },
  };
  /** The ticks each of the guest's rooms was given. */
  const ticks: number[][] = [];
  let joined: Room | null = null;
  const flow: JoinFlow = new JoinFlow({
    nearby,
    ticket: { code: CODE, nameHash: hashName(NAME) },
    makeRoom: (connector) => {
      const room = new Room({
        role: 'guest', code: CODE, clientId: 2, nickname: 'Işıl', powerSave: false,
        connector, clock: sched, entropy: entropy(), games: [oneMove()],
      });
      const seen: number[] = [];
      const tick = room.tick.bind(room);
      room.tick = (t) => {
        seen.push(t);
        tick(t);
      };
      ticks.push(seen);
      rooms.push(room);
      return room;
    },
    onState: (s) => {
      states.push(s);
      if (s.kind === 'joined') joined = s.room;
      o.onState?.(s, flow);
    },
  });
  /** What an owner does: one of the two, every tick. */
  let guestLoop: TickLoop | null = null;
  let leaving: Room | null = null;
  /** Cancel, and tick what is handed over until its goodbye is out. */
  const cancel = (): Room | null => (leaving = flow.cancel());
  const start = () => {
    sched.advanceBy(200); // the others are visible by now
    guestLoop = drive((t) => {
      try {
        if (leaving) {
          leaving.tick(t);
          if (leaving.session() !== null) return;
          leaving.dispose();
          leaving = null;
        } else if (joined) joined.tick(t);
        else flow.tick(t);
      } catch (e) {
        errors.push(e);
      }
    });
  };

  const run = (ms: number) => sched.advanceBy(ms);
  const last = () => states.at(-1);
  const kinds = () => states.map((s) => s.kind);
  const over = () => last()?.kind === 'joined' || last()?.kind === 'failed';
  const finish = (maxMs = 90_000) => {
    const end = sched.now() + maxMs;
    while (!over() && sched.now() < end) run(5);
    expect(over()).toBe(true);
    expect(clashes).toBe(0);
    return last()!;
  };
  /** The flow has let go of everything. Its loop may go on: it has to be harmless. */
  const expectQuiet = () => {
    const seen = states.length;
    const [d, c] = [discoveries.length, dials.length];
    run(30_000);
    expect(states).toHaveLength(seen);
    expect([discoveries.length, dials.length]).toEqual([d, c]);
    expect(discoveries.every((x) => x.to >= 0)).toBe(true);
    expect(open()).toBe(0);
  };
  /** Nothing of the guest's is left on the scheduler. Only for tests in which no other phone does anything. */
  const pendingAfterStop = () => {
    for (const l of loops) l.stop();
    return sched.pending();
  };
  const reason = () => {
    const s = last();
    return s?.kind === 'failed' ? s.reason : null;
  };

  return {
    sched, world, phone, hostOn, answering, speaking, guestPhone, flow, states, errors, discoveries, dials, ticks, rooms,
    start, run, cancel, last, kinds, finish, expectQuiet, pendingAfterStop, reason, open, clashes: () => clashes,
    guestLoop: () => guestLoop!,
  };
}

type World = ReturnType<typeof setup>;

const frame = (write: (b: Uint8Array) => number): Uint8Array => {
  const b = new Uint8Array(MAX_FRAME);
  return b.slice(0, write(b));
};
/** Says `bytes` as soon as somebody has called. */
const saying = (bytes: Uint8Array) => (t: Transport) => {
  t.onStateChange((s) => {
    if (s === 'connected') t.send(bytes);
  });
};
const joinedRoom = (w: World): Room => {
  const s = w.finish();
  if (s.kind !== 'joined') throw new Error(`not joined: ${JSON.stringify(s)}`);
  return s.room;
};

describe('JoinFlow: finding the host', () => {
  it.each(PROFILES)('%s: finds the host by the hash of its name and joins', (options) => {
    for (let seed = 1; seed <= 15; seed++) {
      const w = setup({ options, seed });
      w.phone('00:01', 'JBL Speaker');
      const host = w.hostOn(w.phone('00:02'));
      w.phone('00:03', 'Pixel');
      w.start();
      const room = joinedRoom(w);
      expect(w.kinds()).toEqual(['searching', 'connecting', 'joined']);
      expect(w.dials.map((d) => d.address)).toEqual(['00:02']);
      expect(room.view()).toMatchObject({ stage: 'lobby', peer: { nickname: 'Ayşe' } });
      w.run(500);
      expect(host.view()).toMatchObject({ stage: 'lobby', peer: { nickname: 'Işıl' } });
      expect(w.discoveries).toHaveLength(1);
    }
  });

  it('two phones with the same name: refused by one, joins the other', () => {
    const w = setup();
    const stranger = w.hostOn(w.phone('00:01'), 'AAAA');
    w.hostOn(w.phone('00:02'));
    w.start();
    const room = joinedRoom(w);
    expect(room.view().stage).toBe('lobby');
    expect(w.dials.map((d) => d.address)).toEqual(['00:01', '00:02']);
    expect(w.discoveries).toHaveLength(1); // both were seen in it
    expect(w.kinds()).toEqual(['searching', 'connecting', 'joined']);
    expect(stranger.view()).toMatchObject({ stage: 'connecting', end: null });
    expect(w.open()).toBe(1);
  });

  it.each(['typical', 'bad'] as const)('%s: finds the friend behind a phone with the same name', (options) => {
    for (let seed = 1; seed <= 15; seed++) {
      const w = setup({ options, seed });
      w.hostOn(w.phone('00:01'), 'AAAA');
      w.hostOn(w.phone('00:02'));
      w.start();
      joinedRoom(w);
      expect(w.dials.at(-1)!.address).toBe('00:02');
      expect(w.open()).toBe(1);
    }
  });

  it('three phones with the same name: one refuses, one does not answer, the third is the friend', () => {
    for (const friend of ['00:01', '00:02', '00:03']) {
      const w = setup();
      const others = ['00:01', '00:02', '00:03'].filter((a) => a !== friend);
      w.hostOn(w.phone(others[0]!), 'AAAA');
      w.phone(others[1]!); // visible, but no app is listening
      w.hostOn(w.phone(friend));
      w.start();
      joinedRoom(w);
      expect(w.dials.at(-1)!.address).toBe(friend);
      expect(w.discoveries).toHaveLength(1);
      expect(w.open()).toBe(1);
    }
  });

  it('host not visible: not_found after two sweeps', () => {
    const w = setup();
    w.world.phone(NAME, '00:01');
    w.phone('00:02', 'Pixel');
    w.start();
    w.finish();
    expect(w.kinds()).toEqual(['searching', 'failed']);
    expect(w.reason()).toBe('not_found');
    expect(w.discoveries.map((d) => d.to - d.from)).toEqual([SWEEP_MS, SWEEP_MS]);
    expect(w.dials).toEqual([]);
    expect(w.pendingAfterStop()).toBe(0);
  });

  it("the friend's phone shows up only in the second sweep", () => {
    const w = setup();
    const p = w.world.phone(NAME, '00:01');
    w.hostOn(p);
    w.start();
    w.run(5000);
    p.makeVisible(() => {});
    joinedRoom(w);
    expect(w.discoveries).toHaveLength(2);
    expect(w.kinds()).toEqual(['searching', 'connecting', 'joined']);
  });

  it('the host is busy with a stranger at first: joined on the second sweep', () => {
    const w = setup();
    const p = w.phone('00:01');
    const host = w.hostOn(p);
    // Connects and says no hello, until the host hangs up on it.
    const t = w.world.phone('Stranger', '00:05').dial('00:01').open();
    const s = new ProtocolSession({ transport: t, clock: w.sched, roleIntent: RoleIntent.GUEST, entropy: () => 7 });
    const loop = new TickLoop({ timer: w.sched, onTick: (n) => s.pump(n) });
    loop.start();
    s.start();
    t.connect();
    w.start();
    joinedRoom(w);
    expect(w.kinds()).toEqual(['searching', 'connecting', 'searching', 'connecting', 'joined']);
    expect(w.dials.map((d) => d.address)).toEqual(['00:01', '00:01']);
    expect(s.state()).toBe('failed');
    w.run(500);
    expect(host.view().peer!.nickname).toBe('Işıl');
  });
});

describe('JoinFlow: phones that cannot be reached', () => {
  it('one that is found over and over is dialled once per sweep, then the search ends with its failure', () => {
    const w = setup();
    w.phone('00:01');
    w.start();
    w.finish();
    expect(w.reason()).toEqual(CONNECT_FAILED);
    expect(w.kinds()).toEqual(['searching', 'connecting', 'searching', 'connecting', 'searching', 'failed']);
    expect(w.dials).toHaveLength(2);
    // A sweep that was stopped for the dial is started again and then runs to its end.
    expect(w.discoveries).toHaveLength(4);
    const lengths = w.discoveries.map((d) => d.to - d.from);
    expect([lengths[1], lengths[3]]).toEqual([SWEEP_MS, SWEEP_MS]);
    for (const i of [0, 2]) expect(lengths[i]).toBeLessThan(REPORT_MS + 20);
    expect(w.pendingAfterStop()).toBe(0);
  });

  it.each<[string, (w: World, p: FakePhone) => void, unknown]>([
    ['never answers the handshake', (w, p) => w.answering(p, () => {}), 'handshake_timeout'],
    ['never says hello', (w, p) => w.speaking(p, []), 'peer_unresponsive'],
    [
      'hangs up',
      (w, p) => w.answering(p, (t) => t.onStateChange((s) => { if (s === 'connected') w.sched.after(40, () => t.disconnect()); })),
      'link_lost',
    ],
  ])('one that %s is tried again in the second sweep', (_name, serve, kind) => {
    const w = setup();
    serve(w, w.phone('00:01'));
    w.start();
    w.finish();
    expect(w.reason()).toEqual({ kind: 'session', failure: { kind } });
    expect(w.dials).toHaveLength(2);
    expect(w.dials[1]!.at - w.dials[0]!.at).toBeGreaterThan(SWEEP_MS);
    w.expectQuiet();
  });

  it('the last failure counts', () => {
    const w = setup();
    w.phone('00:01');
    w.answering(w.phone('00:02'), () => {});
    w.start();
    w.finish();
    expect(w.reason()).toEqual({ kind: 'session', failure: { kind: 'handshake_timeout' } });
    expect(w.dials.map((d) => d.address)).toEqual(['00:01', '00:02', '00:01', '00:02']);
  });

  it('one that was reached in the end, and was somebody else, was not the friend: not_found', () => {
    const w = setup();
    const p = w.phone('00:01');
    w.start();
    w.run(5000);
    expect(w.dials).toHaveLength(1);
    w.hostOn(p, 'AAAA');
    w.finish();
    expect(w.dials).toHaveLength(2);
    expect(w.reason()).toBe('not_found');
  });

  it('one that is gone in the second sweep still counts as found', () => {
    const w = setup();
    w.phone('00:01');
    w.run(295_000); // it stays visible for 300 s
    w.start();
    w.finish();
    expect(w.dials).toHaveLength(1);
    expect(w.discoveries).toHaveLength(3);
    expect(w.reason()).toEqual(CONNECT_FAILED);
  });
});

describe('JoinFlow: the wrong phone', () => {
  const reject = frame((b) => encodeReject(b, 0, 0, 99, PROTOCOL_VERSION));
  const hello = (magic: number) => {
    const b = frame((x) => encodeHello(x, 0, 0, PROTOCOL_VERSION, RoleIntent.HOST, 1));
    b[6] = magic;
    return b;
  };

  it.each<[string, (w: World, p: FakePhone) => void]>([
    ['refuses the code', (w, p) => w.hostOn(p, 'AAAA')],
    ['has another code itself', (w, p) => w.speaking(p, [lobby.hello('AAAA', 9, false, 'Stranger').slice()])],
    ['talks nonsense', (w, p) => w.speaking(p, [Uint8Array.of(0x60, 1, 2)])],
    ['is a guest too', (w, p) => w.speaking(p, [], RoleIntent.GUEST)],
    ['rejects us', (w, p) => w.answering(p, saying(reject))],
    ['is no phone of ours', (w, p) => w.answering(p, saying(hello(0x00)))],
  ])('one that %s is dialled once and never again', (_name, serve) => {
    const w = setup();
    serve(w, w.phone('00:01'));
    w.start();
    w.finish();
    expect(w.reason()).toBe('not_found');
    expect(w.dials).toHaveLength(1);
    w.expectQuiet();
  });

  it('does not keep the friend out who comes later', () => {
    const w = setup();
    w.hostOn(w.phone('00:01'), 'AAAA');
    const p = w.world.phone(NAME, '00:02');
    w.hostOn(p);
    w.start();
    w.run(5000);
    p.makeVisible(() => {});
    joinedRoom(w);
    expect(w.dials.map((d) => d.address)).toEqual(['00:01', '00:02']);
  });
});

describe('JoinFlow: what ends the search', () => {
  it('Bluetooth off: failed with bluetooth_off', () => {
    const w = setup();
    w.hostOn(w.phone('00:01'));
    w.guestPhone.fail('bluetooth_off');
    w.start();
    w.run(40);
    expect(w.kinds()).toEqual(['searching', 'failed']);
    expect(w.reason()).toBe('bluetooth_off');
    w.expectQuiet();
  });

  it.each(['permission_denied', 'scan_failed'] as const)('%s in the second sweep ends it there', (kind) => {
    const w = setup();
    w.phone('00:01'); // a failure to connect is no longer the news
    w.start();
    w.run(SWEEP_MS);
    w.guestPhone.fail(kind);
    w.finish();
    expect(w.reason()).toBe(kind);
    expect(w.dials).toHaveLength(1);
    expect(w.pendingAfterStop()).toBe(0);
  });

  it('newer app on the host: failed with version_mismatch, no second try', () => {
    const w = setup();
    const heard: number[] = [];
    w.answering(w.phone('00:01'), (t) => {
      t.onReceive((b) => heard.push(b[1]!));
      saying(frame((b) => encodeHello(b, 0, 0, PROTOCOL_VERSION + 1, RoleIntent.HOST, 1)))(t);
    });
    w.hostOn(w.phone('00:02')); // same name, but the first one is one of ours: tell the player
    w.start();
    w.finish();
    expect(w.reason()).toEqual({
      kind: 'session',
      failure: { kind: 'version_mismatch', localVersion: PROTOCOL_VERSION, remoteVersion: PROTOCOL_VERSION + 1 },
    });
    expect(w.kinds()).toEqual(['searching', 'connecting', 'failed']);
    w.expectQuiet();
    expect(w.dials).toHaveLength(1);
    expect(heard.at(-1)).toBe(PacketType.REJECT); // the host's player is told too
  });

  it.each<[string, Uint8Array, unknown]>([
    ['is busy', lobby.refuse(RefuseReason.BUSY).slice(), { kind: 'refused', reason: 'busy' }],
    ['leaves', lobby.bye().slice(), { kind: 'peer_left' }],
  ])('a host that %s: no second try', (_name, bytes, end) => {
    const w = setup();
    w.speaking(w.phone('00:01'), [bytes]);
    w.start();
    w.finish();
    expect(w.kinds()).toEqual(['searching', 'connecting', 'failed']);
    expect(w.reason()).toEqual(end);
    w.expectQuiet();
    expect(w.dials).toHaveLength(1);
  });
});

describe('JoinFlow: cancel', () => {
  it('stops discovery and hangs up, whatever is going on', () => {
    // Before the first tick, while searching, connecting, shaking hands, saying hello.
    for (let at = 0; at <= 520; at += 10) {
      const w = setup();
      const host = w.hostOn(w.phone('00:01'));
      w.start();
      w.run(at);
      if (w.last()?.kind === 'joined') break;
      const before = w.kinds();
      const goodbye = w.cancel();
      expect(w.flow.cancel()).toBeNull();
      expect(w.open()).toBe(goodbye === null ? 0 : 1);
      w.expectQuiet();
      expect(w.kinds()).toEqual(before);
      // The host is not stuck with us, and nothing of ours is left.
      expect(host.view().end).toEqual(goodbye === null ? null : { kind: 'peer_left' });
      host.dispose();
      expect(w.pendingAfterStop(), `cancelled after ${at} ms`).toBe(0);
    }
  });

  it.each(PROFILES)('%s: at any moment of a join, the host hears a goodbye or goes on waiting', (options) => {
    const ends = { left: 0, waiting: 0 };
    for (let seed = 1; seed <= 5; seed++) {
      for (let ticks = 0; ; ticks++) {
        const w = setup({ options, seed });
        const host = w.hostOn(w.phone('00:01'));
        w.start();
        while (w.dials.length === 0) w.run(1);
        w.run(ticks * 16);
        if (w.last()!.kind === 'joined') break;
        w.cancel();
        w.run(8000); // long enough to show as reconnecting
        const { stage, end } = host.view();
        const how = `seed ${seed}, cancelled ${ticks} ticks into the dial`;
        if (stage === 'ended') expect(end, how).toEqual({ kind: 'peer_left' });
        else expect(stage, how).toBe('connecting');
        ends[stage === 'ended' ? 'left' : 'waiting']++;
        expect(w.open(), how).toBe(0);
      }
    }
    expect(ends.left).toBeGreaterThan(0);
    expect(ends.waiting).toBeGreaterThan(0);
  });

  it('before the first tick: nothing was started, and no state is reported', () => {
    const w = setup();
    w.flow.cancel();
    w.start();
    w.expectQuiet();
    expect(w.states).toEqual([]);
    expect(w.discoveries).toEqual([]);
  });

  it('inside onState, at every state', () => {
    const all = ['searching', 'connecting', 'searching', 'connecting', 'searching', 'failed'] as const;
    for (const kind of ['searching', 'connecting', 'failed'] as const) {
      const w = setup({ onState: (s, flow) => { if (s.kind === kind) flow.cancel(); } });
      w.phone('00:01');
      w.start();
      w.run(60_000);
      expect(w.kinds()).toEqual(all.slice(0, all.indexOf(kind) + 1));
      expect(w.errors).toEqual([]);
      w.expectQuiet();
      expect(w.pendingAfterStop()).toBe(0);
    }
  });

  it('after joined it changes nothing: the room belongs to the owner', () => {
    for (const inside of [true, false]) {
      const w = setup({ onState: (s, flow) => { if (inside && s.kind === 'joined') flow.cancel(); } });
      const host = w.hostOn(w.phone('00:01'));
      w.start();
      const room = joinedRoom(w);
      w.flow.cancel();
      w.run(5000);
      expect([host.view().stage, room.view().stage]).toEqual(['lobby', 'lobby']);
      expect(room.view().link).toBe('ok');
      expect(w.kinds().at(-1)).toBe('joined');
    }
  });

  it('from a listener on the room, in the tick that reaches the lobby', () => {
    const w = setup();
    w.hostOn(w.phone('00:01'));
    w.start();
    while (w.dials.length === 0) w.run(5);
    w.rooms.at(-1)!.onChange(() => w.cancel());
    w.expectQuiet();
    expect(w.kinds()).toEqual(['searching', 'connecting']);
  });
});

describe('JoinFlow: a listener that throws', () => {
  it('does not stop the search, at whatever state', () => {
    const boom = new Error('listener bug');
    const w = setup({ onState: () => { throw boom; } });
    w.phone('00:01'); // cannot be reached, so every state but `joined` occurs
    w.start();
    w.finish();
    expect(w.kinds()).toEqual(['searching', 'connecting', 'searching', 'connecting', 'searching', 'failed']);
    expect(w.errors).toEqual(w.states.map(() => boom)); // the owner gets to see each of them
    expect(w.pendingAfterStop()).toBe(0);

    const q = setup({ onState: () => { throw boom; } });
    q.hostOn(q.phone('00:01'));
    q.start();
    const room = joinedRoom(q);
    q.run(5000);
    expect(q.kinds()).toEqual(['searching', 'connecting', 'joined']);
    expect(room.view()).toMatchObject({ stage: 'lobby', link: 'ok' });
  });
});

describe('JoinFlow: who ticks the room', () => {
  it('every tick once, from the dial on and across the hand-over', () => {
    for (const options of PROFILES) {
      const w = setup({ options });
      w.hostOn(w.phone('00:01'));
      w.start();
      joinedRoom(w);
      const atJoin = w.guestLoop().tick();
      const seen = w.ticks.at(-1)!;
      expect(seen.at(-1)).toBe(atJoin); // the flow has given it the tick in which it reports `joined`
      w.run(1000);
      expect(seen.at(-1)).toBeGreaterThan(atJoin + 50);
      expect(seen).toEqual(seen.map((_, i) => seen[0]! + i));
    }
  });

  it('a room that has ended is ticked until its goodbye is out, and then no more', () => {
    const w = setup();
    const heard = w.speaking(w.phone('00:01'), [lobby.hello('AAAA', 9, false, 'Stranger').slice()]);
    w.start();
    while (w.ticks.length === 0) w.run(5);
    const room = w.rooms.at(-1)!;
    while (room.view().stage !== 'ended') w.run(1);
    expect(w.last()!.kind).toBe('connecting');
    w.run(1000);
    expect(heard).toEqual([RoomMsgType.ROOM_HELLO, RoomMsgType.ROOM_BYE]);
    expect(room.session()).toBeNull();
    expect(w.last()!.kind).toBe('searching');
    const given = w.ticks[0]!.length;
    w.run(1000);
    expect(w.ticks[0]!.length).toBe(given);
  });

  it('a room that is in a match already when a late tick looks at it has been joined', () => {
    const w = setup();
    w.speaking(w.phone('00:01'), [
      lobby.hello(CODE, 1, false, 'Ayşe').slice(),
      lobby.gamePick(0xe1, 3).slice(),
      lobby.matchOpen(1, 0xe1, 1, 3, 0, 0).slice(),
    ]);
    w.start();
    while (w.rooms.at(-1)?.session()?.state() !== 'established') w.run(1);
    w.run(20); // our last word of the handshake goes out, then this phone is stuck for a moment
    w.guestLoop().stop();
    w.run(150);
    w.flow.tick(w.guestLoop().tick() + 9);
    expect(w.last()).toMatchObject({ kind: 'joined' });
    expect(w.rooms.at(-1)!.view().stage).toBe('match');
  });

  it('after it is over, tick() does nothing', () => {
    const w = setup();
    w.hostOn(w.phone('00:01'));
    w.start();
    joinedRoom(w);
    const given = w.ticks[0]!.length;
    w.flow.tick(100_000);
    expect(w.ticks[0]!.length).toBe(given);
    expect(w.kinds().at(-1)).toBe('joined');
  });
});

describe('JoinFlow: whatever discovery does', () => {
  type Report = { device: (d: ClassicDevice) => void; done: (e?: NearbyError) => void; stopped: () => boolean };
  /** Discovery by hand: `script` runs inside discover(), for the n-th time. */
  const scripted = (script: (n: number, r: Report) => void) => (inner: Nearby): Nearby => {
    let n = 0;
    return {
      ...inner,
      discover: (onDevice, onDone) => {
        let stopped = false;
        script(n++, { device: onDevice, done: onDone, stopped: () => stopped });
        return () => {
          stopped = true;
        };
      },
    };
  };
  const at = (address: string): ClassicDevice => ({ name: NAME, address });

  it('answers at once, from inside discover()', () => {
    const w = setup({ wrapNearby: scripted((n, r) => { if (n > 0) r.device(at('00:01')); r.done(); }) });
    w.hostOn(w.phone('00:01'));
    w.start();
    joinedRoom(w);
    expect(w.discoveries).toHaveLength(2);

    const q = setup({ wrapNearby: scripted((_n, r) => r.done()) });
    q.start();
    q.finish();
    expect(q.reason()).toBe('not_found');
    expect(q.discoveries).toHaveLength(2);
  });

  it('a run that has failed is let go of like any other', () => {
    const reports: Report[] = [];
    const w = setup({ wrapNearby: scripted((_n, r) => { reports.push(r); }) });
    w.start();
    w.run(20);
    reports[0]!.device(at('00:01'));
    reports[0]!.done({ kind: 'scan_failed' });
    w.run(20);
    expect(w.reason()).toBe('scan_failed');
    expect(reports[0]!.stopped()).toBe(true);
    expect(w.dials).toEqual([]);
  });

  it('a phone seen just before the sweep ended is still dialled, and the sweep is not run again for it', () => {
    const w = setup({ wrapNearby: scripted((_n, r) => { r.device(at('00:01')); r.device(at('00:01')); r.done(); }) });
    w.phone('00:01');
    w.start();
    w.finish();
    expect(w.dials).toHaveLength(2);
    expect(w.discoveries).toHaveLength(2);
    expect(w.reason()).toEqual(CONNECT_FAILED);
  });

  it('reports that come after it was stopped change nothing', () => {
    const reports: Report[] = [];
    const w = setup({ wrapNearby: scripted((_n, r) => { reports.push(r); }) });
    w.phone('00:01');
    w.start();
    w.run(20);
    reports[0]!.device(at('00:01'));
    w.run(20);
    expect(w.last()!.kind).toBe('connecting');
    expect(reports[0]!.stopped()).toBe(true);
    reports[0]!.device(at('00:02'));
    reports[0]!.done({ kind: 'scan_failed' });
    w.run(200);
    expect(w.last()!.kind).toBe('searching');
    expect(reports).toHaveLength(2);
    expect(w.dials).toHaveLength(1);
    w.flow.cancel();
    reports[1]!.done({ kind: 'scan_failed' });
    w.expectQuiet();
    expect(w.last()!.kind).toBe('searching');
  });
});
