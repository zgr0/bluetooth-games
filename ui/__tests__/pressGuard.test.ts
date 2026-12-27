import { describe, expect, it } from 'vitest';

import type { RoomView } from '../../framework/room/room';
import { PressGuard, SETTLE_MS } from '../pressGuard';
import { whatIsShown, type Primer, type Route } from '../shell/createShellStore';
import type { ShellView } from '../shell/shellTypes';

const IDLE: ShellView = {
  mode: 'idle', ticket: null, visible: 'no', hosts: [], problem: null, room: null, game: null, simulated: false,
};
const TICKET = { code: 'ABCD', nameHash: 7 };
const room = (stage: RoomView['stage']): ShellView => ({ ...IDLE, mode: 'room', room: { stage, link: 'ok' } as RoomView });
const failed: ShellView = { ...IDLE, problem: 'not_found' };
const primer = (p: Primer['primer'], step: Primer['step'] = 'explain', goal: Primer['goal'] = 'host'): Route => ({ primer: p, goal, step });

type State = [Route, ShellView?, (typeof TICKET | null)?];
const shown = ([route, view = IDLE, attempt = null]: State) => whatIsShown(route, view, attempt);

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
