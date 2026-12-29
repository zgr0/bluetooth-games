import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Phase } from '../../framework/match/lobbyFsm';
import type { LinkStage } from '../../framework/room/linkStage';
import type { RoomView } from '../../framework/room/room';
import { newSeries } from '../../framework/room/series';
import { CHESS_ID } from '../../games/chess/chess';
import { DARTS_ID } from '../../games/darts/darts';
import { FINDFACE_ID } from '../../games/findface/findface';
import { MEMORY_4X4_ID } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { SEABATTLE_ID } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID, type TttView } from '../../games/tictactoe/tictactoe';
import { renderSounds } from '../../scripts/make-sounds.mjs';
import { cuesFor, type Cue } from '../feedback/cues';
import { NO_FINGER } from '../pong/field';
import { ShellHost } from '../shell/shellHost';
import type { ShellView } from '../shell/shellTypes';
import { createSimulatedWorld } from '../shell/simulatedFriend';

const IDLE: ShellView = {
  mode: 'idle', ticket: null, visible: 'no', hosts: [], problem: null, room: null, game: null, simulated: false,
};
const LOBBY: RoomView = {
  stage: 'lobby', link: 'ok', reachable: true, me: 0, peer: { nickname: 'Işıl', powerSave: false }, pick: { mine: null, theirs: null, bestOf: 3 },
  series: newSeries(3), rematch: { local: false, peer: false }, notice: null, end: null,
};
const PLAYING: Phase = { kind: 'playing', round: 0 };
/** The match has died with its session. */
const DEAD: Phase = { kind: 'ended', reason: { kind: 'session', failure: { kind: 'peer_timeout' } } };
const over = (player: 0 | 1 | null, peerRematch = false): Phase => ({
  kind: 'round_over', round: 0, localRematch: false, peerRematch,
  result: player === null ? { kind: 'draw' } : { kind: 'win', player },
});

const room = (r: Partial<RoomView> = {}): ShellView => ({ ...IDLE, mode: 'room', room: { ...LOBBY, ...r } });
const inMatch = (game: Partial<NonNullable<ShellView['game']>>, r: Partial<RoomView> = {}): ShellView => ({
  ...room({ stage: 'match', ...r }),
  game: { gameId: TICTACTOE_ID, phase: PLAYING, board: null, points: [0, 0], clock: null, secret: null, ...game },
});
const turn = (isMyTurn: boolean, r: Partial<RoomView> = {}, phase: Phase = PLAYING) => inMatch({ board: { isMyTurn }, phase }, r);
const pong = (a: number, b: number, r: Partial<RoomView> = {}, phase: Phase = PLAYING) =>
  inMatch({ gameId: PONG_ID, points: [a, b], phase }, r);
const sea = (isMyTurn: boolean, hits = 0, stage: 'commit' | 'play' | 'reveal' = 'play') =>
  inMatch({ gameId: SEABATTLE_ID, board: { isMyTurn, hits }, secret: { stage, ready: true, friendReady: stage !== 'commit', theirs: null } });
const cards = (isMyTurn: boolean, pairs: number, friendPairs = 0) => inMatch({ gameId: MEMORY_4X4_ID, board: { isMyTurn, pairs, friendPairs } });
const chess = (isMyTurn: boolean, offer = '') => inMatch({ gameId: CHESS_ID, board: { isMyTurn, offer } });
const darts = (isMyTurn: boolean, thrown: number) => inMatch({ gameId: DARTS_ID, board: { isMyTurn, thrown } });
const faces = (isMyTurn: boolean, stage: 'commit' | 'play' = 'play') =>
  inMatch({ gameId: FINDFACE_ID, board: { isMyTurn }, secret: { stage, ready: true, friendReady: stage !== 'commit', theirs: null } });
const wins = (a: number, b: number) => ({ series: newSeries(3, [a, b]) });

describe('cuesFor', () => {
  it.each<[string, ShellView, ShellView, Cue]>([
    ['the friend arrives', { ...IDLE, mode: 'hosting' }, room(), 'connected'],
    ['we have joined', { ...IDLE, mode: 'joining' }, room({ me: 1 }), 'connected'],
    ['the friend has moved', turn(false), turn(true), 'your_turn'],
    ['the round begins with us', turn(false, {}, { kind: 'lobby' }), turn(true), 'your_turn'],
    ['our point', pong(2, 3), pong(3, 3), 'point'],
    ["the friend's point", pong(2, 3), pong(2, 4), 'point'],
    ['both fleets are placed, and we begin', sea(true, 0, 'commit'), sea(true), 'your_turn'],
    ['the friend has missed', sea(false, 3), sea(true, 3), 'your_turn'],
    ['our shot has hit', sea(true, 3), sea(true, 4), 'point'],
    ['we have found a pair', cards(true, 2), cards(true, 3), 'point'],
    ['the friend’s miss is turned back', cards(false, 2, 1), cards(true, 2, 1), 'your_turn'],
    ['the friend has moved', chess(false), chess(true), 'your_turn'],
    ['the friend’s dart has landed', darts(false, 3), darts(true, 4), 'your_turn'],
    ['both have picked a face, and we begin', faces(true, 'commit'), faces(true), 'your_turn'],
    ['the friend has asked', faces(false), faces(true), 'your_turn'],
    ['we win a round', pong(6, 3), pong(7, 3, wins(1, 0), over(0)), 'win'],
    ['we lose a round', pong(3, 6), pong(3, 7, wins(0, 1), over(1)), 'lose'],
    ['the guest wins a round', pong(3, 6, { me: 1 }), pong(3, 7, { me: 1, ...wins(0, 1) }, over(1)), 'win'],
    [
      'the guest loses the series',
      turn(false, { me: 1, ...wins(1, 0) }),
      turn(false, { me: 1, stage: 'series_over', ...wins(2, 0) }, over(0)),
      'lose',
    ],
    ['we win a round in the tick that loses the link', pong(6, 3), pong(7, 3, wins(1, 0), DEAD), 'win'],
    ['we lose the series in that tick', turn(false, wins(0, 1)), turn(false, { stage: 'series_over', ...wins(0, 2) }, DEAD), 'lose'],
    ['the friend goes missing', pong(1, 1, { link: 'hold_on' }), pong(1, 1, { link: 'reconnecting' }), 'link_trouble'],
    ['also in the lobby', room({ link: 'ok' }), room({ link: 'reconnecting' }), 'link_trouble'],
    ['missed the stage in between', room({ link: 'hold_on' }), room({ link: 'gave_up' }), 'link_trouble'],
    ['the friend is back', room({ link: 'reconnecting' }), room({ link: 'ok' }), 'link_back'],
    ['back after we gave up', room({ link: 'gave_up' }), room({ link: 'ok' }), 'link_back'],
  ])('%s', (_, before, after, cue) => {
    expect(cuesFor(before, after)).toEqual([cue]);
    expect(cuesFor(after, after)).toEqual([]);
    expect(cuesFor(after, structuredClone(after))).toEqual([]);
  });

  const link = (l: LinkStage) => turn(true, { link: l });
  it.each<[string, ShellView, ShellView]>([
    ['our turn, but the fleets are not placed yet', sea(false, 0, 'commit'), sea(true, 0, 'commit')],
    ['our shot has missed', sea(true, 3), sea(false, 3)],
    ['the friend has found a pair', cards(false, 2, 1), cards(false, 2, 2)],
    ['our two cards do not match', cards(true, 2), cards(false, 2)],
    ['our dart has landed', darts(true, 4), darts(false, 5)],
    ['our question is answered', faces(true), faces(false)],
    ['hold on', link('ok'), link('hold_on')],
    ['hold on is over', link('hold_on'), link('ok')],
    ['giving up', link('reconnecting'), link('gave_up')],
    ['trying again', link('gave_up'), link('reconnecting')],
    ['a draw', turn(false), turn(false, {}, over(null))],
    ['a draw on the last point', pong(6, 6), pong(7, 6, {}, over(null))],
    ['our move', turn(true), turn(false)],
    ['the friend wants the next round', turn(false, wins(1, 0), over(0)), turn(false, wins(1, 0), over(0, true))],
    ['a new round, back at 0 : 0', pong(7, 3, wins(1, 0), over(0)), pong(0, 0, wins(1, 0))],
    ['a board nobody plays on any more', turn(false), turn(true, {}, { kind: 'ended', reason: { kind: 'left' } })],
    ['a round broken off by the link', pong(6, 3), pong(6, 3, {}, DEAD)],
    ['a score that comes later than the end of the match', pong(6, 3, {}, DEAD), pong(6, 3, wins(1, 0), DEAD)],
    ['leaving', link('reconnecting'), IDLE],
    // The host saw the end of a round that we did not.
    [
      'its score, with the next match',
      pong(6, 3, {}, { kind: 'ended', reason: { kind: 'send_failed' } }),
      pong(0, 0, wins(1, 0), { kind: 'lobby' }),
    ],
    ['its score, which decides the series', turn(false, wins(1, 0)), room({ stage: 'series_over', ...wins(2, 0) })],
  ])('nothing for: %s', (_, before, after) => {
    expect(cuesFor(before, after)).toEqual([]);
  });

  it('gives only the most important of several', () => {
    const missing = { link: 'reconnecting' } as const;
    const won = { ...wins(1, 0) };
    expect(cuesFor(pong(6, 3), pong(7, 3, { ...won, ...missing }, over(0)))).toEqual(['link_trouble']);
    expect(cuesFor(pong(6, 3, missing), pong(7, 3, won, over(0)))).toEqual(['link_back']);
    expect(cuesFor(turn(false, missing), turn(true))).toEqual(['link_back']);
    expect(cuesFor(pong(6, 3), pong(7, 3, won, over(0)))).toEqual(['win']);
    expect(cuesFor(IDLE, turn(true))).toEqual(['connected']);
  });
});

describe('the cues of whole matches', () => {
  /** Hosts for the simulated friend, and notes the cues between one view and the next. */
  function evening() {
    const cues: Cue[] = [];
    const views: ShellView[] = [];
    const view = () => views.at(-1)!;
    const host = new ShellHost(createSimulatedWorld(1, 'typical'), {
      readFinger: () => NO_FINGER,
      showFrame: () => {},
      onView: (v) => {
        if (views.length > 0) cues.push(...cuesFor(view(), v));
        views.push(v);
      },
      onLog: () => {},
    });
    let now = 0;
    /** Taps the first free cell whenever it is our turn. */
    const until = (done: (v: ShellView) => boolean, maxMs: number) => {
      for (const end = now + maxMs; now < end && !done(view()); ) {
        host.pace((now += 1000 / 60));
        if (view().room?.stage === 'match' && myTurn(view())) {
          const { cells } = view().game!.board as TttView;
          host.send({ type: 'move', intent: { cell: cells.indexOf('') } });
        }
      }
      expect(done(view())).toBe(true);
    };
    const play = (gameId: number, bestOf: 1 | 3) => {
      host.send({ type: 'rounds', bestOf });
      host.send({ type: 'choose', gameId });
      until((v) => v.game?.phase.kind === 'playing', 5000);
    };
    host.send({ type: 'host' });
    until((v) => v.room !== null, 20_000);
    return { host, cues, views, view, until, play };
  }
  const myTurn = (v: ShellView) => v.game?.phase.kind === 'playing' && (v.game.board as TttView | null)?.isMyTurn === true;
  const seriesOver = (v: ShellView) => v.room!.stage === 'series_over';
  const count = (cues: readonly Cue[], ...which: Cue[]) => cues.filter((c) => which.includes(c)).length;

  it('pong: one per point, and win or lose alone for the last', () => {
    const e = evening();
    expect(e.cues).toEqual(['connected']);
    e.play(PONG_ID, 1);
    e.until(seriesOver, 240_000);
    const { me, series } = e.view().room!;
    const [a, b] = e.view().game!.points;
    expect(e.cues.slice(1, -1)).toEqual(Array(a + b - 1).fill('point'));
    expect(e.cues.at(-1)).toBe(series.winner === me ? 'win' : 'lose');
  });

  it('tic-tac-toe: one per turn and per decided round, also after a lost link', () => {
    const e = evening();
    e.play(TICTACTOE_ID, 3);
    e.host.send({ type: 'debug_link', cut: true });
    e.until((v) => v.room!.link === 'reconnecting', 7000);
    e.host.send({ type: 'debug_link', cut: false });
    e.until((v) => v.room!.link === 'ok', 5000);
    expect(e.cues.filter((c) => c !== 'your_turn')).toEqual(['connected', 'link_trouble', 'link_back']);

    const [fromCue, fromView] = [e.cues.length, e.views.length];
    e.until(seriesOver, 240_000);
    const cues = e.cues.slice(fromCue);
    const { wins: won } = e.view().room!.series;
    expect([count(cues, 'win'), count(cues, 'lose')]).toEqual(won);
    const mine = e.views.slice(fromView - 1).map(myTurn);
    const turns = mine.filter((m, i) => i > 0 && m && !mine[i - 1]).length;
    expect(turns).toBeGreaterThan(3);
    expect(count(cues, 'your_turn')).toBe(turns);
    expect(cues).toHaveLength(won[0] + won[1] + turns);
  });
});

describe('the sound files', () => {
  const EVERY: Record<Cue, true> = {
    connected: true, your_turn: true, point: true, win: true, lose: true, link_trouble: true, link_back: true,
  };
  const cues = Object.keys(EVERY).sort();
  const dir = resolve(import.meta.dirname, '../../assets/sounds');

  it('there is one per cue, and the script makes the same bytes each time', () => {
    expect(readdirSync(dir).sort()).toEqual(cues.map((c) => `${c}.wav`));
    const made = renderSounds();
    expect(Object.keys(made).sort()).toEqual(cues);
    for (const [cue, bytes] of Object.entries(made)) expect(readFileSync(resolve(dir, `${cue}.wav`)).equals(bytes), cue).toBe(true);
  });

  it.each(cues)('%s: 16-bit mono 22050 Hz, short, audible, not too loud, and without a click', (cue) => {
    const b = readFileSync(resolve(dir, `${cue}.wav`));
    const text = (at: number) => b.toString('latin1', at, at + 4);
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect([b.readUInt32LE(4), b.readUInt32LE(16), b.readUInt32LE(40)]).toEqual([b.length - 8, 16, b.length - 44]);
    expect({ format: b.readUInt16LE(20), channels: b.readUInt16LE(22), bits: b.readUInt16LE(34) }).toEqual({ format: 1, channels: 1, bits: 16 });
    expect([b.readUInt32LE(24), b.readUInt32LE(28), b.readUInt16LE(32)]).toEqual([22_050, 44_100, 2]);

    const samples = Array.from({ length: (b.length - 44) / 2 }, (_, i) => b.readInt16LE(44 + 2 * i) / 32_768);
    expect(samples.length / 22_050).toBeLessThanOrEqual(0.4);
    const loudest = (from: number, to?: number) => Math.max(...samples.slice(from, to).map(Math.abs));
    expect(loudest(0)).toBeGreaterThan(0.1);
    expect(loudest(0)).toBeLessThan(0.6);
    expect(loudest(0, 5)).toBeLessThan(0.02);
    expect(loudest(-5)).toBeLessThan(0.02);
  });
});
