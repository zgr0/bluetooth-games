import { describe, expect, it } from 'vitest';

import type { RoomView } from '../../framework/room/room';
import { newSeries } from '../../framework/room/series';
import { PressGuard, SETTLE_MS } from '../pressGuard';
import { whatIsShown, type Primer, type Route, type Shown } from '../shell/createShellStore';
import type { ShellView } from '../shell/shellTypes';

const IDLE: ShellView = {
  mode: 'idle', ticket: null, visible: 'no', hosts: [], problem: null, room: null, game: null, simulated: false,
};
const TICKET = { code: 'ABCD', nameHash: 7 };
const room = (stage: RoomView['stage']): ShellView => ({ ...IDLE, mode: 'room', room: { stage, link: 'ok' } as RoomView });
const ROOM: RoomView = {
  stage: 'match', link: 'ok', reachable: true, me: 0, peer: { nickname: 'Işıl', powerSave: false }, pick: { mine: null, theirs: null, bestOf: 3 },
  series: newSeries(3), rematch: { local: false, peer: false }, notice: null, end: null,
};
const failed: ShellView = { ...IDLE, problem: 'not_found' };
const primer = (p: Primer['primer'], step: Primer['step'] = 'explain', goal: Primer['goal'] = 'host'): Route => ({ primer: p, goal, step });

type State = [Route, ShellView?, (typeof TICKET | null)?, Partial<Shown>?];
const shown = ([route, view = IDLE, attempt = null, more]: State) =>
  whatIsShown({ route, view, attempt, result: null, powerSave: false, ...more });

const WON = { result: { kind: 'win', player: 0 } } as const;
const inRoom = (r: Partial<RoomView>, v: Partial<ShellView> = {}): ShellView => ({ ...room('match'), ...v, room: { ...ROOM, ...r } });
const hiding = (stage: 'commit' | 'play' | 'reveal', ready = true): State => [
  'home',
  inRoom({}, {
    game: { gameId: 3, phase: { kind: 'playing', round: 1 }, board: null, points: [0, 0], clock: null, secret: { stage, ready, friendReady: false, theirs: null } },
  }),
];

describe('a second tap at the same place', () => {
  it.each<[string, State, State]>([
    ['Cancel on host, then Join on home', ['host'], ['home']],
    ['Back on the list, then Join on home', ['join'], ['home']],
    ['Leave, then Join on home', ['home', room('lobby')], ['home']],
    ['Join, then Back on the list', ['home'], ['join']],
    ['Host, then Continue on the primer', ['home'], [primer('bluetooth')]],
    ['Continue, then Continue on the next primer', [primer('bluetooth')], [primer('visible')]],
    ['Continue, then Open settings', [primer('bluetooth')], [primer('bluetooth', 'open_settings')]],
    ['a game, then Cancel in the search', ['join'], ['join', IDLE, TICKET]],
    ['Scan, then Back in the camera', ['join'], ['qr']],
    ['Cancel, then the problem card', ['join', IDLE, TICKET], ['join', failed, TICKET]],
    ['Try again, then Cancel in the search', ['join', failed, TICKET], ['join', IDLE, TICKET]],
    ['OK on home, then what the card had covered', ['home', failed], ['home']],
    ['the lobby, then the match', ['home', room('lobby')], ['home', room('match')]],
    ['a last move, then Next round', ['home', inRoom({})], ['home', inRoom({}), null, WON]],
    ['Next round, then a move in it', ['home', inRoom({}), null, WON], ['home', inRoom({})]],
    ['Ready, then a shot in its place', hiding('commit', false), hiding('commit')],
    ['a tap while waiting, then a shot in its place', hiding('commit'), hiding('play')],
    ['Next round, then Rematch', ['home', inRoom({}), null, WON], ['home', inRoom({ stage: 'series_over' }), null, WON]],
    [
      'Back to lobby, then Leave in its place',
      ['home', inRoom({ stage: 'series_over' }), null, WON],
      ['home', inRoom({ stage: 'series_over', reachable: false }), null, WON],
    ],
    [
      'Leave, then Back to lobby in its place',
      ['home', inRoom({ stage: 'series_over', link: 'hold_on', reachable: false })],
      ['home', inRoom({ stage: 'series_over' })],
    ],
    ['a move, then Leave on the overlay', ['home', inRoom({})], ['home', inRoom({ link: 'reconnecting' })]],
    ['Leave, then Try again', ['home', inRoom({ link: 'reconnecting' })], ['home', inRoom({ link: 'gave_up' })]],
    ['Try again, then what was under it', ['home', inRoom({ link: 'gave_up' })], ['home', inRoom({})]],
    [
      'Try again, then Make visible',
      ['home', inRoom({ link: 'gave_up' }, { ticket: TICKET, visible: 'yes' })],
      ['home', inRoom({ link: 'gave_up' }, { ticket: TICKET, visible: 'no' })],
    ],
    [
      'a game, pushed down by a notice',
      ['home', inRoom({ stage: 'lobby' })],
      ['home', inRoom({ stage: 'lobby', notice: { kind: 'game_mismatch' } })],
    ],
    ['Start, pushed down by our warning', ['home', inRoom({ stage: 'lobby' })], ['home', inRoom({ stage: 'lobby' }), null, { powerSave: true }]],
    [
      "Start, pushed down by the friend's warning",
      ['home', inRoom({ stage: 'lobby' })],
      ['home', inRoom({ stage: 'lobby', peer: { nickname: 'Işıl', powerSave: true } })],
    ],
  ])('%s: is ignored', (_, before, after) => {
    const g = new PressGuard();
    g.show(shown(before), 0);
    expect(g.allows(1000)).toBe(true);
    g.show(shown(after), 1010);
    expect(g.allows(1000)).toBe(false); // the finger came down on the old screen, however late it lifts
    expect(g.allows(1010 + SETTLE_MS - 1)).toBe(false);
    expect(g.allows(1010 + SETTLE_MS)).toBe(true);
  });
});

it('news on the same screen does not hold the buttons up', () => {
  const g = new PressGuard();
  g.show(shown(['join', { ...IDLE, mode: 'scanning' }]), 0);
  g.show(shown(['join', { ...IDLE, mode: 'scanning', hosts: [{ ticket: TICKET, nickname: 'Işıl' }] }]), 1000);
  expect(g.allows(1001)).toBe(true);
  g.show(shown(['host', { ...IDLE, mode: 'hosting', ticket: TICKET, visible: 'asking' }]), 2000);
  g.show(shown(['host', { ...IDLE, mode: 'hosting', ticket: TICKET, visible: 'no' }]), 3000);
  expect(g.allows(3001)).toBe(true);
});

it('play and small news in a room do not hold the taps up', () => {
  const game = (isMyTurn: boolean, points: [number, number]): Partial<ShellView> => ({
    game: { gameId: 1, phase: { kind: 'playing', round: 1 }, board: { isMyTurn }, points, clock: null, secret: null },
  });
  const same = (...states: State[]) => expect(new Set(states.map(shown)).size).toBe(1);
  same(
    ['home', inRoom({}, game(false, [0, 0]))],
    ['home', inRoom({}, game(true, [0, 1]))],
    ['home', inRoom({ link: 'hold_on' }, game(true, [0, 1]))], // brings no button
    ['home', inRoom({ peer: { nickname: 'Işıl', powerSave: true } }, game(true, [0, 1])), null, { powerSave: true }],
  );
  // A button that can be used, or not any more, is still the same button.
  const gone = { reachable: false };
  same(['home', inRoom({}, game(true, [0, 1]))], ['home', inRoom(gone, game(true, [0, 1]))]);
  same(['home', inRoom({}), null, WON], ['home', inRoom(gone), null, WON], ['home', inRoom({ ...gone, link: 'hold_on' }), null, WON]);
  same(['home', inRoom({ stage: 'lobby' })], ['home', inRoom({ stage: 'lobby', ...gone })]);
  const over = (r: Partial<RoomView>): State => ['home', inRoom({ stage: 'series_over', ...r }), null, WON];
  same(over({}), over({ rematch: { local: false, peer: true } }), over({ rematch: { local: true, peer: true } }));
  same(['home', inRoom({ stage: 'lobby' })], ['home', inRoom({ stage: 'lobby', pick: { mine: 2, theirs: 1, bestOf: 5 } })]);
});

it('works again by itself, and for a screen that comes back', () => {
  const g = new PressGuard();
  g.show('a', 0);
  g.show('b', 1000);
  g.show('a', 1100);
  expect(g.allows(1000 + SETTLE_MS)).toBe(false);
  expect(g.allows(1100 + SETTLE_MS)).toBe(true);
});

it('is longer than the gap that Android still takes for a double tap', () => {
  expect(SETTLE_MS).toBeGreaterThan(300);
});
