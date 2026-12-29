import { describe, expect, it, vi } from 'vitest';

import { linkStage } from '../../framework/room/linkStage';
import { REDIAL_MS, Room } from '../../framework/room/room';
import { cutNickname } from '../../framework/room/roomMessages';
import { chessBot } from '../../games/chess/bot';
import { CHESS_10_ID, CHESS_ID, type ChessView } from '../../games/chess/chess';
import { landingPoint, scoreAt } from '../../games/darts/board';
import { dartsBot } from '../../games/darts/bot';
import { DARTS_ID, type DartsView } from '../../games/darts/darts';
import { applyDart } from '../../games/darts/rules501';
import { faceBot, randomFace } from '../../games/findface/bot';
import { CAST, traitAnswer } from '../../games/findface/cast';
import { FINDFACE_ID, type FaceView } from '../../games/findface/findface';
import { memoryBot } from '../../games/memory/bot';
import { MEMORY_4X4_ID, MEMORY_6X6_ID, type MemoryView } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { seaBot } from '../../games/seabattle/bot';
import { cellsOf, randomFleet, SHIPS, type Fleet } from '../../games/seabattle/fleet';
import { SEABATTLE_ID, type SeaView } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID, type TttView } from '../../games/tictactoe/tictactoe';
import { decodeAdvert, encodeAdvert, hashName, newJoinCode, type JoinTicket } from '../../protocol/joinTicket';
import { Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { Nearby, PeerConnector } from '../../transport/Nearby';
import type { Transport } from '../../transport/Transport';
import { fingerToField, NO_FINGER, NO_FRAME, UNITS_PADDLE_HALF, UNITS_W, unpackFrame } from '../pong/field';
import { HOST_GONE_MS, MAX_HOSTS } from '../shell/shellHost';
import type { ShellView } from '../shell/shellTypes';
import { createSimulatedWorld, FRIEND_NICKNAME, type SimulatedWorld } from '../shell/simulatedFriend';
import { inLobby, neighbourhood, screens } from './shellHarness';

type Screens = ReturnType<typeof screens>;

function simulated(o: { seed?: number; profile?: ProfileName } = {}) {
  const world = createSimulatedWorld(o.seed ?? 1, o.profile ?? 'typical');
  return Object.assign(screens(world), { world });
}

const stage = (s: string) => (v: ShellView) => v.room?.stage === s;
const link = (s: string) => (v: ShellView) => v.room?.link === s;
const playing = (v: ShellView) => v.game?.phase.kind === 'playing';

/** We host, and the friend has come. */
function hosting(o?: Parameters<typeof simulated>[0]) {
  const s = simulated(o);
  s.send('host');
  s.until('the friend is in the lobby', inLobby);
  return s;
}

/** The friend hosts, and we have joined. */
function joined(o?: Parameters<typeof simulated>[0]) {
  const s = simulated(o);
  s.send('scan');
  s.until('the friend is listed', (v) => v.hosts.length > 0);
  s.send({ type: 'join', ticket: s.view().hosts[0]!.ticket });
  s.until('we are in the lobby', inLobby);
  return s;
}

const start = (s: Screens, gameId: number, bestOf: 1 | 3 | 5 = 3) => {
  s.send({ type: 'rounds', bestOf }); // ignored as the guest
  s.until('the choice is made', (v) => v.room?.pick.mine === gameId, 1000, () => s.send({ type: 'choose', gameId }));
  s.until('the friend agrees and the match is on', playing);
};

/** Tap the first free cell whenever it is our turn. */
const tapper = (s: Screens) => () => {
  const { game, room } = s.view();
  const board = game?.board as TttView | null | undefined;
  if (room?.stage === 'match' && playing(s.view()) && board?.isMyTurn) s.send({ type: 'move', intent: { cell: board.cells.indexOf('') } });
};

/** A player of Sea Battle: another random fleet in every round, then a shot whenever it can. */
const captain = (s: Screens, seed = 1) => {
  const bot = seaBot(seed);
  let fleets = 1000 * seed;
  return () => {
    const { game } = s.view();
    if (game?.secret == null || !playing(s.view())) return;
    const view = game.board as SeaView;
    if (game.secret.stage === 'commit' && !game.secret.ready) s.send({ type: 'commit', secret: randomFleet(++fleets) });
    else if (game.secret.stage === 'play' && view.isMyTurn && view.open < 0) s.send({ type: 'move', intent: { cell: bot(view) } });
  };
};

/** A player of Card Match, who taps at once whenever it can. */
const matcher = (s: Screens) => {
  const bot = memoryBot(3);
  return () => {
    const view = s.view().game?.board as MemoryView | null | undefined;
    if (view == null || !playing(s.view())) return;
    bot.watch(view);
    if (view.isMyTurn) s.send({ type: 'move', intent: { cell: bot.choose(view) } });
  };
};

/** A player of darts, who throws at once whenever it can. */
const thrower = (s: Screens) => {
  const bot = dartsBot(3);
  return () => {
    const view = s.view().game?.board as DartsView | null | undefined;
    if (view != null && playing(s.view()) && view.isMyTurn) s.send({ type: 'move', intent: bot(view) });
  };
};

/** A player of chess, who answers at once whenever it can. */
const chessPlayer = (s: Screens) => {
  const bot = chessBot(3);
  return () => {
    const view = s.view().game?.board as ChessView | null | undefined;
    const intent = view != null && playing(s.view()) ? bot(view) : null;
    if (intent !== null) s.send({ type: 'move', intent });
  };
};

/** A player of Find the Face: another random character in every round, then a question or the guess whenever it can. */
const detective = (s: Screens) => {
  const bot = faceBot(3);
  let picks = 0;
  return () => {
    const { game } = s.view();
    if (game?.secret == null || !playing(s.view())) return;
    const view = game.board as FaceView;
    if (game.secret.stage === 'commit' && !game.secret.ready) s.send({ type: 'commit', secret: randomFace(++picks) });
    else if (game.secret.stage === 'play' && view.isMyTurn && !view.open) s.send({ type: 'move', intent: bot(view) });
  };
};

/** A radio that takes `ms` to notice that a link was closed. */
function slowToClose(phone: Nearby, sched: VirtualScheduler, ms: number): Nearby {
  const slow = (t: Transport): Transport => {
    let was = t.state();
    let until = 0;
    return {
      connect: () => t.connect(),
      disconnect: () => {
        if (t.state() !== 'disconnected') [was, until] = [t.state(), sched.now() + ms];
        t.disconnect();
      },
      send: (b) => t.send(b),
      isWritable: () => t.isWritable(),
      state: () => (sched.now() < until ? was : t.state()),
      onReceive: (cb) => t.onReceive(cb),
      onStateChange: (cb) => t.onStateChange(cb),
      onWritable: (cb) => t.onWritable(cb),
    };
  };
  const connector = (c: PeerConnector): PeerConnector => ({ open: () => slow(c.open()), dispose: () => c.dispose() });
  return { ...phone, listen: () => connector(phone.listen()), dial: (address) => connector(phone.dial(address)) };
}

/** Two apps, the first hosting, both in its lobby. */
function pair(o: Parameters<typeof neighbourhood>[0] & { closeMs?: number } = {}) {
  const n = neighbourhood(o);
  const hostPhone = n.world.phone('Host', '00:01');
  const guestPhone = n.world.phone('Guest', '00:02');
  const a = n.app(o.closeMs === undefined ? hostPhone : slowToClose(hostPhone, n.sched, o.closeMs), 1);
  const b = n.app(guestPhone, 2);
  a.send({ type: 'profile', nickname: 'Ayşe', powerSave: false });
  b.send({ type: 'profile', nickname: 'Işıl', powerSave: true });
  a.send('host');
  b.send({ type: 'join', ticket: a.view().ticket! });
  n.until('both in the lobby', () => inLobby(a.view()) && inLobby(b.view()));
  return { ...n, hostPhone, guestPhone, a, b };
}

describe('finding each other', () => {
  it('hosting shows a ticket, then the friend arrives in the lobby', () => {
    const s = simulated();
    s.send('host');
    expect(s.view()).toMatchObject({ mode: 'hosting', visible: 'asking', room: null, game: null, problem: null, simulated: true });
    expect(s.view().ticket!.code).toMatch(/^[A-Z2-9]{4}$/);
    s.run(2000);
    expect(s.view()).toMatchObject({ mode: 'hosting', visible: 'yes' });
    const { ticket } = s.view();
    s.until('the friend arrives', inLobby, 2000);
    expect(s.view()).toMatchObject({ ticket, room: { me: 0, peer: { nickname: FRIEND_NICKNAME } } });
  });

  it('scanning lists the friend, joining it reaches the lobby', () => {
    const s = simulated();
    s.send('scan');
    s.run(900);
    expect(s.view()).toMatchObject({ mode: 'scanning', hosts: [] });
    s.run(600);
    expect(s.view().hosts).toEqual([{ ticket: expect.anything(), nickname: FRIEND_NICKNAME }]);
    s.send({ type: 'join', ticket: s.view().hosts[0]!.ticket });
    expect(s.view()).toMatchObject({ mode: 'joining', hosts: [], ticket: null });
    s.until('the lobby', inLobby, 3000);
    expect(s.view().room).toMatchObject({ me: 1, peer: { nickname: FRIEND_NICKNAME } });
  });

  it('visibility refused or run out shows visible: no, and make_visible asks again', () => {
    const n = neighbourhood();
    const phone = n.world.phone('Host', '00:01');
    const s = n.app(phone, 1);
    phone.refuseVisible(true);
    s.send('host');
    expect(s.view().visible).toBe('asking');
    n.run(200);
    expect(s.view()).toMatchObject({ mode: 'hosting', visible: 'no' });
    phone.refuseVisible(false);
    s.send('make_visible');
    expect(s.view().visible).toBe('asking');
    n.run(200);
    expect(s.view().visible).toBe('yes');
    n.run(299_800);
    expect(s.view().visible).toBe('yes');
    n.run(200);
    expect(s.view()).toMatchObject({ mode: 'hosting', visible: 'no' });
    s.send('make_visible');
    n.run(200);
    expect(s.view().visible).toBe('yes');
    // Asked once more and refused: what was granted still holds.
    phone.refuseVisible(true);
    s.send('make_visible');
    n.run(200);
    expect(s.view().visible).toBe('yes');
  });

  it.each([6000, 40_000])('a friend who could not find us for %d ms comes soon after we become visible', (ms) => {
    const s = simulated();
    s.world.nearby.refuseVisible(true);
    s.send('host');
    s.run(ms);
    expect(s.view()).toMatchObject({ mode: 'hosting', visible: 'no' });
    s.world.nearby.refuseVisible(false);
    s.send('make_visible');
    s.until('the friend arrives', inLobby, 2000);
  });

  it('ignores the late answer to an earlier request', () => {
    const answers: ((ms: number) => void)[] = [];
    const n = neighbourhood();
    const s = n.app({ ...n.world.phone('Host', '00:01'), makeVisible: (cb) => answers.push(cb) }, 1);
    s.send('host');
    s.send('stop');
    answers[0]!(1e6);
    s.send({ type: 'profile', nickname: 'Ece', powerSave: false }); // anything that makes it look again
    expect(s.view()).toMatchObject({ mode: 'idle', visible: 'no' });
    s.send('host');
    answers[0]!(1e6);
    n.run(50);
    expect(s.view().visible).toBe('asking');
    s.send('make_visible'); // the dialog is up already
    expect(answers).toHaveLength(2);
    answers[1]!(0);
    n.run(50);
    expect(s.view().visible).toBe('no');
    s.host.dispose();
  });

  /** A phone that is searching. `advert` lets it hear one, of ours if there is a ticket. */
  const searching = () => {
    const n = neighbourhood();
    let advert!: (ticket: JoinTicket | null, nickname: string) => void;
    let stops = 0;
    const phone: Nearby = {
      ...n.world.phone('Guest', '00:02'),
      scan: (onAd) => {
        advert = (t, nickname) => onAd({ advert: t ? encodeAdvert(t) : Uint8Array.of(9, 9), nickname });
        return () => void stops++;
      },
    };
    const s = n.app(phone, 2);
    s.send('scan');
    return { n, s, advert, stops: () => stops };
  };

  it('lists hosts in the order first seen, from adverts of ours only, and drops them after 5 s of silence', () => {
    const { n, s, advert, stops } = searching();
    const one = { code: 'ZZZZ', nameHash: 1 };
    const two = { code: 'AAAA', nameHash: 2 };
    const before = s.views.length;
    advert(null, 'headphones');
    expect(s.views).toHaveLength(before);
    advert(one, 'Bir\u0007');
    advert(two, 'İki');
    n.run(3000);
    advert(two, 'İki');
    advert(one, 'Bir');
    expect(s.views).toHaveLength(before + 2);
    expect(s.view().hosts).toEqual([{ ticket: one, nickname: 'Bir' }, { ticket: two, nickname: 'İki' }]);
    n.run(HOST_GONE_MS - 100);
    advert(two, 'Two');
    expect(s.view().hosts).toEqual([{ ticket: one, nickname: 'Bir' }, { ticket: two, nickname: 'Two' }]);
    n.run(200);
    expect(s.view().hosts).toEqual([{ ticket: two, nickname: 'Two' }]);
    n.run(HOST_GONE_MS);
    expect(s.view().hosts).toEqual([]);
    expect(n.sched.pending()).toBe(0);
    advert(one, 'Bir');
    s.send('stop');
    expect(s.view()).toMatchObject({ mode: 'idle', hosts: [] });
    expect([stops(), n.sched.pending()]).toEqual([1, 0]);
    advert(two, 'late');
    expect(s.view().hosts).toEqual([]);
  });

  it('never changes the order of the games on the list: a new one comes last, also one that was there before', () => {
    const { n, s, advert } = searching();
    const rng = new Xorshift32(7);
    const tickets = Array.from({ length: 8 }, (_, i) => ({ code: `ABC${'HJKLMNPQ'[i]}`, nameHash: 8 - i }));
    let [before, comebacks, gone] = [s.view().hosts, 0, 0];
    const known = new Set<string>();
    s.onView = ({ hosts }) => {
      const codes = (list: ShellView['hosts']) => list.map((h) => h.ticket.code);
      const stayed = codes(before).filter((c) => codes(hosts).includes(c));
      expect(codes(hosts).slice(0, stayed.length)).toEqual(stayed);
      for (const c of codes(hosts).slice(stayed.length)) {
        if (known.has(c)) comebacks++;
        known.add(c);
      }
      gone += before.length - stayed.length;
      before = hosts;
    };
    for (let i = 0; i < 300; i++) {
      // Each phone is silent for a while now and then.
      const t = rng.range(0, 7);
      if ((Math.floor(i / 40) + t) % 3 > 0) advert(tickets[t]!, `name ${rng.range(0, 3)}`);
      n.run(rng.range(0, 400));
    }
    expect(Math.min(comebacks, gone)).toBeGreaterThan(5);
  });

  it('lists 20 games at most: those on it stay, and one that comes later gets in when there is room', () => {
    const { n, s, advert } = searching();
    const ticket = (i: number) => ({ code: `AA${String.fromCharCode(65 + (i >> 3), 65 + (i & 7))}`, nameHash: i });
    const codes = () => s.view().hosts.map((h) => h.ticket.nameHash);
    const all = Array.from({ length: MAX_HOSTS + 2 }, (_, i) => i);
    const hear = (list: readonly number[]) => {
      for (const i of list) advert(ticket(i), 'x');
    };
    expect(MAX_HOSTS).toBe(20);
    hear(all);
    expect(codes()).toEqual(all.slice(0, 20));
    const quiet = 3;
    for (let ms = 0; ms < HOST_GONE_MS; ms += 1000) {
      n.run(1000);
      hear(all.filter((i) => i !== quiet));
    }
    n.run(100);
    hear(all.filter((i) => i !== quiet));
    expect(codes()).toEqual([...all.slice(0, 20).filter((i) => i !== quiet), 20]);
  });

  it('a stranger who sends a new code with every advert neither pushes a game off the list nor floods the screens', () => {
    const { n, s, advert } = searching();
    const rng = new Xorshift32(3);
    const real = { code: 'K7QM', nameHash: 42 };
    advert(real, 'Ece');
    const from = s.views.length;
    const SECONDS = 30;
    for (let i = 0; i < SECONDS * 100; i++) {
      advert({ code: newJoinCode(() => rng.nextU32()), nameHash: i }, `x${i}`);
      if (i % 50 === 0) advert(real, 'Ece');
      n.run(10);
      expect(s.view().hosts.length).toBeLessThanOrEqual(MAX_HOSTS);
      expect(s.view().hosts[0]).toEqual({ ticket: real, nickname: 'Ece' });
    }
    // Each of them comes once and goes once in about 5 s.
    expect((s.views.length - from) / SECONDS).toBeLessThan(10);
    s.send('stop');
    expect(n.sched.pending()).toBe(0);
  });

  it('stops a scan that was called off while it was starting', () => {
    for (const how of ['stop', 'dispose'] as const) {
      const n = neighbourhood();
      let stops = 0;
      const phone: Nearby = {
        ...n.world.phone('Guest', '00:02'),
        scan: (onAd) => {
          onAd({ advert: encodeAdvert({ code: 'AAAA', nameHash: 1 }), nickname: 'Ece' });
          return () => void stops++;
        },
      };
      const s = n.app(phone, 2);
      s.onView = (v) => {
        if (v.hosts.length === 0) return;
        if (how === 'stop') s.send('stop');
        else s.host.dispose();
      };
      s.send('scan');
      expect([stops, n.sched.pending()], how).toEqual([1, 0]);
      if (how === 'stop') expect(s.view()).toMatchObject({ mode: 'idle', hosts: [] });
    }
  });

  it('an error ends hosting, scanning or joining with its reason', () => {
    const n = neighbourhood();
    const phone = n.world.phone('Host', '00:01');
    const s = n.app(phone, 1);
    phone.fail('advertise_failed');
    s.send('host');
    expect(s.view()).toMatchObject({ mode: 'idle', ticket: null, visible: 'no', problem: 'advertise_failed' });
    phone.fail('scan_failed');
    s.send('scan');
    expect(s.view()).toMatchObject({ mode: 'scanning', problem: null });
    n.run(20);
    expect(s.view()).toMatchObject({ mode: 'idle', problem: 'scan_failed' });
    phone.fail('bluetooth_off');
    s.send({ type: 'join', ticket: { code: 'AAAA', nameHash: 1 } });
    n.run(100);
    expect(s.view()).toMatchObject({ mode: 'idle', problem: 'bluetooth_off' });
    phone.fail(null);
    s.send({ type: 'join', ticket: { code: 'AAAA', nameHash: 1 } });
    n.run(25_000);
    expect(s.view()).toMatchObject({ mode: 'idle', problem: 'not_found' });
    expect(n.sched.pending()).toBe(0);
  });

  it('says that Bluetooth is off when the phone has no name to give', () => {
    const n = neighbourhood();
    const s = n.app({ ...n.world.phone('Host', '00:01'), localName: () => null }, 1);
    s.send('host');
    expect(s.view()).toMatchObject({ mode: 'idle', ticket: null, problem: 'bluetooth_off' });
  });

  it('a problem stays until a command takes effect; stop dismisses it', () => {
    const n = neighbourhood();
    const phone = n.world.phone('Host', '00:01');
    const s = n.app(phone, 1);
    phone.fail('unsupported');
    s.send('host');
    s.send({ type: 'profile', nickname: 'Ece', powerSave: true });
    expect(s.view().problem).toBe('unsupported');
    // Tapped just before the room was gone, for example.
    for (const c of ['make_visible', 'next_round', 'rematch', 'to_lobby', 'retry', 'leave']) s.send(c);
    s.send({ type: 'choose', gameId: PONG_ID });
    s.send({ type: 'rounds', bestOf: 5 });
    s.send({ type: 'move', intent: { cell: 1 } });
    expect(s.view().problem).toBe('unsupported');
    s.send('stop');
    expect(s.view().problem).toBeNull();
  });

  it('ignores commands that make no sense now', () => {
    const s = simulated();
    const all = ['make_visible', 'stop', 'next_round', 'rematch', 'to_lobby', 'retry', 'leave'];
    for (const c of all) s.send(c);
    s.send({ type: 'choose', gameId: PONG_ID });
    s.send({ type: 'rounds', bestOf: 5 });
    s.send({ type: 'move', intent: { cell: 1 } });
    expect(s.views).toHaveLength(1);
    s.send('host');
    s.send('leave');
    expect(s.view().mode).toBe('hosting');
    s.until('the lobby', inLobby);
    const n = s.views.length;
    for (const c of ['stop', 'next_round', 'rematch', 'to_lobby', 'retry', 'make_visible']) s.send(c);
    s.send({ type: 'move', intent: null });
    expect(s.views).toHaveLength(n);
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });
});

describe('choosing with the simulated friend', () => {
  const MEET = [['host', hosting], ['guest', joined]] as const;

  it.each(MEET)('as the %s: it chooses a game if we take long, another one each time, and nothing starts before we agree', (_, meet) => {
    const s = meet();
    for (const id of [TICTACTOE_ID, PONG_ID, SEABATTLE_ID, MEMORY_4X4_ID, MEMORY_6X6_ID, DARTS_ID, FINDFACE_ID, CHESS_ID, CHESS_10_ID, TICTACTOE_ID]) {
      expect(s.view().room!.pick).toEqual({ mine: null, theirs: null, bestOf: 3 });
      s.until('its choice', (v) => v.room!.pick.theirs !== null, 6000);
      expect(s.view().room!.pick.theirs).toBe(id);
      s.run(10_000);
      expect(s.view().room).toMatchObject({ stage: 'lobby', pick: { mine: null, theirs: id } });
      s.send({ type: 'choose', gameId: id });
      s.until('the match', (v) => playing(v) && v.game!.gameId === id, 1000);
      s.send('to_lobby');
      s.until('the lobby', inLobby);
    }
  });

  it.each(MEET)('as the %s: it gives in when we want another game than it does', (_, meet) => {
    const s = meet();
    s.until('its choice', (v) => v.room!.pick.theirs === TICTACTOE_ID, 6000);
    s.send({ type: 'choose', gameId: PONG_ID });
    s.run(1000);
    expect(s.view().room).toMatchObject({ stage: 'lobby', pick: { mine: PONG_ID, theirs: TICTACTOE_ID } });
    s.until('pong', (v) => playing(v) && v.game!.gameId === PONG_ID, 2000);
  });
});

describe('playing', () => {
  it.each([
    ['host', hosting],
    ['guest', joined],
  ] as const)('a best of 3 of tic-tac-toe plays to series_over as the %s, and on into a rematch', (_, meet) => {
    const s = meet();
    const tap = tapper(s);
    start(s, TICTACTOE_ID);
    expect(s.view().game).toMatchObject({ gameId: TICTACTOE_ID, points: [0, 0], board: { cells: expect.anything() } });
    s.until('series_over', stage('series_over'), 120_000, tap);
    const { series } = s.view().room!;
    expect(series.bestOf).toBe(3);
    expect(Math.max(...series.wins)).toBe(2);
    s.until('the friend wants a rematch', (v) => v.room!.rematch.peer, 3000);
    // Also when the host confirms a move that is on the guest's screen already.
    for (let i = 1; i < s.views.length; i++) expect(s.views[i], `view ${i}`).not.toEqual(s.views[i - 1]);
    s.send('rematch');
    s.until('a new series', (v) => v.room!.stage === 'match' && playing(v), 3000);
    expect(s.view().room!.series.wins).toEqual([0, 0]);
  });

  it.each([
    ['host', hosting],
    ['guest', joined],
  ] as const)('a best of 3 of sea battle plays to series_over as the %s, and nobody sees the friend’s fleet early', (_, meet) => {
    const s = meet();
    start(s, SEABATTLE_ID);
    expect(s.view().game).toMatchObject({ secret: { stage: 'commit', ready: false, friendReady: false, theirs: null }, board: { fleet: null } });
    s.until('the friend has placed its ships', (v) => v.game!.secret!.friendReady, 3000);
    expect(s.view().game!.secret!.stage).toBe('commit'); // it waits for us, however long that takes

    const from = s.views.length;
    s.until('series_over', stage('series_over'), 1_200_000, captain(s));
    const rounds = s.views.slice(from).filter((v) => v.game?.phase.kind === 'round_over' && v.game.secret?.theirs);
    expect(rounds.length).toBeGreaterThan(0);
    for (const v of s.views) {
      const { phase, secret } = v.game ?? {};
      if (phase?.kind === 'playing' && secret) expect(secret.theirs).toBeNull();
      if (phase?.kind === 'round_over') expect(phase.result.kind).toBe('win');
    }
    // What we know by then fits what the friend had hidden.
    const { board, secret } = rounds.at(-1)!.game!;
    const theirs = secret!.theirs as Fleet;
    const ships = SHIPS.flatMap((_ship, i) => cellsOf(theirs, i));
    (board as SeaView).target.forEach((mark, cell) => {
      if (mark !== '') expect(ships.includes(cell), `${cell} ${mark}`).toBe(mark === 'hit' || mark === 'sunk');
    });
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it.each([
    ['4×4 as the host', hosting, MEMORY_4X4_ID],
    ['4×4 as the guest', joined, MEMORY_4X4_ID],
    ['6×6 as the host', hosting, MEMORY_6X6_ID],
    ['6×6 as the guest', joined, MEMORY_6X6_ID],
  ] as const)('card match %s: a match to its end, and a miss is on screen for a while, with nobody on turn', (_, meet, id) => {
    const s = meet();
    start(s, id);
    s.until('series_over', stage('series_over'), 3_600_000, matcher(s));
    const boards = s.views.filter((v) => v.game?.gameId === id && playing(v)).map((v) => v.game!.board as MemoryView);
    const misses = boards.filter((b) => b.showing);
    expect(misses.length).toBeGreaterThan(5);
    for (const b of misses) {
      expect(b.isMyTurn).toBe(false);
      expect(b.faces.filter((face, cell) => face !== -1 && b.owners[cell] === '')).toHaveLength(2);
    }
    // Every one of them is turned back.
    expect(boards.filter((b, i) => i > 0 && boards[i - 1]!.showing && !b.showing).length).toBeGreaterThan(5);
    const both = s.view().game!.board as MemoryView;
    expect(both.pairs + both.friendPairs).toBe(both.side ** 2 / 2);
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it.each([
    ['host', hosting],
    ['guest', joined],
  ] as const)('a best of 3 of darts plays to series_over as the %s: one dart each in turn, and every score follows from the dart on the screen', (_, meet) => {
    const s = meet();
    start(s, DARTS_ID);
    s.until('series_over', stage('series_over'), 3_600_000, thrower(s));
    const boards = s.views.filter((v) => v.game?.gameId === DARTS_ID && v.game.board !== null).map((v) => v.game!.board as DartsView);
    let [darts, rounds] = [0, 1];
    for (let i = 1; i < boards.length; i++) {
      const [before, now] = [boards[i - 1]!, boards[i]!];
      if (now.thrown === before.thrown) continue;
      if (now.thrown === 0) {
        rounds++;
        expect(now).toMatchObject({ remaining: 501, friendRemaining: 501, mine: null, theirs: null });
        continue;
      }
      darts++;
      expect(now.thrown).toBe(before.thrown + 1);
      expect(now.last).toBe(before.isMyTurn ? 'mine' : 'theirs');
      const [left, after, dart] = before.isMyTurn
        ? [before.remaining, now.remaining, now.mine!]
        : [before.friendRemaining, now.friendRemaining, now.theirs!];
      const { x, y } = landingPoint(dart.landing)!;
      expect(dart.hit).toEqual(scoreAt(x, y));
      expect(after).toBe(applyDart(left, dart.hit).remaining);
    }
    expect(rounds).toBeGreaterThanOrEqual(2);
    expect(darts).toBeGreaterThan(36);
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it.each([
    ['host', hosting],
    ['guest', joined],
  ] as const)('a best of 3 of find the face plays to series_over as the %s, and nobody sees whom the friend has picked early', (_, meet) => {
    const s = meet();
    start(s, FINDFACE_ID);
    expect(s.view().game).toMatchObject({ secret: { stage: 'commit', ready: false, theirs: null }, board: { own: -1 } });
    s.until('the friend has picked', (v) => v.game!.secret!.friendReady, 3000);
    expect(s.view().game!.secret!.stage).toBe('commit'); // it waits for us, however long that takes

    const from = s.views.length;
    s.until('series_over', stage('series_over'), 1_200_000, detective(s));
    const rounds = s.views.slice(from).filter((v) => v.game?.phase.kind === 'round_over' && v.game.secret?.theirs != null);
    expect(rounds.length).toBeGreaterThan(0);
    for (const v of s.views) {
      const { phase, secret } = v.game ?? {};
      if (phase?.kind === 'playing' && secret) expect(secret.theirs).toBeNull();
      if (phase?.kind === 'round_over') expect(phase.result.kind).toBe('win');
    }
    // Every answer we got is true of the character that the friend shows at the end.
    for (const { game } of rounds) {
      const theirs = game!.secret!.theirs as number;
      const { asked, friendAsked, own } = game!.board as FaceView;
      expect(CAST.characters[theirs]).toBeDefined();
      for (const a of asked) expect(a.yes).toBe(traitAnswer(theirs, a.question));
      for (const a of friendAsked) expect(a.yes).toBe(traitAnswer(own, a.question));
    }
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it.each([
    ['host', hosting, CHESS_ID],
    ['guest', joined, CHESS_ID],
    ['host, on the clock', hosting, CHESS_10_ID],
    ['guest, on the clock', joined, CHESS_10_ID],
  ] as const)('chess plays to series_over as the %s', (_, meet, id) => {
    const s = meet();
    start(s, id, 1);
    s.until('series_over', stage('series_over'), 3_600_000, chessPlayer(s));
    const games = s.views.flatMap((v) => (v.game?.gameId === id && v.game.board !== null ? [v.game] : []));
    const last = games.at(-1)!.board as ChessView;
    expect(last.end).not.toBeNull();
    expect(last.sans.length).toBeGreaterThan(10);
    for (const { clock } of games) expect(clock === null).toBe(id === CHESS_ID);
    // The friend takes its time, and we take none.
    if (id === CHESS_10_ID) expect(games.at(-1)!.clock![1 - s.view().room!.me]).toBeLessThan(600);
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it.each([
    ['host', hosting],
    ['guest', joined],
  ] as const)('as the %s: our clock runs down a second at a time while we think, and at 0:00 the round is lost', (_, meet) => {
    const s = meet();
    start(s, CHESS_10_ID, 1);
    const me = s.view().room!.me;
    // Draw offers could end it early. The friend makes none.
    s.until('our turn', (v) => (v.game!.board as ChessView).isMyTurn, 10_000);
    const friends = s.view().game!.clock![1 - me];
    const from = s.views.length;
    s.until('the end', (v) => v.game?.phase.kind === 'round_over', 610_000);
    const mine = s.views.slice(from).map((v) => v.game!.clock![me]!);
    for (let i = 1; i < mine.length; i++) expect(mine[i - 1]! - mine[i]!).toBeLessThanOrEqual(1);
    expect(mine.at(-1)).toBe(0);
    expect(s.view().game).toMatchObject({ phase: { result: { kind: 'win', player: 1 - me } }, board: { end: { reason: 'time', outcome: 'lost' } } });
    expect(s.view().game!.clock![1 - me]).toBe(friends);
    expect(s.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
  });

  it('our dart is on our screen within one tick of the tap, as the guest too', () => {
    for (const meet of [hosting, joined]) {
      const s = meet({ profile: 'bad' });
      start(s, DARTS_ID);
      s.until('our turn', (v) => (v.game!.board as DartsView).isMyTurn, 10_000);
      const { thrown } = s.view().game!.board as DartsView;
      s.send({ type: 'move', intent: { x: 0, y: 0 } });
      s.run(17);
      expect(s.view().game!.board).toMatchObject({ thrown: thrown + 1, last: 'mine', isMyTurn: false, mine: { hit: { bed: 'bull' } } });
    }
  });

  it('a fleet counts once, and only in a round that waits for one', () => {
    const s = hosting();
    start(s, TICTACTOE_ID);
    s.send({ type: 'commit', secret: randomFleet(1) });
    expect(s.view().game!.secret).toBeNull();
    s.send('to_lobby');
    s.until('the lobby', inLobby);
    s.send({ type: 'commit', secret: randomFleet(1) }); // no match at all
    start(s, SEABATTLE_ID);
    s.send({ type: 'commit', secret: randomFleet(1).map(() => ({ cell: 0, down: false })) });
    expect(s.view().game!.secret!.ready).toBe(false);
    s.send({ type: 'commit', secret: randomFleet(1) });
    s.send({ type: 'commit', secret: randomFleet(2) });
    expect(s.view().game).toMatchObject({ secret: { ready: true }, board: { fleet: randomFleet(1) } });
  });

  it('skips the intermission when both tap next round', () => {
    const s = hosting();
    start(s, TICTACTOE_ID, 5);
    s.until('the round is over', (v) => v.game?.phase.kind === 'round_over', 60_000, tapper(s));
    s.send('next_round');
    s.until('the next round', playing, 1700);
  });

  it.each([
    ['host', hosting, 0],
    ['guest', joined, 1],
  ] as const)('pong publishes frames and confirmed points for host and guest: as the %s', (_, meet, me) => {
    const s = meet();
    start(s, PONG_ID, 1);
    // A finger on the right of the screen: the paddle at the bottom goes there.
    s.finger = fingerToField(0.75 * UNITS_W, UNITS_W, me);
    s.run(4000);
    const f = { ballX: 0, ballY: 0, mine: 0, theirs: 0 };
    unpackFrame(s.frames.at(-1)!, f);
    expect(Math.abs(f.mine - 0.75 * UNITS_W)).toBeLessThan(0.2);
    s.finger = NO_FINGER;
    s.run(1000);
    const from = s.frames.length;
    unpackFrame(s.frames.at(-1)!, f);
    expect(Math.abs(f.mine - 0.75 * UNITS_W)).toBeLessThan(0.2); // it stays where the finger left it
    s.finger = fingerToField(UNITS_PADDLE_HALF, UNITS_W, me);
    const n = s.frames.length;
    s.run(5000);
    expect(new Set(s.frames.slice(from)).size).toBeGreaterThan(100); // things move
    s.until('the round is over', (v) => v.game?.phase.kind === 'round_over', 240_000);
    expect(s.frames.length).toBeGreaterThan(n + 600);
    const games = s.views.flatMap((v) => (v.game?.gameId === PONG_ID ? [v.game] : []));
    expect(games.every((g) => g.board === null)).toBe(true);
    // Never taken back, and one at a time.
    const sums = games.map((g) => g.points[0] + g.points[1]);
    for (let i = 1; i < sums.length; i++) expect(sums[i]! - sums[i - 1]!).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < sums.length; i++) expect(sums[i]! - sums[i - 1]!).toBeLessThanOrEqual(1);
    const { points, phase } = games.at(-1)!;
    expect(Math.max(...points)).toBe(7);
    expect(phase).toMatchObject({ result: { kind: 'win', player: points[0] === 7 ? 0 : 1 } });
    // Off the screen again, so that the next match does not begin with this one's last frame.
    s.send('leave');
    expect(s.frames.at(-1)).toBe(NO_FRAME);
  });

  it('a command between the packet with the last point and the next tick does not show that point early', () => {
    const s = hosting();
    start(s, PONG_ID, 1);
    for (const end = s.world.timer.now() + 240_000; s.world.timer.now() < end && !stage('series_over')(s.view()); ) {
      s.run(1); // far shorter than a tick, so that packets come in between
      s.send('stop'); // ignored in a room, but the view is looked at again
    }
    const { phase, points } = s.view().game!;
    expect(phase.kind).toBe('round_over');
    expect(Math.max(...points)).toBe(7);
    const early = s.views.filter((v) => playing(v) && Math.max(...v.game!.points) === 7);
    expect(early).toEqual([]);
  });

  it('a new match starts at 0 : 0, whatever the last one stood at', () => {
    const p = pair();
    start2(p, PONG_ID);
    p.until('a point', () => p.b.view().game!.points.some((n) => n > 0), 60_000);
    p.a.send('to_lobby');
    p.until('the lobby', () => inLobby(p.a.view()) && inLobby(p.b.view()));
    const from = [p.a.views.length, p.b.views.length] as const;
    start2(p, PONG_ID);
    const views = [...p.a.views.slice(from[0]), ...p.b.views.slice(from[1])];
    for (const v of views) expect(v.game?.points ?? [0, 0]).toEqual([0, 0]);
  });

  it('logs one metric line per second while a session is up, rollbacks and tick included', () => {
    const s = hosting();
    s.run(500);
    expect(s.lines).toEqual([]); // nothing has been measured yet
    start(s, PONG_ID);
    s.run(10_000);
    const from = s.lines.length;
    s.run(10_000);
    const lines = s.lines.slice(from);
    expect(Math.abs(lines.length - 10)).toBeLessThanOrEqual(1);
    const format = /^BTGAME_METRIC rtt_p50=\d+ rtt_p95=\d+ rtt_p99=\d+ jitter=\d+ queue=\d+ rollbacks=(\d+) tick=(\d+)$/;
    const parsed = lines.map((l) => format.exec(l)!.slice(1).map(Number));
    expect(parsed.at(-1)![0]).toBeGreaterThan(0);
    expect(parsed[1]![1]! - parsed[0]![1]!).toBeGreaterThan(50);
    s.send({ type: 'debug_link', cut: true });
    s.run(1000);
    const cut = s.lines.length;
    s.run(5000);
    expect(s.lines).toHaveLength(cut);
    s.send('leave');
    s.run(5000);
    expect(s.lines).toHaveLength(cut);
  });
});

describe('losing each other', () => {
  it.each([
    ['tic-tac-toe', TICTACTOE_ID],
    ['pong', PONG_ID],
    ['sea battle, while placing the ships', SEABATTLE_ID],
    ['card match', MEMORY_4X4_ID],
    ['darts', DARTS_ID],
    ['chess', CHESS_10_ID],
  ])('debug_link cut for 6 s shows reconnecting, then the match goes on: %s', (_, id) => {
    const s = hosting();
    start(s, id);
    s.run(3000);
    s.send({ type: 'debug_link', cut: true });
    const seen: string[] = [];
    s.run(6000, () => {
      if (s.view().room!.link !== seen.at(-1)) seen.push(s.view().room!.link);
      expect(s.view().game?.gameId).toBe(id); // the dead match stays to be looked at
    });
    expect(seen).toEqual(['ok', 'hold_on', 'reconnecting']);
    s.send({ type: 'debug_link', cut: false });
    s.until('the friend, who has been dialling all along, is back', link('ok'), REDIAL_MS + 500);
    s.until('the match goes on', playing, 3000);
    expect(s.view().room!.stage).toBe('match');
  });

  it('a link lost in the middle of sea battle starts the round again, with nothing left of the fleets', () => {
    const s = hosting();
    start(s, SEABATTLE_ID);
    const play = captain(s);
    s.until('some shots', (v) => (v.game!.board as SeaView).target.filter((m) => m !== '').length > 5, 120_000, play);
    s.send({ type: 'debug_link', cut: true });
    s.run(6000);
    s.send({ type: 'debug_link', cut: false });
    s.until('the round begins again', (v) => link('ok')(v) && playing(v), REDIAL_MS + 3500);
    expect(s.view().game).toMatchObject({ secret: { stage: 'commit', ready: false, friendReady: false }, board: { fleet: null, last: null } });
    s.until('and comes to its end', (v) => v.game?.phase.kind === 'round_over', 600_000, play);
    expect(s.view().game!.phase).toMatchObject({ result: { kind: 'win' } });
  });

  it('a paused app (10 s without pace) does not lose the room', () => {
    const s = hosting();
    start(s, PONG_ID);
    s.run(2000);
    const before = s.world.timer.now();
    const clock = s.world.timer;
    s.host.pace(1e7); // however long it was
    // What is made up for at once is bounded, or the screen would stand still.
    expect(clock.now() - before).toBeLessThanOrEqual(1000);
    expect(s.view()).toMatchObject({ mode: 'room', room: { stage: 'match', link: 'ok' } });
  });

  it('leave returns to idle and stops advertising', () => {
    const p = pair();
    const heard: (JoinTicket | null)[] = [];
    p.world.phone('Watcher', '00:03').scan((ad) => heard.push(decodeAdvert(ad.advert)), () => {});
    p.run(1000);
    expect(heard).toEqual([]); // the friend is here
    p.a.send('leave');
    expect(p.a.view()).toMatchObject({ mode: 'idle', ticket: null, room: null, game: null, problem: null, visible: 'no' });
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });
    expect(heard).toEqual([]);
    p.a.send('host');
    p.run(1000);
    expect(heard.at(-1)).toEqual(p.a.view().ticket);
    p.a.send('stop');
    let n = heard.length;
    p.run(1000);
    expect(heard).toHaveLength(n);
    p.a.send('host');
    p.run(1000);
    p.a.host.dispose();
    n = heard.length;
    p.run(1000);
    expect(heard).toHaveLength(n);
  });

  it('advertises for as long as the friend is missing, also after giving up', () => {
    const p = pair();
    let heard = 0;
    p.world.phone('Watcher', '00:03').scan(() => heard++, () => {});
    p.link().cut();
    p.run(4500);
    expect(heard).toBe(0);
    p.run(30_000);
    expect(p.a.view().room!.link).toBe('gave_up');
    const n = heard;
    p.run(1000);
    expect(heard).toBeGreaterThan(n);
  });

  it('hosting and stopping again does not cut the goodbye short; a second goodbye does', () => {
    const p = pair();
    p.a.send('leave');
    p.a.send('host');
    p.a.send('stop');
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });

    const n = neighbourhood();
    let open = 0;
    const phone = n.world.phone('Host', '00:01');
    const counted: Nearby = {
      ...phone,
      listen: () => {
        const c = phone.listen();
        open++;
        let over = false;
        const dispose = () => {
          if (!over) open--;
          over = true;
          c.dispose();
        };
        return { open: () => c.open(), dispose };
      },
    };
    const a = n.app(counted, 1);
    /** A friend that finds us at once. */
    const quick = (name: string, address: string, id: number) =>
      n.app(
        {
          ...n.world.phone(name, address),
          discover: (found) => {
            found({ name: 'Host', address: '00:01' });
            return () => {};
          },
        },
        id
      );
    const meet = (friend: Screens) => {
      a.send('host');
      friend.send({ type: 'join', ticket: a.view().ticket! });
      n.until('they meet', () => inLobby(a.view()), 450);
    };
    meet(quick('B', '00:02', 2));
    n.link().setOptions({ dropRate: 1 }); // this goodbye waits in vain to be confirmed
    a.send('leave');
    expect(open).toBe(1);
    meet(quick('C', '00:03', 3));
    expect(open).toBe(2);
    a.send('leave');
    expect(open).toBe(1);
    n.run(1000);
    expect(open).toBe(0);
  });

  it('nor does it on a radio that is slow to report a closed link', () => {
    const p = pair({ closeMs: 50 });
    p.a.send('leave');
    p.a.send('host');
    p.a.send('stop');
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });
    expect(p.sched.pending()).toBe(0);
  });

  it('calling off a join at any moment never leaves the host waiting for us to come back', () => {
    let told = 0;
    for (let ms = 0; ; ms += 10) {
      const n = neighbourhood();
      const a = n.app(n.world.phone('Host', '00:01'), 1);
      const b = n.app(n.world.phone('Guest', '00:02'), 2);
      a.send('host');
      n.run(200); // visible by now
      b.send({ type: 'join', ticket: a.view().ticket! });
      n.run(ms);
      if (b.view().mode === 'room') break;
      b.send('stop');
      expect(b.view()).toMatchObject({ mode: 'idle', problem: null });
      n.run(6000);
      const { mode, problem } = a.view();
      if (mode === 'idle') {
        expect(problem).toEqual({ kind: 'peer_left' });
        told++;
      } else expect(mode, `stopped after ${ms} ms`).toBe('hosting');
      a.host.dispose();
      expect(n.sched.pending()).toBe(0);
    }
    expect(told).toBeGreaterThan(0);
  });

  it('the goodbye goes out while the player already hosts again', () => {
    const p = pair();
    p.a.send('leave');
    p.a.send('host');
    const { ticket } = p.a.view();
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });
    p.b.send({ type: 'join', ticket: ticket! });
    p.until('they meet again', () => inLobby(p.a.view()) && inLobby(p.b.view()));
  });

  it('host, scan and join end the running room first', () => {
    for (const c of ['host', 'scan', { type: 'join', ticket: { code: 'AAAA', nameHash: 1 } }] as const) {
      const p = pair();
      p.a.send(c);
      expect(p.a.view()).toMatchObject({ room: null, problem: null });
      p.run(1000);
      expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });
    }
  });

  it('a friend whose app restarted finds the same game again and gets back into the series', () => {
    const p = pair();
    const tapA = tapper(p.a);
    const tapB = tapper(p.b);
    const both = () => {
      tapA();
      tapB();
    };
    start2(p, TICTACTOE_ID, 5);
    p.until('a round won', () => p.a.view().room!.series.wins.some((w) => w > 0), 60_000, both);
    p.until('the next round', () => playing(p.a.view()) && playing(p.b.view()));
    const { series } = p.a.view().room!;
    p.b.host.dispose();

    const again = p.app(p.guestPhone, 2);
    again.send('scan');
    p.run(4000);
    expect(again.view().hosts).toEqual([]); // not advertised yet: a short gap is none of the neighbours' business
    p.until('our game is advertised again', () => again.view().hosts.length > 0, 3000);
    expect(p.a.view().room!.link).toBe('reconnecting');
    expect(again.view().hosts).toEqual([{ ticket: p.a.view().ticket, nickname: 'Ayşe' }]);
    again.send({ type: 'join', ticket: again.view().hosts[0]!.ticket });
    p.until('the match goes on', () => again.view().room?.stage === 'match' && playing(again.view()) && playing(p.a.view()));
    expect(again.view().room!.series).toEqual(series);
    expect(p.a.view().room).toMatchObject({ link: 'ok', series });

    // And the advert is gone again.
    const third = p.app(p.world.phone('Third', '00:03'), 3);
    third.send('scan');
    p.run(1000);
    expect(third.view().hosts).toEqual([]);
  });

  it('while reconnecting an advertise error is ignored, and make_visible asks again', () => {
    const p = pair();
    p.hostPhone.fail('advertise_failed');
    p.link().cut();
    p.run(6000);
    expect(p.a.view()).toMatchObject({ mode: 'room', problem: null, room: { link: 'reconnecting' } });
    p.a.send('make_visible');
    expect(p.a.view().visible).toBe('asking');
    p.run(30_000);
    expect(p.a.view()).toMatchObject({ mode: 'room', visible: 'yes', room: { link: 'gave_up' } });
    p.link().restore();
    p.a.send('retry');
    expect(p.a.view().room!.link).toBe(linkStage(5000));
    p.b.send('retry');
    p.until('back', () => link('ok')(p.a.view()) && link('ok')(p.b.view()), 3 * REDIAL_MS);
  });

  it('a room that ends by itself leaves its reason, also in the middle of a match', () => {
    const p = pair();
    start2(p, PONG_ID);
    p.a.send('leave');
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', room: null, game: null, problem: { kind: 'peer_left' } });
    p.b.send('scan');
    expect(p.b.view()).toMatchObject({ mode: 'scanning', problem: null });
  });
});

function start2(p: ReturnType<typeof pair>, gameId: number, bestOf: 1 | 3 | 5 = 3) {
  p.a.send({ type: 'rounds', bestOf });
  p.until('both choices', () => p.a.view().room?.pick.mine === gameId && p.b.view().room?.pick.mine === gameId, 1000, () => {
    for (const x of [p.a, p.b]) x.send({ type: 'choose', gameId });
  });
  p.until('both play', () => playing(p.a.view()) && playing(p.b.view()));
}

describe('what the screens hear', () => {
  it('every view survives structuredClone', () => {
    const s = hosting();
    start(s, TICTACTOE_ID, 1);
    s.until('series_over', stage('series_over'), 60_000, tapper(s));
    s.send({ type: 'debug_link', cut: true });
    s.run(6000);
    s.send({ type: 'debug_link', cut: false });
    s.until('back', link('ok'));
    s.send('to_lobby');
    s.until('the lobby', inLobby);
    start(s, PONG_ID);
    s.run(3000);
    s.send('leave');
    s.send('scan');
    s.until('the friend', (v) => v.hosts.length > 0);
    expect(s.views.length).toBeGreaterThan(20);
    for (const v of s.views) expect(structuredClone(v)).toEqual(v);
  });

  it('a new view only when something changed, at most one per tick and one per command', () => {
    const s = hosting();
    start(s, PONG_ID);
    s.until('a point', (v) => v.game!.points[0] + v.game!.points[1] > 0, 60_000);
    for (let i = 1; i < s.views.length; i++) expect(s.views[i], `view ${i}`).not.toEqual(s.views[i - 1]);
    // A step of 5 ms has one tick at most.
    let most = 0;
    const p = pair();
    start2(p, TICTACTOE_ID, 1);
    for (let i = 0; i < 4000; i++) {
      const n = p.b.views.length;
      p.sched.advanceBy(5);
      most = Math.max(most, p.b.views.length - n);
      tapper(p.a)();
      tapper(p.b)();
    }
    expect(p.a.view().room!.stage).toBe('series_over');
    expect(most).toBe(1);
  });

  it('power save changed during the dial still reaches the friend', () => {
    const n = neighbourhood();
    const guestPhone = n.world.phone('Guest', '00:02');
    const a = n.app(n.world.phone('Host', '00:01'), 1);
    let dialled = false;
    const dial: Nearby['dial'] = (address) => {
      dialled = true;
      return guestPhone.dial(address);
    };
    const b = n.app({ ...guestPhone, dial }, 2);
    a.send('host');
    b.send({ type: 'join', ticket: a.view().ticket! });
    n.until('the dial', () => dialled);
    b.send({ type: 'profile', nickname: '', powerSave: true });
    n.until('the lobby', () => inLobby(a.view()) && inLobby(b.view()));
    n.run(500);
    expect(a.view().room!.peer!.powerSave).toBe(true);
  });

  it('advertises a nickname that fits', () => {
    const n = neighbourhood();
    const heard: string[] = [];
    n.world.phone('Watcher', '00:03').scan((ad) => heard.push(ad.nickname), () => {});
    const s = n.app(n.world.phone('Host', '00:01'), 1);
    const long = 'Çok uzun bir takma ad, sığmaz';
    s.send({ type: 'profile', nickname: long, powerSave: false });
    s.send('host');
    n.run(300);
    expect(heard).toEqual([cutNickname(long)]);
  });

  it('power save goes to the friend at once, a new nickname with the next room', () => {
    const p = pair();
    expect(p.a.view().room!.peer).toEqual({ nickname: 'Işıl', powerSave: true });
    p.b.send({ type: 'profile', nickname: 'Yeni', powerSave: false });
    p.run(200);
    expect(p.a.view().room!.peer).toEqual({ nickname: 'Işıl', powerSave: false });
    p.b.send('leave');
    p.run(1000);
    p.a.send('host');
    p.b.send({ type: 'join', ticket: p.a.view().ticket! });
    p.until('the lobby', () => inLobby(p.a.view()));
    expect(p.a.view().room!.peer).toEqual({ nickname: 'Yeni', powerSave: false });
  });

  it('a screen that throws or gives commands from onView does no harm', () => {
    const p = pair();
    p.b.onView = () => {
      throw new Error('broken screen');
    };
    p.a.onView = (v) => {
      if (v.room?.stage === 'match') p.a.send('to_lobby');
    };
    p.until('both choices', () => p.a.view().room!.pick.theirs !== null, 1000, () => p.b.send({ type: 'choose', gameId: PONG_ID }));
    p.a.send({ type: 'choose', gameId: PONG_ID });
    p.until('they were in the match', () => p.b.views.some(stage('match')));
    p.until('and are back', () => inLobby(p.a.view()) && inLobby(p.b.view()));
    const errors = () => p.b.lines.filter((l) => l.startsWith('BTGAME_ERROR'));
    expect(errors()).toEqual(['BTGAME_ERROR Error: broken screen']);
    p.b.send('host'); // another game, so it is told again
    expect(errors()).toHaveLength(2);
  });
});

describe('the loop', () => {
  it('ticks every room exactly once per tick, also in the tick that hands it over', () => {
    const ticks = new Map<Room, number[]>();
    const tick = Room.prototype.tick;
    const spy = vi.spyOn(Room.prototype, 'tick').mockImplementation(function (this: Room, t) {
      ticks.set(this, [...(ticks.get(this) ?? []), t]);
      tick.call(this, t);
    });
    try {
      const p = pair();
      p.run(500);
      p.b.send('leave');
      p.run(500);
    } finally {
      spy.mockRestore();
    }
    expect(ticks.size).toBe(2);
    for (const ts of ticks.values()) {
      expect(ts.length).toBeGreaterThan(30);
      expect(ts).toEqual(ts.map((_, i) => ts[0]! + i));
    }
  });

  it('a tick that throws is logged once and costs no keepalive', () => {
    const p = pair();
    start2(p, PONG_ID);
    // The game throws on every tick from now on.
    const room = (p.a.host as unknown as { room: { match(): { ctl: { update(t: number): void } } } }).room;
    let thrown = 0;
    room.match().ctl.update = () => {
      thrown++;
      throw new Error('broken\ngame');
    };
    p.run(10_000);
    expect(thrown).toBeGreaterThan(500);
    expect(p.a.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual(['BTGAME_ERROR Error: broken game']);
    expect(p.b.view().room!.link).toBe('ok');
    // Nor does an error that says something else every time fill the log.
    room.match().ctl.update = (t) => {
      throw new Error(`broken at ${t}`);
    };
    p.run(5000);
    expect(p.a.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toHaveLength(20);
    p.a.send('leave');
    p.run(1000);
    expect(p.b.view()).toMatchObject({ mode: 'idle', problem: { kind: 'peer_left' } });
  });

  it('runs only while there is something to tick', () => {
    const p = pair();
    p.a.send('leave');
    p.run(2000);
    expect(p.sched.pending()).toBe(0);
    p.a.send('host');
    p.run(1000);
    p.a.send('stop');
    expect(p.sched.pending()).toBe(0);
    p.b.send({ type: 'join', ticket: { code: 'AAAA', nameHash: hashName('nobody') } });
    p.run(100);
    p.b.send('stop');
    expect(p.sched.pending()).toBe(0);
  });

  it('shows no frame after dispose(), also when a screen disposes from onView', () => {
    const s = hosting();
    start(s, PONG_ID);
    let shown = -1;
    s.onView = () => {
      s.host.dispose();
      shown = s.frames.length;
    };
    s.run(60_000); // a point at the latest
    expect(shown).toBeGreaterThan(0);
    expect(s.frames).toHaveLength(shown);
  });

  it('dispose() leaves no timers in the world, whatever was going on', () => {
    const cases: Record<string, (s: Screens, n: ReturnType<typeof neighbourhood>) => void> = {
      hosting: (s, n) => {
        s.send('host');
        n.run(1000);
      },
      scanning: (s, n) => {
        n.world.phone('Other', '00:09').advertise({ advert: encodeAdvert({ code: 'AAAA', nameHash: 1 }), nickname: 'x' });
        s.send('scan');
        n.run(1000);
        expect(s.view().hosts).toHaveLength(1);
      },
      searching: (s, n) => {
        s.send({ type: 'join', ticket: { code: 'AAAA', nameHash: 1 } });
        n.run(1000);
      },
    };
    for (const [name, prepare] of Object.entries(cases)) {
      const n = neighbourhood();
      let paced = 0;
      const s = n.app(n.world.phone('Phone', '00:01'), 1, { pace: () => void paced++ });
      prepare(s, n);
      const views = s.views.length;
      s.host.dispose();
      s.host.dispose();
      expect(n.sched.pending(), name).toBe(0);
      s.send('host');
      s.host.pace(1);
      expect([s.views.length, n.sched.pending(), paced], name).toEqual([views, 0, 0]);
    }
    const p = pair();
    start2(p, PONG_ID);
    p.a.send('leave'); // its goodbye is still going out
    p.a.host.dispose();
    p.b.host.dispose();
    expect(p.sched.pending()).toBe(0);
  });
});

describe('the simulated world', () => {
  it('is deterministic for a seed', () => {
    const play = (seed: number) => {
      const s = joined({ seed });
      const move = tapper(s);
      const tap = (gameId: number) => () => {
        if (inLobby(s.view())) s.send({ type: 'choose', gameId });
        move();
      };
      s.run(20_000, tap(TICTACTOE_ID));
      s.send('to_lobby');
      s.run(20_000, tap(PONG_ID));
      return { views: s.views, frames: s.frames, lines: s.lines };
    };
    const once = play(5);
    expect(once.frames.length).toBeGreaterThan(300);
    expect(play(5)).toEqual(once);
    expect(play(6).frames).not.toEqual(once.frames);
  });

  it('the friend puts its phone away when ours goes silent, and comes back for the next game', () => {
    const silent = (w: SimulatedWorld) => {
      w.timer.advanceBy(1500);
      return w.timer.pending();
    };
    const s = hosting();
    start(s, PONG_ID);
    s.send('leave');
    s.run(2000);
    expect(s.world.timer.pending()).toBe(0);
    s.send('scan');
    s.until('the friend hosts', (v) => v.hosts.length === 1, 3000);
    s.send('stop');
    s.run(2000);
    expect(s.world.timer.pending()).toBe(0);
    s.send('host');
    s.until('the friend joins', inLobby);
    s.host.dispose();
    expect(silent(s.world)).toBe(0);
  });

  it('the friend knows our advert for the game it is in, and goes on dialling', () => {
    const s = hosting();
    start(s, TICTACTOE_ID);
    s.send({ type: 'debug_link', cut: true });
    s.run(5500); // advertised again for half a second: starting anew would take 2 s more
    s.send({ type: 'debug_link', cut: false });
    s.until('the friend is back', link('ok'), REDIAL_MS + 300);
  });

  it('works on every profile, for either role', () => {
    for (const profile of ['good', 'typical', 'bad'] as const) {
      for (const seed of [1, 2, 3]) {
        start(hosting({ profile, seed }), PONG_ID);
        joined({ profile, seed });
      }
    }
  });

  it('leaving during a cut link and hosting again brings the friend to the new game', () => {
    const s = hosting();
    start(s, TICTACTOE_ID);
    s.send({ type: 'debug_link', cut: true });
    s.run(6000);
    s.send('leave');
    s.send({ type: 'debug_link', cut: false });
    s.send('host');
    s.until('the friend arrives', (v) => inLobby(v) && link('ok')(v));
    expect(s.view().room!.series.wins).toEqual([0, 0]);
  });

  it('the friend can still be joined after its visibility has run out once', () => {
    const s = simulated();
    s.send('scan');
    s.run(310_000);
    s.send({ type: 'join', ticket: s.view().hosts[0]!.ticket });
    s.until('the lobby', inLobby, 3000);
  });
});
