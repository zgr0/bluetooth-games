import { describe, expect, it } from 'vitest';

import type { EndReason } from '../../framework/match/lobbyFsm';
import type { RoomView } from '../../framework/room/room';
import { newSeries } from '../../framework/room/series';
import { TICTACTOE_ID, type TttView } from '../../games/tictactoe/tictactoe';
import { formatQr, type JoinTicket } from '../../protocol/joinTicket';
import { createFakeWorld } from '../../transport/fake/FakeNearby';
import { Xorshift32 } from '../../transport/fake/prng';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import { createPacer } from '../demo/localPhones';
import type { Cue } from '../feedback/cues';
import type { Answer } from '../permissions/plan';
import { NO_FINGER } from '../pong/field';
import { loadSettings, type KeyValue, type Settings } from '../settings/settings';
import { BACK_AGAIN_MS, canRetry, createShellStore, screenFor, type Route, type Screen } from '../shell/createShellStore';
import { friendGone, friendHere } from '../shell/roomShown';
import { ShellHost } from '../shell/shellHost';
import type { ShellCommand, ShellView, ShellWorld } from '../shell/shellTypes';
import { createSimulatedWorld, FRIEND_NICKNAME } from '../shell/simulatedFriend';

const IDLE: ShellView = {
  mode: 'idle', ticket: null, visible: 'no', hosts: [], problem: null, room: null, game: null, simulated: false,
};
const LOBBY: RoomView = {
  stage: 'lobby', link: 'ok', reachable: true, me: 0, peer: { nickname: 'Işıl', powerSave: false }, pick: { mine: null, theirs: null, bestOf: 3 },
  series: newSeries(3), rematch: { local: false, peer: false }, notice: null, end: null,
};
const inRoom = (r: Partial<RoomView> = {}): ShellView => ({ ...IDLE, mode: 'room', room: { ...LOBBY, ...r } });
const TICKET: JoinTicket = { code: 'ABCD', nameHash: 7 };

const primer = (step: 'explain' | 'denied' | 'open_settings'): Route => ({ primer: 'bluetooth', goal: 'host', step });
const ROUTES: [Route, Screen][] = [
  ['home', 'home'],
  ['host', 'host'],
  ['join', 'join'],
  ['qr', 'qr'],
  ['demo', 'demo'],
  [primer('explain'), 'primer'],
  [primer('denied'), 'primer'],
  [primer('open_settings'), 'primer'],
];

describe('screenFor', () => {
  it.each(ROUTES)('without a room the route %j decides, in every mode', (route, screen) => {
    for (const mode of ['idle', 'hosting', 'scanning', 'joining'] as const) {
      expect(screenFor(route, { ...IDLE, mode })).toBe(screen);
      expect(screenFor(route, { ...IDLE, mode, problem: 'permission_denied' })).toBe(screen);
    }
  });

  it.each([
    ['lobby', 'lobby'],
    ['match', 'match'],
    ['series_over', 'match'],
  ] as const)('a room in stage %s wins over every route', (stage, screen) => {
    for (const [route] of ROUTES) {
      expect(screenFor(route, inRoom({ stage }))).toBe(screen);
      expect(screenFor(route, inRoom({ stage, link: 'gave_up' }))).toBe(screen);
    }
  });

  it.each(['connecting', 'ended'] as const)('a room in stage %s is not one to show', (stage) => {
    expect(screenFor('join', inRoom({ stage }))).toBe('join');
  });
});

/** A phone whose answers the test gives. */
function phone(o: { apiLevel?: number; simulated?: boolean; saved?: Record<string, string> } = {}) {
  const saved = new Map(Object.entries(o.saved ?? {}));
  const kv: KeyValue = { get: (k) => saved.get(k), set: (k, v) => void saved.set(k, v) };
  const p = {
    granted: new Set<string>(),
    answer: 'granted' as Answer,
    asked: [] as (readonly string[])[],
    settingsOpened: 0,
    sent: [] as ShellCommand[],
    cues: [] as Cue[],
    prepared: [] as boolean[],
    saved,
    show: (_: ShellView) => {},
    /** Set this to answer the permission dialogs by hand. */
    request: null as ((list: readonly string[]) => Promise<readonly Answer[]>) | null,
    /** Answer a command as ShellHost does, and as late as from another thread. */
    obeys: false,
    /** What the clock says, in ms. */
    clock: 0,
  };
  const MODES: Partial<Record<ShellCommand['type'], ShellView['mode']>> = { stop: 'idle', host: 'hosting', scan: 'scanning', join: 'joining' };
  const obey = (c: ShellCommand) => {
    const mode = MODES[c.type];
    if (p.obeys && mode !== undefined) queueMicrotask(() => p.show({ ...IDLE, mode }));
  };
  const { useShell } = createShellStore({
    start: (events) => {
      p.show = events.onView;
      events.onView({ ...IDLE, simulated: o.simulated ?? false }); // on the JS thread it comes before start() returns
      return {
        send: (c: ShellCommand) => {
          p.sent.push(c);
          obey(c);
        },
      };
    },
    now: () => p.clock,
    storage: kv,
    simulated: o.simulated ?? false,
    apiLevel: o.apiLevel ?? 34,
    checkPermissions: async (list) => list.every((x) => p.granted.has(x)),
    requestPermissions: async (list) => {
      p.asked.push(list);
      if (p.request !== null) return p.request(list);
      if (p.answer === 'granted') for (const x of list) p.granted.add(x);
      return list.map(() => p.answer);
    },
    openSettings: () => void p.settingsOpened++,
    playCue: (c) => void p.cues.push(c),
    prepareSound: (s: Settings) => void p.prepared.push(s.sound),
  });
  const at = () => screenFor(useShell.getState().route, useShell.getState().view);
  const commands = () => p.sent.filter((c) => c.type !== 'profile').map((c) => c.type);
  return Object.assign(p, { useShell, do: () => useShell.getState(), at, commands });
}
/** Every permission call answers at once, so all that follows has happened after this. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('at start and on change', () => {
  it('sends the saved profile first, and again only when something in it changes', () => {
    const p = phone({ saved: { settings: JSON.stringify({ nickname: 'Ayşe' }) } });
    expect(p.sent).toEqual([{ type: 'profile', nickname: 'Ayşe', powerSave: false }]);
    p.do().setPowerSave(false);
    p.do().change({ sound: false });
    expect(p.sent).toHaveLength(1);
    p.do().setPowerSave(true);
    p.do().change({ nickname: 'Işıl' });
    expect(p.sent.slice(1)).toEqual([
      { type: 'profile', nickname: 'Ayşe', powerSave: true },
      { type: 'profile', nickname: 'Işıl', powerSave: true },
    ]);
  });

  it('saves every change, and gets the sound ready with each', () => {
    const p = phone();
    p.do().change({ sound: false });
    p.do().change({ lang: 'tr' });
    expect(loadSettings({ get: (k) => p.saved.get(k), set: () => {} })).toMatchObject({ sound: false, lang: 'tr' });
    expect(p.prepared).toEqual([true, false, false]);
  });

  it('gives every view to the cues, in order', () => {
    const p = phone();
    p.show(inRoom());
    p.show(inRoom({ link: 'reconnecting' }));
    p.show(inRoom());
    expect(p.cues).toEqual(['connected', 'link_trouble', 'link_back']);
  });
});

describe('hosting', () => {
  it('explains Bluetooth, then being visible, then hosts', async () => {
    const p = phone();
    p.do().host();
    await settle();
    expect(p.do().route).toEqual({ primer: 'bluetooth', goal: 'host', step: 'explain' });
    expect(p.asked).toEqual([]);
    p.do().primerButton();
    await settle();
    expect(p.asked).toEqual([['android.permission.BLUETOOTH_ADVERTISE', 'android.permission.BLUETOOTH_CONNECT']]);
    expect(p.do().route).toEqual({ primer: 'visible', goal: 'host', step: 'explain' });
    expect(p.commands()).toEqual([]);
    p.do().primerButton();
    expect(p.at()).toBe('host');
    expect(p.commands()).toEqual(['host']);
  });

  it('explains being visible until the player has once accepted, also after a restart', async () => {
    const p = phone({ apiLevel: 30 });
    const host = async (q: typeof p) => {
      q.do().host();
      await settle();
      return q.at();
    };
    expect(await host(p)).toBe('primer');
    p.do().primerButton();
    p.show({ ...IDLE, mode: 'hosting', visible: 'asking' });
    p.show({ ...IDLE, mode: 'hosting', visible: 'no' }); // refused
    p.do().back();
    expect(await host(p)).toBe('primer');
    p.do().primerButton();
    p.show({ ...IDLE, mode: 'hosting', visible: 'yes' });
    p.do().back();
    expect(await host(p)).toBe('host');
    expect(await host(phone({ apiLevel: 30, saved: Object.fromEntries(p.saved) }))).toBe('host');
  });

  it('a refusal stays on the primer; one for good leads to the settings, and coming back goes on by itself', async () => {
    const p = phone();
    p.answer = 'denied';
    p.do().host();
    await settle();
    p.do().primerButton();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'bluetooth', step: 'denied' });
    p.answer = 'never_ask_again';
    p.do().primerButton();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'bluetooth', step: 'open_settings' });
    p.do().primerButton();
    expect([p.settingsOpened, p.asked.length]).toEqual([1, 2]);
    p.do().resumed();
    await settle();
    expect(p.do().route).toMatchObject({ step: 'open_settings' }); // came back without having changed it
    for (const x of p.asked[0]!) p.granted.add(x);
    p.do().resumed();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'visible' });
  });

  it('a permission dialog that never answers does not leave the primer dead', async () => {
    const p = phone();
    const answers: ((a: Answer[]) => void)[] = [];
    // As when Android rebuilds the activity under the dialog: that promise never settles.
    p.request = (list) => new Promise((r) => answers.push(() => r(list.map(() => 'denied'))));
    p.do().host();
    await settle();
    p.do().primerButton();
    p.do().primerButton(); // the dialog is up
    expect(p.asked).toHaveLength(1);

    for (const again of [() => void p.do().back(), () => {}]) {
      const before = p.asked.length;
      again();
      p.do().host();
      await settle();
      p.do().primerButton();
      expect(p.asked).toHaveLength(before + 1);
    }

    answers[0]!([]); // late: it must neither move the player nor pass for the open dialog's answer
    await settle();
    expect(p.do().route).toMatchObject({ step: 'explain' });
    for (const x of p.asked[0]!) p.granted.add(x);
    p.do().resumed(); // comes with the dialog's own answer, which decides
    p.do().primerButton();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'bluetooth', step: 'explain' });
    expect(p.asked).toHaveLength(3);
    answers[2]!([]);
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'bluetooth', step: 'denied' });
  });

  it('going elsewhere while a permission is still being looked up counts', async () => {
    const p = phone();
    p.do().host();
    p.do().openDemo();
    p.do().back();
    await settle();
    expect(p.at()).toBe('home');
  });

  it('cancel also leaves a friend who arrives at that very moment', async () => {
    const p = phone({ apiLevel: 30, saved: { visibleOnce: '1' } });
    p.do().host();
    await settle();
    expect(p.do().back()).toBe(true);
    expect(p.commands()).toEqual(['host', 'stop', 'leave']);
    expect(p.at()).toBe('home');
  });
});

describe('the simulated world', () => {
  it('shows the Bluetooth primer once per run and never asks Android; the camera is real', async () => {
    const p = phone({ simulated: true, saved: { visibleOnce: '1' } });
    p.do().join();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'bluetooth', goal: 'join' });
    p.do().primerButton();
    await settle();
    expect(p.at()).toBe('join');
    p.do().back();
    p.do().join();
    await settle();
    expect(p.at()).toBe('join');
    expect(p.asked).toEqual([]);

    p.do().scanQr();
    await settle();
    expect(p.do().route).toMatchObject({ primer: 'camera' });
    p.do().primerButton();
    await settle();
    expect(p.asked).toEqual([['android.permission.CAMERA']]);
    expect(p.at()).toBe('qr');
  });
});

/** On the join screen, with everything granted. */
async function joining(o?: Parameters<typeof phone>[0]) {
  const p = phone(o);
  p.granted = new Set(['BLUETOOTH_SCAN', 'BLUETOOTH_CONNECT', 'BLUETOOTH_ADVERTISE', 'CAMERA'].map((x) => `android.permission.${x}`));
  p.do().join();
  await settle();
  p.show({ ...IDLE, mode: 'scanning' });
  return p;
}

describe('joining', () => {
  it('is not possible where scanning needs location, although nothing would have to be granted', async () => {
    const p = phone({ apiLevel: 30 });
    expect(p.do().canJoin).toBe(false);
    p.do().join();
    await settle();
    expect(p.at()).toBe('home');
    expect(p.commands()).toEqual([]);
    expect(phone({ apiLevel: 31 }).do().canJoin).toBe(true);
  });

  it('back during the search returns to the list, and from there home', async () => {
    const p = await joining();
    p.do().joinGame(TICKET);
    expect(p.do().attempt).toEqual(TICKET);
    p.do().back();
    expect([p.at(), p.do().attempt]).toEqual(['join', null]);
    p.do().back();
    expect(p.at()).toBe('home');
    expect(p.commands()).toEqual(['scan', 'join', 'scan', 'stop', 'leave']);
  });

  it('a scanned code of ours joins, once; another one only says so', async () => {
    const p = await joining();
    p.do().scanQr();
    await settle();
    expect(p.at()).toBe('qr');
    expect(p.do().scanned('https://example.com')).toBe(false);
    expect(p.at()).toBe('qr');
    expect(p.do().scanned(formatQr(TICKET))).toBe(true);
    p.do().scanned(formatQr(TICKET)); // the camera had one more frame
    expect([p.at(), p.do().attempt]).toEqual(['join', TICKET]);
    expect(p.sent.filter((c) => c.type === 'join')).toEqual([{ type: 'join', ticket: TICKET }]);
  });

  it('back from the camera finds the list still running, or starts it again', async () => {
    const p = await joining();
    p.do().scanQr();
    await settle();
    p.do().back();
    expect([p.at(), p.commands()]).toEqual(['join', ['scan']]);
    p.do().scanQr();
    await settle();
    p.show({ ...IDLE, problem: 'scan_failed' });
    p.do().dismiss();
    expect(p.at()).toBe('qr');
    p.show(IDLE);
    p.do().back();
    expect([p.at(), p.commands()]).toEqual(['join', ['scan', 'stop', 'scan']]);
  });

  it('cancelling the search just as the room comes up ends on the list, not on home', async () => {
    const p = await joining();
    p.do().joinGame(TICKET);
    p.do().back();
    p.show(inRoom({ me: 1 })); // was on its way already
    p.show({ ...IDLE, mode: 'scanning' }); // the answer to `back`
    expect([p.at(), p.do().attempt, p.commands().at(-1)]).toEqual(['join', null, 'scan']);
    p.do().back();
    expect(p.at()).toBe('home');
  });

  it('a room puts the route back to home, so that this is where the player is when it ends', async () => {
    const p = await joining();
    p.do().joinGame(TICKET);
    p.show(inRoom({ me: 1 }));
    expect([p.at(), p.do().route, p.do().attempt]).toEqual(['lobby', 'home', null]);
    expect(p.do().back()).toBe(true);
    expect(p.commands().at(-1)).toBe('leave');
    p.show({ ...IDLE, problem: { kind: 'peer_left' } });
    expect(p.at()).toBe('home');
    expect(p.do().back()).toBe(false); // Android's own: the app closes
  });
});

describe('leaving a room', () => {
  const PLAYING = { gameId: 1, phase: { kind: 'playing', round: 1 }, board: null, points: [0, 0], clock: null, secret: null } as const;
  const OVER = {
    ...PLAYING,
    phase: { kind: 'round_over', round: 1, result: { kind: 'draw' }, localRematch: false, peerRematch: false },
  } as const;
  const match = (r: Partial<RoomView> = {}, game: ShellView['game'] = PLAYING): ShellView => ({ ...inRoom({ stage: 'match', ...r }), game });

  it.each([
    ['the lobby', inRoom(), 'leave'],
    ['the lobby, the friend missing', inRoom({ link: 'reconnecting' }), 'leave'],
    ['a round', match(), 'to_lobby'],
    ['between rounds', match({}, OVER), 'to_lobby'],
    ['the end of the match', match({ stage: 'series_over' }, OVER), 'to_lobby'],
    ['a round, the friend quiet', match({ link: 'hold_on' }), 'leave'],
    ['a round, the friend missing', match({ link: 'reconnecting' }), 'leave'],
    ['a round, given up', match({ link: 'gave_up' }), 'leave'],
  ] as const)('the button in %s', (_, view, command) => {
    const p = phone();
    p.show(view);
    expect(p.do().back()).toBe(true);
    expect(p.commands()).toEqual([command]);
    expect(p.do().leaveAskedAt).toBeNull();
  });

  // The match dies at once, but it stays on screen until the next one: it does not say who is there.
  const ended = (reason: EndReason): ShellView['game'] => ({ ...PLAYING, phase: { kind: 'ended', reason } });
  const DROPPED: EndReason = { kind: 'session', failure: { kind: 'peer_timeout' } };
  it.each<[string, EndReason, boolean, string]>([
    ['the socket has dropped', DROPPED, false, 'leave'],
    ['nothing can be sent any more', { kind: 'send_failed' }, false, 'leave'],
    ['the friend is back, and the next match on its way', DROPPED, true, 'to_lobby'],
    ['we have just left the match', { kind: 'left' }, true, 'to_lobby'],
    ['the friend has just left the match', { kind: 'peer_left' }, true, 'to_lobby'],
    ['the phones disagree', { kind: 'desync', tick: 9 }, true, 'to_lobby'],
    ['the games differ', { kind: 'game_mismatch' }, true, 'to_lobby'],
  ])('the button when %s', (_, reason, reachable, command) => {
    for (const stage of ['match', 'series_over'] as const) {
      const p = phone();
      p.show(match({ stage, reachable }, ended(reason)));
      p.do().back();
      expect(p.commands()).toEqual([command]);
    }
  });

  it('the button at the end of a match that came back without a board, the socket gone again', () => {
    const p = phone();
    p.show(match({ stage: 'series_over', reachable: false }, null));
    p.do().back();
    expect(p.commands()).toEqual(['leave']);
  });

  describe.each([
    ["Android's back", (p: ReturnType<typeof phone>) => p.do().back(900), ['to_lobby']],
    ['the button', (p: ReturnType<typeof phone>) => p.do().back(), ['to_lobby']],
    ['the friend', () => {}, []],
  ] as const)('once %s has led from a match to the lobby', (_, cause, sent) => {
    const toLobby = () => {
      const p = phone();
      p.show(match({}, OVER));
      cause(p);
      p.clock = 1000;
      p.show(inRoom({ notice: { kind: 'peer_left_match' } }));
      return p;
    };

    it("Android's back does nothing for 2 s, and neither presses nor news make it longer", () => {
      const p = toLobby();
      expect(p.do().back(1200)).toBe(true);
      p.clock = 2000;
      p.show(inRoom({ peer: { nickname: 'Işıl', powerSave: true } }));
      expect(p.do().back(1000 + BACK_AGAIN_MS - 1)).toBe(true);
      expect(p.commands()).toEqual(sent);
      p.do().back(1000 + BACK_AGAIN_MS);
      expect(p.commands()).toEqual([...sent, 'leave']);
    });

    it('the button leaves at once', () => {
      const p = toLobby();
      p.do().back();
      expect(p.commands()).toEqual([...sent, 'leave']);
    });
  });

  it("Android's back leaves a lobby at once that no match has led to", () => {
    const p = phone();
    p.clock = 1000;
    p.show(inRoom());
    p.do().back(1100);
    expect(p.commands()).toEqual(['leave']);
  });

  it("in a round Android's back first asks, and acts on a second press within 2 s", () => {
    const p = phone();
    p.show(match());
    expect(p.do().back(1000)).toBe(true);
    expect([p.do().leaveAskedAt, p.commands()]).toEqual([1000, []]);
    p.do().back(1000 + BACK_AGAIN_MS); // too late, so it asks again
    expect([p.do().leaveAskedAt, p.commands()]).toEqual([1000 + BACK_AGAIN_MS, []]);
    p.do().back(1000 + 2 * BACK_AGAIN_MS - 1);
    expect([p.do().leaveAskedAt, p.commands()]).toEqual([null, ['to_lobby']]);
    p.do().back(1000 + 2 * BACK_AGAIN_MS); // the room has not answered yet
    expect(p.commands()).toEqual(['to_lobby']);
  });

  it('the question goes with the round, or it would come up again in the next match', () => {
    const p = phone();
    p.show(match());
    p.do().back(1000);
    p.show(match({}, { ...PLAYING, points: [0, 1] }));
    expect(p.do().leaveAskedAt).toBe(1000);
    p.show(match({}, OVER));
    expect(p.do().leaveAskedAt).toBeNull();
  });

  it('a swipe of the thumb during a short gap must not end it all', () => {
    const p = phone();
    p.show(match({ link: 'hold_on' }));
    p.do().back(1000);
    expect(p.commands()).toEqual([]);
    p.do().back(1500);
    expect(p.commands()).toEqual(['leave']);
  });

  it('the button needs no second press, also right after a swipe', () => {
    const p = phone();
    p.show(match());
    p.do().back(1000);
    p.do().back();
    expect(p.commands()).toEqual(['to_lobby']);
  });

  it.each([
    ['between rounds', match({}, OVER), 'to_lobby'],
    ['at the end of the match', match({ stage: 'series_over' }, OVER), 'to_lobby'],
    ['under the overlay, which has the same button', match({ link: 'reconnecting' }), 'leave'],
  ] as const)("%s Android's back acts at once", (_, view, command) => {
    const p = phone();
    p.show(match());
    p.show(view);
    p.do().back(1000);
    expect(p.commands()).toEqual([command]);
  });
});

it('a link cut by hand is given back by a second press, or by leaving the room', () => {
  const p = phone({ simulated: true });
  const cuts = () => p.sent.filter((c) => c.type === 'debug_link').map((c) => c.cut);
  p.show(inRoom());
  p.do().cutLink();
  expect(p.do().linkCut).toBe(true);
  p.do().cutLink();
  expect([p.do().linkCut, cuts()]).toEqual([false, [true, false]]);
  p.do().cutLink();
  p.show(inRoom({ link: 'reconnecting' }));
  expect(cuts()).toEqual([true, false, true]);
  p.show(IDLE); // or no friend would ever be found again, with no button to change that
  expect([p.do().linkCut, cuts()]).toEqual([false, [true, false, true, false]]);
  p.show(IDLE);
  expect(cuts()).toHaveLength(4);
});

describe('problems', () => {
  it('try again repeats what failed', async () => {
    const p = await joining();
    p.do().joinGame(TICKET);
    p.show({ ...IDLE, problem: 'not_found' });
    p.do().retry();
    await settle();
    expect(p.sent.at(-1)).toEqual({ type: 'join', ticket: TICKET });
    p.show({ ...IDLE, problem: 'not_found' });
    p.do().dismiss();
    expect([p.at(), p.commands().at(-1)]).toEqual(['join', 'scan']);
    p.show({ ...IDLE, problem: 'bluetooth_off' });
    p.do().retry();
    await settle();
    expect(p.commands().slice(-2)).toEqual(['scan', 'scan']);
    p.do().dismiss();
    expect(p.at()).toBe('home');
  });

  it('hosting again goes through the permissions, which may be what is missing', async () => {
    const p = await joining({ saved: { visibleOnce: '1' } });
    p.do().back();
    p.do().host();
    await settle();
    p.show({ ...IDLE, problem: 'permission_denied' });
    p.granted.clear();
    p.obeys = true;
    for (let i = 0; i < 2; i++) {
      p.sent.length = 0;
      p.do().retry();
      await settle();
      expect(p.do().route).toMatchObject({ primer: 'bluetooth', goal: 'host' });
      expect(p.do().view.problem).toBeNull();
      expect(p.commands()).toEqual(['stop']);
      p.show({ ...IDLE, problem: 'permission_denied' }); // an old one that was still on its way
    }
  });

  it('hosting for the first time with Bluetooth off: again and again, and then it hosts', async () => {
    const p = phone({ apiLevel: 30 });
    p.obeys = true;
    p.do().host();
    await settle();
    p.do().primerButton();
    await settle();
    for (let i = 0; i < 2; i++) {
      p.show({ ...IDLE, problem: 'bluetooth_off' });
      p.sent.length = 0;
      p.do().retry();
      p.do().retry(); // before the first has had any effect
      await settle();
      expect(p.do().route).toEqual({ primer: 'visible', goal: 'host', step: 'explain' });
      expect(p.do().view.problem).toBeNull();
      expect(new Set(p.commands())).toEqual(new Set(['stop']));
      p.do().primerButton();
      await settle();
      expect([p.at(), p.do().view.mode, p.commands().at(-1)]).toEqual(['host', 'hosting', 'host']);
    }
  });

  /** Each place a problem can show up, what to do there, and what trying again must lead to. */
  const HOST = { goal: 'host', step: 'explain' } as const;
  const PLACES: {
    name: string;
    go: (p: ReturnType<typeof phone>) => unknown;
    lacks?: string;
    route: Route;
    sends: string[];
    attempt?: JoinTicket;
    /** With `permission_denied`, where that is not the same. */
    denied?: { route: Route; sends: string[] };
  }[] = [
    { name: 'host', go: (p) => p.do().host(), route: 'host', sends: ['stop', 'host'] },
    { name: 'the list', go: (p) => p.do().join(), route: 'join', sends: ['scan'], denied: { route: 'join', sends: ['stop', 'scan'] } },
    {
      name: 'the search', go: (p) => p.do().joinGame(TICKET), route: 'join', sends: ['join'], attempt: TICKET,
      denied: { route: 'join', sends: ['stop', 'scan'] },
    },
    { name: 'the camera', go: (p) => p.do().scanQr(), route: 'qr', sends: ['scan'], denied: { route: 'join', sends: ['stop', 'scan'] } },
    {
      name: 'the Bluetooth primer, to host', go: (p) => p.do().host(), lacks: 'BLUETOOTH_ADVERTISE',
      route: { primer: 'bluetooth', ...HOST }, sends: ['stop'],
    },
    {
      name: 'the Bluetooth primer, to join', go: (p) => p.do().join(), lacks: 'BLUETOOTH_SCAN',
      route: { primer: 'bluetooth', goal: 'join', step: 'explain' }, sends: ['stop'],
    },
    { name: 'the visibility primer', go: (p) => p.do().host(), lacks: 'visible', route: { primer: 'visible', ...HOST }, sends: ['stop'] },
    {
      name: 'the camera primer', go: (p) => p.do().scanQr(), lacks: 'CAMERA', route: { primer: 'camera', goal: 'camera', step: 'explain' },
      sends: ['scan'], denied: { route: 'join', sends: ['stop', 'scan'] },
    },
  ];
  const PROBLEMS: ShellView['problem'][] = [
    'not_found', 'bluetooth_off', 'permission_denied', 'advertise_failed', 'scan_failed',
    { kind: 'refused', reason: 'busy' }, { kind: 'session', failure: { kind: 'handshake_timeout' } },
  ];
  it.each(PLACES)('try again on $name takes the problem away and repeats the right thing, twice', async (place) => {
    for (const problem of PROBLEMS) {
      const p = phone({ saved: place.lacks === 'visible' ? {} : { visibleOnce: '1' } });
      p.obeys = true;
      for (const x of ['BLUETOOTH_SCAN', 'BLUETOOTH_CONNECT', 'BLUETOOTH_ADVERTISE', 'CAMERA']) {
        if (x !== place.lacks) p.granted.add(`android.permission.${x}`);
      }
      place.go(p);
      await settle();
      const want = (problem === 'permission_denied' && place.denied) || place;
      for (let i = 0; i < 2; i++) {
        if (i === 1 && want !== place) break; // it has led somewhere else, which has a line of its own
        p.show({ ...IDLE, problem });
        p.sent.length = 0;
        p.do().retry();
        await settle();
        expect(p.do().view.problem).toBeNull();
        expect(p.do().route).toEqual(want.route);
        expect(p.commands()).toEqual(want.sends);
        expect(p.do().attempt).toEqual(want === place ? (place.attempt ?? null) : null);
        if (place.attempt !== undefined && want === place) expect(p.sent).toEqual([{ type: 'join', ticket: TICKET }]);
      }
    }
  });

  it('on home it goes away by hand, or by starting something new', async () => {
    const p = phone();
    p.show({ ...IDLE, problem: { kind: 'peer_left' } });
    p.do().dismiss();
    expect([p.at(), p.commands()]).toEqual(['home', ['stop']]);
    p.do().host();
    await settle();
    expect(p.commands()).toEqual(['stop', 'stop']); // the primer must not still show it
  });

  it('offers to try again only where that can help', () => {
    const yes: ShellView['problem'][] = [
      'not_found', 'bluetooth_off', 'permission_denied', 'advertise_failed', 'scan_failed', { kind: 'refused', reason: 'busy' },
      { kind: 'session', failure: { kind: 'handshake_timeout' } },
    ];
    const no: ShellView['problem'][] = [
      null, 'unsupported', { kind: 'wrong_host' }, { kind: 'refused', reason: 'wrong_code' }, { kind: 'peer_left' },
      { kind: 'session', failure: { kind: 'version_mismatch', localVersion: 4, remoteVersion: 5 } },
    ];
    expect(yes.map(canRetry)).toEqual(yes.map(() => true));
    expect(no.map(canRetry)).toEqual(no.map(() => false));
  });
});

/** The real shell and the simulated friend, without threads. */
function simulated(world: ShellWorld = createSimulatedWorld(1, 'typical'), arrive: (ticket: JoinTicket) => void = () => {}) {
  let host!: ShellHost;
  let ms = 0;
  /** When the lobby last came on screen. */
  let lobbyAt = 0;
  const { useShell } = createShellStore({
    start: (events) => {
      host = new ShellHost(world, {
        readFinger: () => NO_FINGER,
        showFrame: () => {},
        onView: (v) => events.onView(structuredClone(v)),
        onLog: () => {},
      });
      return { send: (c: ShellCommand) => host.send(structuredClone(c)) };
    },
    now: () => ms,
    storage: { get: () => undefined, set: () => {} },
    simulated: true,
    apiLevel: 34,
    checkPermissions: async () => false,
    requestPermissions: async () => expect.unreachable(),
    openSettings: () => {},
    playCue: () => {},
    prepareSound: () => {},
  });
  const s = useShell.getState;
  const at = () => screenFor(s().route, s().view);
  useShell.subscribe((now, before) => {
    if (screenFor(now.route, now.view) === 'lobby' && screenFor(before.route, before.view) !== 'lobby') lobbyAt = ms;
  });
  const until = (done: () => boolean, max = 10_000) => {
    for (const end = ms + max; ms < end && !done(); ) host.pace((ms += 1000 / 60));
    expect(done()).toBe(true);
  };
  const wait = (for_: number) => {
    for (const end = ms + for_; ms < end; ) host.pace((ms += 1000 / 60));
  };
  /** From home to the lobby. */
  const enter = async (role: 'host' | 'join') => {
    s()[role]();
    for (let i = 0; i < 3 && at() !== role; i++) {
      await settle();
      s().primerButton();
      await settle();
    }
    expect(at()).toBe(role);
    if (role === 'join') {
      until(() => s().view.hosts.length > 0);
      s().joinGame(s().view.hosts[0]!.ticket);
    } else {
      arrive(s().view.ticket!);
    }
    until(() => at() === 'lobby');
  };
  /** From the lobby into a round of the first game. The simulated friend chooses it too. */
  const play = () => {
    until(() => !friendGone(s().view));
    s().send({ type: 'choose', gameId: TICTACTOE_ID });
    until(() => at() === 'match' && s().view.game?.phase.kind === 'playing');
  };
  /** Play on, badly, until `done`. */
  const playUntil = (done: () => boolean) => {
    until(() => {
      const board = s().view.game?.board as TttView | null | undefined;
      if (board?.isMyTurn) s().send({ type: 'move', intent: { cell: board.cells.indexOf('') } });
      return done();
    }, 600_000);
  };
  /** From the lobby to one of the places a match can be left from. */
  const PLACES = {
    'a round': play,
    'between rounds': () => {
      play();
      playUntil(() => s().result !== null && s().view.room!.stage === 'match');
    },
    'the end of the match': () => {
      play();
      playUntil(() => s().view.room!.stage === 'series_over');
    },
  };
  const onView = (cb: (x: ReturnType<typeof s>) => void) => useShell.subscribe((x, before) => void (x.view !== before.view && cb(x)));
  return { s, at, until, enter, play, wait, onView, now: () => ms, lobbyAt: () => lobbyAt, go: (place: Place) => PLACES[place]() };
}
type Place = 'a round' | 'between rounds' | 'the end of the match';
const EVERYWHERE = (['host', 'join'] as const).flatMap((role) =>
  (['a round', 'between rounds', 'the end of the match'] as const).map((place) => [role, place] as const)
);

it.each(['host', 'join'] as const)('with the simulated friend: %s, the lobby, and home again', async (role) => {
  const { s, at, until, enter } = simulated();
  await enter(role);
  expect(s().view.room!.peer!.nickname).toBe(FRIEND_NICKNAME);
  s().back();
  until(() => at() === 'home');
  expect(s().view).toMatchObject({ mode: 'idle', problem: null });
});

it.each(['host', 'join'] as const)('with the simulated friend: %s, out of a round and out of a lost one', async (role) => {
  const { s, at, until, enter, play } = simulated();
  for (let i = 0; i < 2; i++) {
    await enter(role);
    play();
    s().back(1000);
    expect(s().leaveAskedAt).toBe(1000);
    s().back(1500);
    until(() => at() === 'lobby');
    expect(s().view.room!.link).toBe('ok');

    play();
    s().cutLink();
    until(() => s().view.room!.link === 'reconnecting');
    expect([at(), s().result]).toEqual(['match', null]);
    s().back();
    until(() => at() === 'home'); // and the second time round the friend can be found again
  }
});

describe.each(EVERYWHERE)('with the simulated friend: %s, %s', (role, place) => {
  const there = async () => {
    const x = simulated();
    await x.enter(role);
    x.go(place);
    return x;
  };

  it.each([300, 1500])('the button leaves %i ms after the socket has dropped, before the room calls the friend missing', async (ms) => {
    const { s, at, until, wait } = await there();
    s().cutLink();
    wait(ms);
    expect([at(), s().view.room!.link]).toEqual(['match', 'ok']);
    s().back();
    until(() => at() === 'home', 100);
  });

  it("so does Android's back, pressed twice", async () => {
    const { s, at, until, wait, now } = await there();
    s().cutLink();
    wait(300);
    s().back(now());
    wait(200);
    if (at() !== 'home') s().back(now()); // only a round asks first
    until(() => at() === 'home', 100);
  });

  it('two taps on the button lead to the lobby, with the friend still there', async () => {
    const { s, at, until, wait } = await there();
    s().back();
    expect([at(), s().view.game!.phase]).toEqual(['match', { kind: 'ended', reason: { kind: 'left' } }]);
    s().back();
    until(() => at() === 'lobby');
    wait(2000);
    expect(s().view.room).toMatchObject({ stage: 'lobby', link: 'ok', peer: { nickname: FRIEND_NICKNAME } });
  });

  it("Android's back pressed quickly again and again leads to the lobby and no further, until 2 s after it has come", async () => {
    const { s, at, wait, now, lobbyAt } = await there();
    for (let i = 0; i < 4; i++) {
      s().back(now());
      wait(200);
    }
    expect(at()).toBe('lobby');
    wait(lobbyAt() + BACK_AGAIN_MS - now() - 50);
    s().back(now());
    wait(100);
    expect(s().view.room).toMatchObject({ stage: 'lobby', link: 'ok' });
    s().back(now());
    wait(100);
    expect(at()).toBe('home');
  });

  it('a way out pressed at any moment after the friend has come back does not leave it', async () => {
    for (const android of [false, true]) {
      for (let after = 0; after <= 400; after += 50) {
        const { s, at, until, wait, now } = await there();
        s().cutLink();
        wait(700);
        expect(friendGone(s().view)).toBe(true);
        s().cutLink();
        until(() => s().view.room!.reachable);
        wait(after);
        s().back(android ? now() : undefined);
        // Only a round asks first, and the next one may just have begun.
        if (s().leaveAskedAt !== null) s().back(now());
        until(() => at() === 'lobby', 500);
        wait(2000);
        expect(s().view.room, `${after} ms`).toMatchObject({ stage: 'lobby', link: 'ok', reachable: true, peer: { nickname: FRIEND_NICKNAME } });
      }
    }
  });
});

describe.each(['host', 'join'] as const)('with the simulated friend: %s, a decided series that has come back without its match', (role) => {
  const there = async () => {
    const x = simulated();
    await x.enter(role);
    x.go('the end of the match');
    x.s().cutLink();
    x.wait(700);
    x.s().cutLink();
    x.until(() => x.s().view.room!.reachable);
    x.wait(500);
    expect(x.s().view).toMatchObject({ game: null, room: { stage: 'series_over', link: 'ok', reachable: true } });
    return x;
  };

  it.each([50, 300, 1500])('the button leaves %i ms after the link has dropped again', async (ms) => {
    const { s, at, until, wait } = await there();
    s().cutLink();
    wait(ms);
    expect(s().view).toMatchObject({ game: null, room: { stage: 'series_over', link: 'ok', reachable: false } });
    s().back();
    until(() => at() === 'home', 100);
  });

  it('two taps on the button lead to the lobby, with the friend still there', async () => {
    const { s, at, until, wait } = await there();
    s().back();
    expect(at()).toBe('lobby'); // no match has to be told, so it is there at once, and PressGuard holds back the second tap
    wait(2000);
    until(() => at() === 'lobby');
    expect(s().view.room).toMatchObject({ link: 'ok', reachable: true });
  });
});

it('with the simulated friend: in the lobby, the choice goes off with the socket and comes back with the friend', async () => {
  const { s, at, until, wait, enter } = simulated();
  await enter('host');
  expect(friendGone(s().view)).toBe(false);
  wait(500); // cut any sooner, the friend has not joined yet, and has to find us all over again
  s().cutLink();
  wait(50);
  expect([s().view.room!.link, friendGone(s().view)]).toEqual(['ok', true]);
  const { pick } = s().view.room!;
  s().send({ type: 'rounds', bestOf: 5 });
  s().send({ type: 'choose', gameId: TICTACTOE_ID });
  expect(s().view.room!.pick).toEqual(pick);
  s().cutLink();
  until(() => !friendGone(s().view));
  s().send({ type: 'rounds', bestOf: 5 });
  s().send({ type: 'choose', gameId: TICTACTOE_ID });
  expect(s().view.room!.pick).toEqual({ ...pick, mine: TICTACTOE_ID, bestOf: 5 });
  until(() => at() === 'match', 3000);
});

describe('whether the lobby says that the friend is there', () => {
  const here = (p: ReturnType<typeof phone>) => friendHere(p.do().view, p.do().met);

  it.each([0, 1] as const)('as player %i: from the start, although it cannot be told anything yet, and not once it has dropped', (me) => {
    const p = phone();
    const lobby = (r: Partial<RoomView>) => {
      p.show(inRoom({ me, ...r }));
      return here(p);
    };
    for (let room = 0; room < 2; room++) {
      expect(lobby({ reachable: false })).toBe(true);
      expect(lobby({ reachable: true })).toBe(true);
      expect(lobby({ reachable: false })).toBe(false);
      expect(lobby({ stage: 'match', reachable: false })).toBe(false);
      expect(lobby({ reachable: true })).toBe(true);
      expect(lobby({ reachable: true, link: 'hold_on' })).toBe(false);
      p.show({ ...IDLE, problem: { kind: 'peer_left' } }); // the next room starts from nothing
      expect(here(p)).toBe(false);
    }
  });

  it('nor if it goes quiet before it has said its first word', () => {
    const p = phone();
    p.show(inRoom({ me: 1, reachable: false, link: 'hold_on' }));
    expect(here(p)).toBe(false);
  });

  it('with the simulated friend, as a guest: at once when the socket drops, 2 s before the overlay', async () => {
    const { s, until, wait, enter, onView } = simulated();
    const start: boolean[] = [];
    onView((x) => x.view.room !== null && start.push(x.view.room.reachable, friendHere(x.view, x.met)));
    await enter('join');
    wait(500);
    expect(start.slice(0, 2)).toEqual([false, true]); // there is such a moment
    expect(start.filter((_, i) => i % 2 === 1)).not.toContain(false);
    s().cutLink();
    wait(50);
    expect([s().view.room!.link, friendHere(s().view, s().met)]).toEqual(['ok', false]);
    s().cutLink();
    until(() => friendHere(s().view, s().met));
  });
});

/** The real shell on two phones. The friend is played by the test, because the simulated one never goes back to the lobby. */
function withPerson(role: 'host' | 'join') {
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed: 1, options: 'typical' });
  const on = (name: string, address: string, clientId: number, pace: (ms: number) => void): ShellWorld => {
    const rng = new Xorshift32(clientId);
    return { nearby: world.phone(name, address), timer: sched, entropy: () => rng.nextU32(), clientId, simulated: true, pace };
  };
  const friend = new ShellHost(on('Friend', '00:02', 2, () => {}), {
    readFinger: () => NO_FINGER, showFrame: () => {}, onView: () => {}, onLog: () => {},
  });
  if (role === 'join') friend.send({ type: 'host' });
  const x = simulated(on('This phone', '00:01', 1, createPacer(sched)), (ticket) => friend.send({ type: 'join', ticket }));
  return { ...x, friend };
}

describe.each(['host', 'join'] as const)('with a person at the other phone: %s', (role) => {
  const left = async () => {
    const x = withPerson(role);
    await x.enter(role);
    x.wait(1000);
    x.friend.send({ type: 'choose', gameId: TICTACTOE_ID });
    x.play();
    x.friend.send({ type: 'to_lobby' });
    x.until(() => x.at() === 'lobby', 1000);
    expect(x.s().view.room!.notice).toEqual({ kind: 'peer_left_match' });
    return x;
  };

  it("Android's back that was meant for the match does not leave a friend who has just gone to the lobby", async () => {
    const { s, at, wait, now, lobbyAt } = await left();
    s().back(now());
    wait(lobbyAt() + BACK_AGAIN_MS - now() - 50);
    s().back(now());
    wait(100);
    expect(s().view.room).toMatchObject({ stage: 'lobby', link: 'ok', reachable: true });
    s().back(now());
    wait(100);
    expect(at()).toBe('home');
  });

  it('the button does, at once', async () => {
    const { s, at, until } = await left();
    s().back();
    until(() => at() === 'home', 100);
  });
});
