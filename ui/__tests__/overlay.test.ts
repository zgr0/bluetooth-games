import { describe, expect, it } from 'vitest';

import type { EndReason, Phase } from '../../framework/match/lobbyFsm';
import type { LinkStage } from '../../framework/room/linkStage';
import type { RoomView } from '../../framework/room/room';
import { newSeries } from '../../framework/room/series';
import { CHESS_10_ID, CHESS_ID } from '../../games/chess/chess';
import { DARTS_ID } from '../../games/darts/darts';
import { FINDFACE_ID } from '../../games/findface/findface';
import { MEMORY_4X4_ID, MEMORY_6X6_ID } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { SEABATTLE_ID } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID } from '../../games/tictactoe/tictactoe';
import { boardOf } from '../games/boardOf';
import { strings, type Lang } from '../i18n/strings';
import { friendGone, offersVisible, overlayFor, panelFor, resultAfter, roundRuns, secondsLeft } from '../shell/roomShown';
import type { ShellView } from '../shell/shellTypes';

const ROOM: RoomView = {
  stage: 'match', link: 'ok', reachable: true, me: 0, peer: { nickname: 'Işıl', powerSave: false }, pick: { mine: null, theirs: null, bestOf: 3 },
  series: newSeries(3), rematch: { local: false, peer: false }, notice: null, end: null,
};
const at = (link: LinkStage, r: Partial<RoomView> = {}): RoomView => ({ ...ROOM, link, ...r });

const PLAYING: Phase = { kind: 'playing', round: 1 };
const WON = { kind: 'win', player: 0 } as const;
const OVER: Phase = { kind: 'round_over', round: 1, result: WON, localRematch: false, peerRematch: false };
const DEAD: Phase = { kind: 'ended', reason: { kind: 'session', failure: { kind: 'peer_timeout' } } };
const view = (r: Partial<RoomView> = {}, phase: Phase | null = PLAYING): ShellView => ({
  mode: 'room', ticket: null, visible: 'no', hosts: [], problem: null, room: { ...ROOM, ...r },
  game: phase && { gameId: 1, phase, board: null, points: [0, 0], clock: null, secret: null }, simulated: false,
});

describe.each<Lang>(['en', 'tr'])('overlayFor, %s', (lang) => {
  const s = strings(lang);

  it('is not there while the friend is', () => {
    expect(overlayFor(at('ok'), s)).toBeNull();
    expect(overlayFor(at('ok', { stage: 'lobby' }), s)).toBeNull();
  });

  it('says what is happening and offers what helps', () => {
    expect(overlayFor(at('hold_on'), s)).toEqual({ title: s.holdOn, body: s.holdOnBody, buttons: [] });
    expect(overlayFor(at('reconnecting'), s)).toEqual({ title: s.reconnecting, body: s.reconnectingBody, buttons: ['leave'] });
    expect(overlayFor(at('gave_up'), s)).toEqual({ title: s.gaveUp, body: s.gaveUpBody, buttons: ['retry', 'leave'] });
  });

  it('speaks of a round only if one was broken off, and of the score only if there is one', () => {
    const body = (r: Partial<RoomView>, roundOver?: boolean) => overlayFor(at('reconnecting', r), s, roundOver)!.body;
    expect(body({ stage: 'lobby' })).toBe(s.reconnectingLobbyBody);
    expect(body({}, true)).toBe(s.reconnectingBetweenBody);
    expect(body({ stage: 'series_over' })).toBe(s.reconnectingBetweenBody);
  });
});

it('offers to be found again only to a host who is out of sight, while the friend is missing', () => {
  const ticket = { code: 'ABCD', nameHash: 7 };
  const host = (link: LinkStage, visible: ShellView['visible']): ShellView => ({ ...view({ link }), ticket, visible });
  expect(offersVisible(host('reconnecting', 'no'))).toBe(true);
  expect(offersVisible(host('gave_up', 'no'))).toBe(true);
  for (const v of [host('ok', 'no'), host('hold_on', 'no'), host('gave_up', 'yes'), host('gave_up', 'asking')]) {
    expect(offersVisible(v)).toBe(false);
  }
  expect(offersVisible(view({ me: 1, link: 'gave_up' }))).toBe(false); // a guest calls, nobody has to find it
});

it('the friend is gone once the room can tell it nothing or has not heard it for 2 s, whatever became of the match', () => {
  const over = (reason: EndReason): Phase => ({ kind: 'ended', reason });
  const phases = [PLAYING, OVER, DEAD, null, over({ kind: 'send_failed' }), over({ kind: 'left' }), over({ kind: 'peer_left' })];
  for (const stage of ['lobby', 'match', 'series_over'] as const) {
    for (const phase of phases) {
      expect(friendGone(view({ stage }, phase))).toBe(false);
      expect(friendGone(view({ stage, reachable: false }, phase))).toBe(true);
      // Quiet, but the socket still stands.
      for (const link of ['hold_on', 'reconnecting', 'gave_up'] as const) expect(friendGone(view({ stage, link }, phase))).toBe(true);
    }
  }
  expect(friendGone({ ...view(), room: null })).toBe(false);
});

describe('the result of the round on screen', () => {
  const run = (...views: ShellView[]) => views.slice(1).reduce<ReturnType<typeof resultAfter>>((r, v, i) => resultAfter(r, views[i]!, v), null);

  it('is there from the end of the round until the next one begins', () => {
    expect(run(view(), view())).toBeNull();
    expect(run(view(), view({}, OVER))).toEqual(WON);
    expect(run(view(), view({}, OVER), view())).toBeNull();
    expect(run(view(), view({}, OVER), view({ stage: 'lobby' }, null))).toBeNull();
  });

  it('is one object for the whole round, so that what goes by it does not start again', () => {
    const first = run(view(), view({}, OVER));
    expect(resultAfter(first, view({}, OVER), view({ rematch: { local: true, peer: false } }, structuredClone(OVER)))).toBe(first);
  });

  it('outlives the session, but a broken-off round has none', () => {
    expect(run(view(), view({}, OVER), view({}, DEAD), view({ link: 'gave_up' }, DEAD))).toEqual(WON);
    expect(run(view(), view({}, DEAD), view({ link: 'gave_up' }, DEAD))).toBeNull();
  });

  it('is known from the score when the session dies in the tick that ends the round', () => {
    const lost = { kind: 'win', player: 1 };
    const after = view({ series: newSeries(3, [0, 1]) }, DEAD);
    expect(run(view(), after)).toEqual(lost);
    expect(run(view(), after, view({ link: 'reconnecting', series: newSeries(3, [0, 1]) }, DEAD))).toEqual(lost);
  });
});

it('a round runs until its result is there, and is over for good once the friend counts as missing', () => {
  expect(roundRuns(view(), null)).toBe(true);
  expect(roundRuns(view({ link: 'hold_on' }, DEAD), null)).toBe(true);
  expect(roundRuns(view({}, OVER), WON)).toBe(false);
  expect(roundRuns(view({ link: 'hold_on' }, DEAD), WON)).toBe(false);
  for (const link of ['reconnecting', 'gave_up'] as const) expect(roundRuns(view({ link }, DEAD), null)).toBe(false);
  expect(roundRuns(view({ stage: 'lobby' }, null), null)).toBe(false);
  expect(roundRuns(view({ stage: 'series_over' }, null), null)).toBe(false);
});

it('the panel comes with the result, and makes way for the overlay and its buttons', () => {
  expect(panelFor(view(), null)).toBeNull();
  expect(panelFor(view({}, OVER), WON)).toBe('next');
  expect(panelFor(view({ stage: 'series_over' }, OVER), WON)).toBe('decided');
  expect(panelFor(view({ stage: 'series_over' }, null), null)).toBe('decided'); // told by the host after a reconnect
  expect(panelFor(view({ link: 'hold_on' }, OVER), WON)).toBe('next');
  for (const link of ['reconnecting', 'gave_up'] as const) {
    expect(panelFor(view({ link }, DEAD), WON)).toBeNull();
    expect(panelFor(view({ link, stage: 'series_over' }, DEAD), WON)).toBeNull();
  }
  expect(panelFor(view({ stage: 'lobby' }, null), null)).toBeNull();
});

it('counts down to 1 and stays there: the room says when the round begins', () => {
  expect([0, 999, 1000, 1999, 2000, 2999, 3000, 60_000].map(secondsLeft)).toEqual([3, 3, 2, 2, 1, 1, 1, 1]);
  expect(secondsLeft(-5)).toBe(3);
});

it('knows the board of every game, and shows none for one it does not know', () => {
  const game = { phase: PLAYING, points: [0, 0] as const, clock: null, secret: null };
  const board = { cells: [] };
  expect(boardOf({ ...game, gameId: TICTACTOE_ID, board })).toEqual({ kind: 'ttt', view: board });
  expect(boardOf({ ...game, gameId: TICTACTOE_ID, board: null })).toEqual({ kind: 'ttt', view: null }); // before the first round
  expect(boardOf({ ...game, gameId: PONG_ID, board: null })).toEqual({ kind: 'pong' });
  expect(boardOf({ ...game, gameId: SEABATTLE_ID, board })).toEqual({ kind: 'sea', view: board });
  for (const gameId of [MEMORY_4X4_ID, MEMORY_6X6_ID]) expect(boardOf({ ...game, gameId, board })).toEqual({ kind: 'memory', view: board });
  expect(boardOf({ ...game, gameId: DARTS_ID, board })).toEqual({ kind: 'darts', view: board });
  expect(boardOf({ ...game, gameId: FINDFACE_ID, board })).toEqual({ kind: 'face', view: board });
  for (const gameId of [CHESS_ID, CHESS_10_ID]) expect(boardOf({ ...game, gameId, board })).toEqual({ kind: 'chess', view: board });
  expect(boardOf({ ...game, gameId: 99, board })).toBeNull();
  expect(boardOf(null)).toBeNull();
});
