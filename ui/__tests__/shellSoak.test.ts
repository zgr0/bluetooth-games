import { describe, expect, it } from 'vitest';

import { RoomCodec } from '../../framework/room/roomMessages';
import type { BestOf } from '../../framework/room/series';
import { TickLoop } from '../../framework/tickLoop';
import { dartsBot } from '../../games/darts/bot';
import { CHESS_10_ID, CHESS_ID, type ChessView } from '../../games/chess/chess';
import { chessBot } from '../../games/chess/bot';
import { DARTS_ID, type DartsView } from '../../games/darts/darts';
import { CAST, QUESTIONS } from '../../games/findface/cast';
import { FINDFACE_ID } from '../../games/findface/findface';
import { MEMORY_4X4_ID, MEMORY_6X6_ID } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { randomFleet } from '../../games/seabattle/fleet';
import { SEABATTLE_ID } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID } from '../../games/tictactoe/tictactoe';
import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import { PROFILES, type ProfileName } from '../../transport/fake/profiles';
import type { Nearby, PeerConnector } from '../../transport/Nearby';
import type { Transport } from '../../transport/Transport';
import { NO_FINGER, UNITS_W } from '../pong/field';
import type { ShellCommand, ShellView } from '../shell/shellTypes';
import { inLobby, neighbourhood } from './shellHarness';

/** The phone, and every connection it has ever opened. */
function watched(phone: Nearby) {
  const opened: Transport[] = [];
  const watch = (c: PeerConnector): PeerConnector => ({
    dispose: () => c.dispose(),
    open: () => {
      const t = c.open();
      opened.push(t);
      return t;
    },
  });
  const nearby: Nearby = { ...phone, listen: () => watch(phone.listen()), dial: (address) => watch(phone.dial(address)) };
  return { nearby, opened };
}

const isChess = ({ game }: ShellView) => game?.gameId === CHESS_ID || game?.gameId === CHESS_10_ID;
const stateOf = ({ mode, room }: ShellView) => (room === null ? mode : `${room.stage} ${room.link}`);

/**
 * Two apps whose players tap at random for some minutes, while the link comes and
 * goes and strangers call. Now and then everything calms down, and then the two
 * must agree. `left` gets every state that somebody left from, `met` every stage
 * they were in together.
 */
function evening(seed: number, profile: ProfileName, left: Set<string>, met: Set<string>) {
  const n = neighbourhood({ seed, profile });
  const rng = new Xorshift32(deriveSeed(seed, 1));
  const chance = (one: number) => rng.range(1, one) === 1;
  const pick = <T>(list: readonly T[]) => list[rng.range(0, list.length - 1)]!;

  const phones = [1, 2].map((i) => {
    const { nearby, opened } = watched(n.world.phone(`Phone ${i}`, `00:0${i}`));
    return { app: n.app(nearby, i), opened };
  });
  const apps = phones.map((p) => p.app);

  const link = n.link();
  let fault: { until: number; end: () => void } | null = null;
  const trouble = () => {
    if (fault !== null && n.sched.now() < fault.until) return;
    fault?.end();
    fault = null;
    if (!chance(20)) return;
    const cut = chance(2);
    if (cut) link.cut();
    else link.setOptions({ dropRate: 1 });
    // Shorter than anybody notices, up to longer than the room waits.
    const ms = pick([rng.range(10, 400), rng.range(400, 3500), rng.range(3000, 9000), rng.range(9000, 45_000)]);
    fault = { until: n.sched.now() + ms, end: () => (cut ? link.restore() : link.setOptions({ dropRate: PROFILES[profile].dropRate })) };
  };

  /** Calls one of the two, says something that does not belong there, or nothing, and hangs up. */
  const stranger = n.world.phone('Stranger', '00:09');
  const codec = new RoomCodec();
  let calls: (() => void)[] = [];
  const call = () => {
    const victim = rng.range(0, 1);
    const transport = stranger.dial(`00:0${victim + 1}`).open();
    const session = new ProtocolSession({ transport, clock: n.sched, roleIntent: RoleIntent.GUEST, entropy: () => rng.nextU32() });
    const words = pick([
      () => null,
      () => Uint8Array.of(0x40, 1, 2),
      () => codec.bye(),
      () => codec.hello('ZZZZ', 999, false, 'x'),
      // The right code, but the friend is already there, or about to be.
      () => (apps[victim]!.view().room === null ? null : codec.hello(apps[victim]!.view().ticket?.code ?? 'ZZZZ', 999, false, 'x')),
    ]);
    session.onEstablished(() => {
      const bytes = words();
      if (bytes !== null) session.sendReliable(bytes);
    });
    session.start();
    transport.connect();
    const loop = new TickLoop({ timer: n.sched, onTick: (t) => session.pump(t) });
    loop.start();
    const hangUp = () => {
      session.close();
      loop.stop();
    };
    const id = n.sched.after(rng.range(100, 8000), hangUp);
    calls.push(() => {
      n.sched.cancel(id);
      hangUp();
    });
  };

  /** One tap on the way out. It must work from everywhere, whatever the link does. */
  const wayOut = (app: (typeof apps)[number]) => {
    const from = stateOf(app.view());
    left.add(from);
    app.send(app.view().room === null ? 'stop' : 'leave');
    expect(app.view(), `after leaving from ${from}`).toMatchObject({ mode: 'idle', room: null, game: null, problem: null });
  };

  const choose = (theirs: number | null | undefined): ShellCommand =>
    // Mostly what the friend wants, or they would hardly ever play.
    ({ type: 'choose', gameId: theirs != null && !chance(4) ? theirs : pick([PONG_ID, TICTACTOE_ID, SEABATTLE_ID, MEMORY_4X4_ID, MEMORY_6X6_ID, DARTS_ID, FINDFACE_ID, CHESS_ID, CHESS_10_ID]) });
  const inRoom = (theirs: number | null | undefined): ShellCommand =>
    pick<() => ShellCommand>([
      () => ({ type: 'rounds', bestOf: pick<BestOf>([1, 1, 3, 5]) }),
      () => choose(theirs),
      () => choose(theirs),
      () => ({ type: 'rematch' }),
      () => ({ type: 'next_round' }),
      () => (chance(3) ? { type: 'to_lobby' } : choose(theirs)),
      () => ({ type: 'retry' }),
      () => ({ type: 'profile', nickname: 'x', powerSave: chance(2) }),
    ])();
  const tap = (app: (typeof apps)[number]) => {
    const { mode, hosts } = app.view();
    const other = apps.find((x) => x !== app)!.view().mode;
    app.finger = chance(4) ? NO_FINGER : rng.range(0, UNITS_W);
    if (mode === 'idle') app.send(other === 'hosting' ? 'scan' : other === 'scanning' ? 'host' : pick(['host', 'scan']));
    // Two who both host, or both search, have to think again.
    else if (chance(mode === other && mode !== 'room' ? 4 : 40)) wayOut(app);
    // So would most people, once the app has given up. It seldom comes to that.
    else if (app.view().room?.link === 'gave_up' && chance(6)) wayOut(app);
    else if (mode === 'scanning' && hosts.length > 0) app.send({ type: 'join', ticket: pick(hosts).ticket });
    else if (mode === 'hosting' && chance(8)) app.send('make_visible');
    else if (mode === 'room' && chance(3)) app.send(inRoom(app.view().room?.pick.theirs));
  };

  const throwAt = dartsBot(seed);
  const moveAt = chessBot(seed);

  const calmDown = () => {
    fault?.end();
    fault = null;
    for (const end of calls) end();
    calls = [];
    for (const { app } of phones) app.finger = NO_FINGER;
    // Longer than any wait there is.
    n.run(35_000);
  };
  const agree = () => {
    const [a, b] = apps.map((x) => x.view().room);
    if (a?.link !== 'ok' || b?.link !== 'ok') return;
    met.add(a.stage);
    // In the lobby, `series` is only what is left of the last match.
    const shown = (r: typeof a) => ({ stage: r.stage, reachable: r.reachable, bestOf: r.pick.bestOf, series: r.stage === 'lobby' ? null : r.series });
    expect(shown(a)).toEqual({ ...shown(b), reachable: true });
    expect(a.me + b.me).toBe(1);
    expect([a.pick.mine, a.pick.theirs]).toEqual([b.pick.theirs, b.pick.mine]);
    // Nobody is left waiting for a match that both want.
    if (a.stage === 'lobby' && a.pick.mine !== null) expect(a.pick.mine).not.toBe(a.pick.theirs);
  };

  for (let i = 1; i <= 240; i++) {
    trouble();
    if (chance(20)) call();
    tap(pick(apps));
    // Whoever has the turn takes it, or a series would hardly ever get to its end.
    for (const app of apps) {
      const id = app.view().game?.gameId;
      const sea = id === SEABATTLE_ID;
      const cells = sea ? 100 : id === MEMORY_4X4_ID ? 16 : id === MEMORY_6X6_ID ? 36 : 9;
      if (sea && chance(4)) app.send({ type: 'commit', secret: randomFleet(rng.nextU32()) });
      // Many at once, or no round of Sea Battle would come to its end.
      for (let k = sea ? 12 : id === DARTS_ID ? 0 : 1; k > 0; k--) {
        app.send({ type: 'move', intent: { cell: rng.range(0, cells - 1) } });
        if (sea) n.run(60);
      }
    }
    for (const app of apps) {
      if (app.view().game?.gameId !== FINDFACE_ID) continue;
      if (chance(2)) app.send({ type: 'commit', secret: rng.range(-1, CAST.characters.length) }); // the first and the last are nobody
      const intent = chance(8)
        ? { kind: 'guess', character: rng.range(-1, CAST.characters.length) }
        : { kind: 'ask', question: rng.range(-1, QUESTIONS.length) };
      app.send({ type: 'move', intent });
    }
    // One dart each in turn, so both have to be there for it, and it takes many.
    for (let k = 12; k > 0 && apps.some((app) => app.view().game?.gameId === DARTS_ID); k--) {
      for (const app of apps) {
        const { game } = app.view();
        if (game?.gameId !== DARTS_ID || game.board === null) continue;
        // Whether it is their turn or not, and now and then to no place at all.
        app.send({ type: 'move', intent: chance(9) ? { x: rng.range(-1000, 1000), y: NaN } : throwAt(game.board as DartsView) });
      }
      n.run(60);
    }
    // Many moves, and now and then something that is none, or an end that somebody has chosen.
    for (let k = 12; k > 0 && apps.some((app) => isChess(app.view())); k--) {
      for (const app of apps) {
        const board = app.view().game?.board as ChessView | null | undefined;
        if (!isChess(app.view()) || board == null) continue;
        const other = () => ({ kind: pick(['draw', 'draw', 'decline', 'flag', 'resign', 'move', 'nothing']), move: rng.range(-5, 0x10000) });
        const intent = chance(25) ? other() : moveAt(board);
        if (intent !== null) app.send({ type: 'move', intent });
      }
      n.run(60);
    }
    n.run(chance(4) ? rng.range(500, 6000) : rng.range(0, 250));
    if (i % 40 > 0) continue;
    calmDown();
    agree();
  }

  // Nothing of all that keeps them from meeting again.
  for (const app of apps) wayOut(app);
  const [host, guest] = apps as [(typeof apps)[number], (typeof apps)[number]];
  host.send('host');
  guest.send({ type: 'join', ticket: host.view().ticket! });
  n.until('both are in the lobby again', () => inLobby(host.view()) && inLobby(guest.view()), 60_000);

  for (const app of apps) wayOut(app);
  n.run(20_000);
  expect(n.sched.pending()).toBe(0);
  for (const { app, opened } of phones) {
    expect(app.view().mode).toBe('idle');
    expect(opened.filter((t) => t.state() !== 'disconnected')).toEqual([]);
    expect(app.lines.filter((l) => l.startsWith('BTGAME_ERROR'))).toEqual([]);
    app.host.dispose();
  }
}

describe('two apps, whatever the players and the radio do', () => {
  const [left, met] = [new Set<string>(), new Set<string>()];

  // In parts, or a busy machine would need longer than a test may take.
  it.each([1, 17, 33])('agree once they are connected, can always leave, and leave nothing behind: 16 evenings from %i', (from) => {
    for (let seed = from; seed < from + 16; seed++) evening(seed, (['good', 'typical', 'bad'] as const)[seed % 3]!, left, met);
  });

  // The rarest of these come up in one evening out of ten.
  it('and the evenings were not too quiet to show anything', () => {
    expect([...met].sort()).toEqual(['lobby', 'match', 'series_over']);
    expect([...left]).toEqual(
      expect.arrayContaining(['hosting', 'scanning', 'joining', 'lobby ok', 'match ok', 'series_over ok', 'match reconnecting', 'match gave_up'])
    );
  });
});
