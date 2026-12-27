import { describe, expect, it } from 'vitest';

import { createFakeWorld } from '../fake/FakeNearby';
import type { LinkOptions } from '../fake/profiles';
import { VirtualScheduler } from '../fake/scheduler';
import type { ClassicDevice, NearbyError, RawAd } from '../Nearby';
import type { Transport, TransportError, TransportState } from '../Transport';

const A = 'AA:AA';
const B = 'BB:BB';
const C = 'CC:CC';

function setup(options?: Partial<LinkOptions>) {
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed: 1, options });
  return { sched, world, host: world.phone('Ada', A), guest: world.phone('Bora', B) };
}

/** Records everything a transport delivers. */
function watch(t: Transport) {
  const states: [TransportState, TransportError['kind'] | undefined][] = [];
  const bytes: number[] = [];
  let writable = 0;
  t.onStateChange((s, e) => states.push([s, e?.kind]));
  t.onReceive((chunk) => bytes.push(...chunk));
  t.onWritable(() => writable++);
  return { states, bytes, writable: () => writable };
}

/** Opens both sides, calls connect() on both and lets the link come up. */
function join(s: ReturnType<typeof setup>) {
  const listener = s.host.listen();
  const dialler = s.guest.dial(A);
  const h = listener.open();
  const g = dialler.open();
  expect(h.connect().ok).toBe(true);
  expect(g.connect().ok).toBe(true);
  s.sched.advanceBy(50);
  return { listener, dialler, h, g };
}

describe('FakeNearby adverts and discovery', () => {
  it('a scan sees an advertising phone, and stops seeing it after stopAdvertising', () => {
    const { sched, host, guest } = setup();
    const seen: RawAd[] = [];
    const advert = new Uint8Array([1, 2, 3]);
    expect(host.advertise({ advert, nickname: 'Ada' }).ok).toBe(true);
    const stop = guest.scan(
      (ad) => seen.push(ad),
      () => expect.unreachable()
    );
    sched.advanceBy(400);
    expect(seen).toEqual([
      { advert, nickname: 'Ada' },
      { advert, nickname: 'Ada' },
    ]);
    host.stopAdvertising();
    sched.advanceBy(1000);
    expect(seen).toHaveLength(2);
    stop();
    expect(sched.pending()).toBe(0);
  });

  it('a phone does not see its own advert, and a scan can be stopped from its callback', () => {
    const { sched, host, guest } = setup();
    host.advertise({ advert: new Uint8Array([1]), nickname: 'Ada' });
    guest.advertise({ advert: new Uint8Array([2]), nickname: 'Bora' });
    const seen: string[] = [];
    const stop = host.scan(
      (ad) => {
        seen.push(ad.nickname);
        stop();
      },
      () => expect.unreachable()
    );
    sched.advanceBy(1000);
    expect(seen).toEqual(['Bora']);
    expect(sched.pending()).toBe(0);
  });

  it('discovery reports visible phones only, with name and address, then onDone once', () => {
    const { sched, world, host, guest } = setup();
    world.phone('Cem', C);
    host.makeVisible(() => {});
    sched.advanceBy(100);
    const found: ClassicDevice[] = [];
    const done: (NearbyError | undefined)[] = [];
    const stop = guest.discover(
      (d) => found.push(d),
      (e) => done.push(e)
    );
    sched.advanceBy(299);
    expect(found).toEqual([]);
    sched.advanceBy(1);
    expect(found).toEqual([{ name: 'Ada', address: A }]);
    sched.advanceBy(11_699);
    expect(done).toEqual([]);
    sched.advanceBy(1);
    expect(done).toEqual([undefined]);
    sched.advanceBy(20_000);
    expect(done).toHaveLength(1);
    stop();
    expect(sched.pending()).toBe(0);
  });

  it('a discovery stopped from onDevice reports nothing more', () => {
    const { sched, world, host, guest } = setup();
    const third = world.phone('Cem', C);
    host.makeVisible(() => {});
    third.makeVisible(() => {});
    sched.advanceBy(100);
    const found: string[] = [];
    const stop = guest.discover(
      (d) => {
        found.push(d.name);
        stop();
      },
      () => expect.unreachable()
    );
    sched.advanceBy(20_000);
    expect(found).toEqual(['Ada']);
    expect(sched.pending()).toBe(0);
  });

  it('makeVisible lasts 300 s; a refusal reports 0 and leaves the phone hidden', () => {
    const { sched, host, guest } = setup();
    const answers: number[] = [];
    const sweep = () => {
      const found: string[] = [];
      guest.discover(
        (d) => found.push(d.address),
        () => {}
      );
      sched.advanceBy(12_000);
      return found;
    };
    host.refuseVisible(true);
    host.makeVisible((ms) => answers.push(ms));
    sched.advanceBy(100);
    expect(answers).toEqual([0]);
    expect(sweep()).toEqual([]);

    host.refuseVisible(false);
    host.makeVisible((ms) => answers.push(ms));
    sched.advanceBy(99);
    expect(answers).toEqual([0]);
    sched.advanceBy(1);
    expect(answers).toEqual([0, 300_000]);
    sched.advanceBy(299_000);
    expect(sweep()).toEqual([A]);
    expect(sweep()).toEqual([]);
  });

  it("fail('bluetooth_off') is reported by advertise, scan and discover", () => {
    const { sched, host, guest } = setup();
    host.advertise({ advert: new Uint8Array([1]), nickname: 'Ada' });
    host.makeVisible(() => {});
    sched.advanceBy(100);
    expect(guest.localName()).toBe('Bora');
    guest.fail('bluetooth_off');
    const off = { kind: 'bluetooth_off' };
    expect(guest.advertise({ advert: new Uint8Array([2]), nickname: 'Bora' })).toEqual({ ok: false, error: off });
    const errors: NearbyError[] = [];
    const stopScan = guest.scan(
      () => expect.unreachable(),
      (e) => errors.push(e)
    );
    const stopSweep = guest.discover(
      () => expect.unreachable(),
      (e) => errors.push(e!)
    );
    sched.advanceBy(20_000);
    expect(errors).toEqual([off, off]);
    stopScan();
    stopSweep();
    expect(sched.pending()).toBe(0);
    guest.fail(null);
    expect(guest.advertise({ advert: new Uint8Array([2]), nickname: 'Bora' }).ok).toBe(true);
  });
});

describe('FakeNearby links', () => {
  it('dial reaches a listening phone: both transports connected, bytes arrive both ways', () => {
    const s = setup();
    const h = s.host.listen().open();
    const g = s.guest.dial(A).open();
    const atHost = watch(h);
    const atGuest = watch(g);

    expect(h.connect().ok).toBe(true);
    s.sched.advanceBy(60_000);
    // Waiting has no time limit and starts nothing.
    expect(h.state()).toBe('connecting');
    expect(g.state()).toBe('idle');
    expect(s.sched.pending()).toBe(0);
    expect(h.isWritable()).toBe(false);
    expect(h.send(new Uint8Array([0]))).toEqual({ ok: false, error: { kind: 'not_connected' } });

    expect(g.connect().ok).toBe(true);
    expect(g.connect()).toEqual({ ok: false, error: { kind: 'already_connected' } });
    s.sched.advanceBy(50);
    expect(h.state()).toBe('connected');
    expect(g.state()).toBe('connected');
    expect(atHost.states).toEqual([
      ['connecting', undefined],
      ['connected', undefined],
    ]);
    expect(atGuest.states).toEqual(atHost.states);

    expect(h.isWritable()).toBe(true);
    expect(h.send(new Uint8Array([1, 2])).ok).toBe(true);
    expect(g.send(new Uint8Array([3])).ok).toBe(true);
    s.sched.advanceBy(100);
    expect(atGuest.bytes).toEqual([1, 2]);
    expect(atHost.bytes).toEqual([3]);
    expect(atHost.writable()).toBe(1);

    g.disconnect();
    g.disconnect();
    expect(g.state()).toBe('disconnected');
    s.sched.advanceBy(100);
    expect(atGuest.states.at(-1)).toEqual(['disconnected', undefined]);
    expect(atHost.states.at(-1)).toEqual(['disconnected', 'link_lost']);
    expect(s.sched.pending()).toBe(0);
  });

  it('dial to a phone that is not listening ends disconnected with connect_failed', () => {
    const s = setup();
    for (const address of [A, C]) {
      const g = s.guest.dial(address).open();
      const seen = watch(g);
      expect(g.connect().ok).toBe(true);
      expect(g.state()).toBe('connecting');
      s.sched.advanceBy(50);
      expect(seen.states).toEqual([
        ['connecting', undefined],
        ['disconnected', 'connect_failed'],
      ]);
    }
    expect(s.sched.pending()).toBe(0);
  });

  it('a listener that stopped waiting is not reachable', () => {
    const s = setup();
    const h = s.host.listen().open();
    h.disconnect();
    expect(h.state()).toBe('idle');
    h.connect();
    h.disconnect();
    expect(h.state()).toBe('disconnected');
    const g = s.guest.dial(A).open();
    g.connect();
    s.sched.advanceBy(50);
    expect(g.state()).toBe('disconnected');
  });

  it('a dial given up before it fails leaves no timer', () => {
    const s = setup();
    const dialler = s.guest.dial(A);
    dialler.open().connect();
    dialler.dispose();
    dialler.dispose();
    expect(s.sched.pending()).toBe(0);
  });

  it('after a cut and restore, a second open() on both sides connects again', () => {
    const s = setup();
    const { listener, dialler, h, g } = join(s);
    const atHost = watch(h);
    s.world.link(A, B).cut();
    expect(atHost.states).toEqual([['disconnected', 'link_lost']]);
    expect(g.state()).toBe('disconnected');

    // Redialling into a cut link fails and leaves the listener waiting.
    const h2 = listener.open();
    h2.connect();
    const failed = dialler.open();
    failed.connect();
    s.sched.advanceBy(50);
    expect(failed.state()).toBe('disconnected');
    expect(h2.state()).toBe('connecting');

    s.world.link(B, A).restore();
    const g2 = dialler.open();
    g2.connect();
    s.sched.advanceBy(50);
    expect(h2.state()).toBe('connected');
    expect(g2.state()).toBe('connected');
  });

  it('either address can host, and discovery lists phones by address', () => {
    const sched = new VirtualScheduler();
    const world = createFakeWorld({ scheduler: sched, seed: 1 });
    const host = world.phone('Cem', C);
    const guest = world.phone('Ada', A);
    const other = world.phone('Bora', B);
    host.makeVisible(() => {});
    other.makeVisible(() => {});
    sched.advanceBy(100);
    const found: string[] = [];
    guest.discover(
      (d) => found.push(d.address),
      () => {}
    );
    sched.advanceBy(12_000);
    expect(found).toEqual([B, C]);

    const h = host.listen().open();
    const g = guest.dial(C).open();
    const atHost = watch(h);
    h.connect();
    g.connect();
    sched.advanceBy(50);
    g.send(new Uint8Array([7]));
    sched.advanceBy(50);
    expect(atHost.bytes).toEqual([7]);
  });

  it('a listener accepts one caller; a second gets connect_failed', () => {
    const s = setup();
    const third = s.world.phone('Cem', C);
    const { h, g } = join(s);
    const late = third.dial(A).open();
    const seen = watch(late);
    late.connect();
    s.sched.advanceBy(50);
    expect(seen.states.at(-1)).toEqual(['disconnected', 'connect_failed']);
    expect(h.state()).toBe('connected');
    expect(g.state()).toBe('connected');
  });

  it('a replaced or disposed transport delivers nothing more and leaves the newer one alone', () => {
    const s = setup();
    const { listener, dialler, h, g } = join(s);
    const oldHost = watch(h);
    const oldGuest = watch(g);
    g.send(new Uint8Array([9]));

    const h2 = listener.open();
    const g2 = dialler.open();
    h2.connect();
    g2.connect();
    s.sched.advanceBy(50);
    h.disconnect();
    g.disconnect();
    expect(h.connect()).toEqual({ ok: false, error: { kind: 'connect_failed' } });
    s.sched.advanceBy(100);
    expect(h2.state()).toBe('connected');
    expect(g2.state()).toBe('connected');
    for (const old of [oldHost, oldGuest]) {
      expect(old.states).toEqual([]);
      expect(old.bytes).toEqual([]);
      expect(old.writable()).toBe(0);
    }

    listener.dispose();
    dialler.dispose();
    expect(h2.state()).toBe('disconnected');
    expect(g2.state()).toBe('disconnected');
    expect(s.sched.pending()).toBe(0);
  });

  it('open() from one listener stops the event for the others', () => {
    const s = setup();
    const { listener, h } = join(s);
    h.onStateChange(() => listener.open());
    const second = watch(h);
    s.world.link(A, B).cut();
    expect(second.states).toEqual([]);
  });

  it('dispose() inside onReceive or onWritable stops the event for the others', () => {
    const s = setup();
    const { listener, dialler, h, g } = join(s);
    let reached = 0;
    h.onReceive(() => {
      reached++;
      listener.dispose();
    });
    g.onWritable(() => {
      reached++;
      dialler.dispose();
    });
    const atHost = watch(h);
    const atGuest = watch(g);
    g.send(new Uint8Array([1]));
    // Bytes already in flight still reach the host after the guest has gone.
    s.sched.advanceBy(100);
    expect(reached).toBe(2);
    expect(atGuest.writable()).toBe(0);
    expect(atHost.bytes).toEqual([]);
  });

  it('disconnect() on `connected` leaves the other listeners ending on disconnected', () => {
    const s = setup();
    const h = s.host.listen().open();
    const g = s.guest.dial(A).open();
    g.onStateChange((state) => {
      if (state === 'connected') g.disconnect();
    });
    const second = watch(g);
    h.connect();
    g.connect();
    s.sched.advanceBy(100);
    expect(second.states).toEqual([
      ['connecting', undefined],
      ['disconnected', undefined],
    ]);
  });

  it('dispose() is final: a later open() never waits, dials or connects', () => {
    const s = setup();
    const listener = s.host.listen();
    const dialler = s.guest.dial(A);
    listener.dispose();
    dialler.dispose();

    // A late redial on either side, against a live peer, gets nowhere.
    const liveHost = s.host.listen().open();
    liveHost.connect();
    const lateDial = dialler.open();
    const atDial = watch(lateDial);
    expect(lateDial.connect().ok).toBe(true);
    s.sched.advanceBy(100);
    expect(atDial.states).toEqual([
      ['connecting', undefined],
      ['disconnected', 'connect_failed'],
    ]);
    expect(liveHost.state()).toBe('connecting');
    liveHost.disconnect();

    const lateListen = listener.open();
    const atListen = watch(lateListen);
    expect(lateListen.connect().ok).toBe(true);
    const liveDial = s.guest.dial(A).open();
    liveDial.connect();
    s.sched.advanceBy(100);
    expect(atListen.states).toEqual(atDial.states);
    expect(liveDial.state()).toBe('disconnected');
    expect(s.sched.pending()).toBe(0);
  });

  it('survives many connect and drop cycles with no timers left', () => {
    const s = setup();
    const listener = s.host.listen();
    const dialler = s.guest.dial(A);
    for (let i = 0; i < 20; i++) {
      const h = listener.open();
      const g = dialler.open();
      const atHost = watch(h);
      h.connect();
      g.connect();
      s.sched.advanceBy(50);
      expect(g.send(new Uint8Array([i])).ok).toBe(true);
      s.sched.advanceBy(50);
      expect(atHost.bytes).toEqual([i]);
      if (i % 2) g.disconnect();
      else s.world.link(A, B).cut();
      s.world.link(A, B).restore();
      s.sched.advanceBy(50);
      expect(h.state()).toBe('disconnected');
    }
    listener.dispose();
    dialler.dispose();
    expect(s.sched.pending()).toBe(0);
  });

  it('a silent link: the redial fails until the listener opens again', () => {
    const s = setup();
    const { listener, dialler, h } = join(s);
    s.world.link(A, B).setOptions({ dropRate: 1 });

    const redial = dialler.open();
    const seen = watch(redial);
    redial.connect();
    s.sched.advanceBy(5000);
    expect(h.state()).toBe('connected');
    expect(seen.states.at(-1)).toEqual(['disconnected', 'connect_failed']);

    const h2 = listener.open();
    h2.connect();
    const again = dialler.open();
    again.connect();
    s.sched.advanceBy(50);
    expect(h2.state()).toBe('connected');
    expect(again.state()).toBe('connected');

    listener.dispose();
    dialler.dispose();
    expect(s.sched.pending()).toBe(0);
  });
});
