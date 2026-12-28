import { create } from 'zustand';

import { parseQr, type JoinTicket } from '../../protocol/joinTicket';
import type { GameResult } from '../../framework/gameModule';
import { cuesFor, type Cue } from '../feedback/cues';
import { permissionsFor, primerStep, type Answer, type Need, type PrimerStep } from '../permissions/plan';
import { loadSettings, loadVisibleOnce, saveSettings, saveVisibleOnce, type KeyValue, type Settings } from '../settings/settings';
import { friendGone, isCovered, metAfter, offersVisible, panelFor, resultAfter, roundRuns } from './roomShown';
import type { ShellCommand, ShellView } from './shellTypes';

/**
 * In a round, Android's back acts on the second press within this time. And for
 * as long after a match has given way to the lobby, it does not leave the friend.
 */
export const BACK_AGAIN_MS = 2000;

/** The page before one of Android's own dialogs. `goal` is what the player wants to get to. */
export type Primer = {
  readonly primer: 'bluetooth' | 'visible' | 'camera';
  readonly goal: Need;
  readonly step: Exclude<PrimerStep, 'go'>;
};

/** Where the player has gone. A room is not in here: it comes and goes by itself. */
export type Route = 'home' | 'host' | 'join' | 'qr' | 'demo' | Primer;
export type Screen = 'home' | 'primer' | 'host' | 'join' | 'qr' | 'lobby' | 'match' | 'demo';

/** A room always wins over the route. */
export function screenFor(route: Route, view: ShellView): Screen {
  switch (view.room?.stage) {
    case 'lobby':
      return 'lobby';
    case 'match':
    case 'series_over':
      return 'match';
    default:
      return typeof route === 'string' ? route : 'primer';
  }
}

/** What decides which buttons there are, and where. */
export type Shown = Pick<ShellState, 'route' | 'view' | 'attempt' | 'result' | 'powerSave'>;

/** For PressGuard: changes when something else comes under the player's finger, and not with every view. */
export function whatIsShown({ route, view, attempt, result, powerSave }: Shown): string {
  const screen = screenFor(route, view);
  const { room } = view;
  if (room !== null && (screen === 'lobby' || screen === 'match')) {
    // The overlay's buttons, or what they had covered.
    const overlay = [isCovered(room.link) && room.link, offersVisible(view)];
    // In the lobby each of these texts pushes the buttons below it down. The match
    // has no text that does. Its board counts as one thing: whose turn it is must
    // not matter, or a quick answer to the friend's move would be lost.
    const panel = panelFor(view, result);
    // The way out of a decided match says one of two things. That another button has
    // stopped working, or works again, is no reason to hold a tap back.
    const leaves = panel === 'decided' && friendGone(view);
    // Before a round with secrets there is a page of its own, and another one to wait on.
    const secret = view.game?.secret;
    const hiding = secret?.stage === 'commit' && (secret.ready ? 'waiting' : 'hiding');
    const rest = screen === 'match' ? [panel, leaves, hiding] : [room.notice?.kind, powerSave, room.peer?.powerSave];
    return [screen, ...overlay, ...rest].join();
  }
  const page = screen === 'primer' && typeof route !== 'string' ? `${route.primer} ${route.step}` : '';
  const searching = screen === 'join' && attempt !== null;
  return [screen, page, searching, view.problem !== null].join();
}

/** Whether doing the same again can help. If not, the message says what else to do. */
export function canRetry(p: ShellView['problem']): boolean {
  if (p === null) return false;
  if (typeof p === 'string') return p !== 'unsupported';
  if (p.kind === 'refused') return p.reason === 'busy';
  return p.kind === 'session' && p.failure.kind !== 'version_mismatch';
}

/** What this needs of the phone. Passed in, so that tests can load this file. */
export type ShellDeps<C> = {
  /** Views may come before this returns. */
  start(events: { onView(v: ShellView): void }): C;
  /** The clock that back() is given the time of. */
  now(): number;
  readonly storage: KeyValue;
  readonly simulated: boolean;
  readonly apiLevel: number;
  checkPermissions(permissions: readonly string[]): Promise<boolean>;
  requestPermissions(permissions: readonly string[]): Promise<readonly Answer[]>;
  openSettings(): void;
  playCue(c: Cue, s: Settings): void;
  prepareSound(s: Settings): void;
};

export type ShellState = {
  readonly view: ShellView;
  readonly settings: Settings;
  readonly route: Route;
  /** The game we are joining, or have failed to join. Null while there is only the list. */
  readonly attempt: JoinTicket | null;
  /** Of the round on screen, null while it runs. Outlives the round's session. */
  readonly result: GameResult | null;
  /** The friend has been reachable in this room. See friendHere(). */
  readonly met: boolean;
  /** Whether this phone's battery saver is on. */
  readonly powerSave: boolean;
  /** When Android's back was pressed in a round, if that has not led to anything yet. */
  readonly leaveAskedAt: number | null;
  /** Simulated: the player has cut the link to the friend. */
  readonly linkCut: boolean;
  /** False on phones that would need the location permission to search. */
  readonly canJoin: boolean;

  change(patch: Partial<Settings>): void;
  setPowerSave(on: boolean): void;
  /** For what happens in a room. The ways into one have their own actions below. */
  send(c: ShellCommand): void;

  host(): void;
  join(): void;
  joinGame(ticket: JoinTicket): void;
  scanQr(): void;
  /** What the camera has read. False if it is not one of our codes. */
  scanned(text: string): boolean;
  openDemo(): void;
  primerButton(): void;
  /** The app is in front again, perhaps back from the system settings. */
  resumed(): void;
  retry(): void;
  /** Take the problem off the screen. */
  dismiss(): void;
  /**
   * The screen's own way back, and Android's, which says when it was pressed (by
   * `now()`). False: there is nothing to go back to, so leave the app.
   */
  back(androidAt?: number): boolean;
  /** Simulated: cut the link to the friend, or give it back. */
  cutLink(): void;
};

const IDLE = { mode: 'idle', ticket: null, visible: 'no', hosts: [], problem: null, room: null, game: null } as const;

/** Everything between the screens and the shell. Also starts the shell, which then lives as long as the app. */
export function createShellStore<C extends { send(c: ShellCommand): void }>(deps: ShellDeps<C>) {
  const { storage, simulated } = deps;
  let visibleOnce = loadVisibleOnce(storage);
  /** When the lobby last took the place of a match, whoever wanted that. */
  let toLobbyAt = -Infinity;
  /** Bluetooth permissions the player has said yes to in this run, in a simulated world. */
  const pretended = new Set<string>();
  /** Counts the player's steps, so that an answer that comes after the next one is ignored. */
  let steps = 0;
  /**
   * The step whose permission dialog is up. Not just a flag: when Android rebuilds
   * the activity under a dialog the answer never comes, and the player's next step
   * must be able to ask again.
   */
  let askedIn = -1;

  const isReal = (goal: Need) => !simulated || goal === 'camera';

  const useShell = create<ShellState>()((set, get) => {
    const send = (type: 'host' | 'scan' | 'stop' | 'leave' | 'to_lobby') => client.send({ type });

    const go = (route: Route, attempt: JoinTicket | null = null) => {
      steps++;
      set({ route, attempt });
    };

    const isGranted = async (goal: Need) => {
      const { permissions } = permissionsFor(goal, deps.apiLevel);
      return isReal(goal) ? deps.checkPermissions(permissions) : permissions.every((p) => pretended.has(p));
    };

    /** Towards `goal`, by way of whatever still has to be explained. */
    const goFor = async (goal: Need) => {
      // Asked first: where it is not supported there is nothing to grant, which looks like granted.
      if (!permissionsFor(goal, deps.apiLevel).supported) return;
      const mine = ++steps;
      const granted = await isGranted(goal);
      if (mine !== steps) return;
      if (!granted) return go({ primer: goal === 'camera' ? 'camera' : 'bluetooth', goal, step: 'explain' });
      if (goal === 'camera') return go('qr');
      if (goal === 'join') return toList();
      if (!visibleOnce) return go({ primer: 'visible', goal, step: 'explain' });
      startHosting();
    };

    const startHosting = () => {
      go('host');
      send('host');
    };

    const toList = () => {
      go('join');
      send('scan');
    };

    const toHome = () => {
      go('home');
      send('stop');
      // Ignored without a room. But the friend may have arrived just now.
      send('leave');
    };

    /** From the camera. The search is still going on behind it, unless it has failed. */
    const backToList = () => (get().view.mode === 'scanning' ? go('join') : toList());

    /** Or the primer, which sends no command yet, would still show the last one. */
    const clearProblem = () => {
      if (get().view.problem !== null) send('stop');
    };

    return {
      view: { ...IDLE, simulated },
      settings: loadSettings(storage),
      route: 'home',
      attempt: null,
      result: null,
      met: false,
      powerSave: false,
      leaveAskedAt: null,
      linkCut: false,
      canJoin: permissionsFor('join', deps.apiLevel).supported,

      change(patch) {
        const before = get().settings;
        const settings = { ...before, ...patch };
        set({ settings });
        saveSettings(storage, settings);
        deps.prepareSound(settings);
        if (settings.nickname !== before.nickname) sendProfile();
      },
      setPowerSave(on) {
        if (on === get().powerSave) return;
        set({ powerSave: on });
        sendProfile();
      },
      send: (c) => client.send(c),

      host() {
        clearProblem();
        void goFor('host');
      },
      join() {
        clearProblem();
        void goFor('join');
      },
      joinGame(ticket) {
        go('join', ticket);
        client.send({ type: 'join', ticket });
      },
      scanQr: () => void goFor('camera'),
      scanned(text) {
        const ticket = parseQr(text);
        if (ticket === null) return false;
        if (get().route === 'qr') get().joinGame(ticket);
        return true;
      },
      openDemo: () => go('demo'),

      primerButton() {
        const { route } = get();
        if (typeof route === 'string' || askedIn === steps) return;
        const { goal } = route;
        if (route.primer === 'visible') return startHosting();
        if (route.step === 'open_settings') return deps.openSettings();
        const { permissions } = permissionsFor(goal, deps.apiLevel);
        if (!isReal(goal)) {
          for (const p of permissions) pretended.add(p);
          return void goFor(goal);
        }
        const mine = steps;
        askedIn = mine;
        void deps.requestPermissions(permissions).then((answers) => {
          if (mine !== steps) return;
          const step = primerStep(false, answers);
          if (step === 'go') void goFor(goal);
          else go({ ...route, step });
        });
      },
      resumed() {
        const { route } = get();
        // A permission dialog also sends the app to the back for a moment. Its answer is on the way.
        if (typeof route === 'string' || route.primer === 'visible' || askedIn === steps) return;
        const mine = steps;
        void isGranted(route.goal).then((granted) => {
          if (granted && mine === steps) void goFor(route.goal);
        });
      },

      retry() {
        const { route, attempt, view } = get();
        // On the way to hosting or joining nothing has been started yet, so go on from there.
        const primer = typeof route === 'string' || route.goal === 'camera' ? null : route;
        if (route === 'host' || primer?.goal === 'host') get().host();
        else if (primer !== null || view.problem === 'permission_denied') get().join();
        // The other two commands take the problem away themselves.
        else if (attempt !== null) get().joinGame(attempt);
        else send('scan');
      },
      dismiss() {
        const { route } = get();
        // Without what has failed, there is nothing left to see on these two.
        if (route === 'host' || route === 'join') get().back();
        else send('stop');
      },

      back(androidAt) {
        const { route, attempt, view, result, leaveAskedAt } = get();
        switch (screenFor(route, view)) {
          case 'home':
            return false;
          case 'match':
            // A paddle dragged to the edge of the screen is a back gesture to Android.
            if (androidAt !== undefined && roundRuns(view, result) && !(leaveAskedAt !== null && androidAt - leaveAskedAt < BACK_AGAIN_MS)) {
              set({ leaveAskedAt: androidAt });
              break;
            }
            set({ leaveAskedAt: null });
            // Without the friend nobody could go to the lobby, and the room ignores it.
            send(friendGone(view) ? 'leave' : 'to_lobby');
            break;
          case 'lobby':
            // Pressed twice to be quick, or just as the friend left: it was about the match.
            if (androidAt !== undefined && androidAt - toLobbyAt < BACK_AGAIN_MS) break;
            send('leave');
            break;
          case 'demo':
            go('home');
            break;
          case 'qr':
            backToList();
            break;
          case 'primer':
            if (typeof route !== 'string' && route.goal === 'camera') backToList();
            else go('home');
            break;
          case 'join':
            if (attempt !== null) toList();
            else toHome();
            break;
          case 'host':
            toHome();
            break;
        }
        return true;
      },
      cutLink() {
        const linkCut = !get().linkCut;
        set({ linkCut });
        client.send({ type: 'debug_link', cut: linkCut });
      },
    };
  });

  const sendProfile = () => {
    const { settings, powerSave } = useShell.getState();
    client.send({ type: 'profile', nickname: settings.nickname, powerSave });
  };

  const onView = (view: ShellView) => {
    const { view: before, settings, result, met, linkCut, leaveAskedAt } = useShell.getState();
    for (const c of cuesFor(before, view)) deps.playCue(c, settings);
    if (view.visible === 'yes' && !visibleOnce) {
      visibleOnce = true;
      saveVisibleOnce(storage);
    }
    if (view.room === null) {
      // The button for it goes with the room, and no friend can be found without a link.
      if (before.room !== null && linkCut) useShell.getState().cutLink();
      // The player had gone back to the list when the room came up after all. It
      // is gone again and the search is on, so the list is what belongs on screen.
      if (before.room !== null && view.mode === 'scanning') return useShell.setState({ view, result: null, met: false, route: 'join' });
      return useShell.setState({ view, result: null, met: false });
    }
    if (screenFor('home', before) === 'match' && view.room.stage === 'lobby') toLobbyAt = deps.now();
    steps++; // whatever the player was on the way to
    const now = resultAfter(result, before, view);
    // The question is about the round, so it goes with it.
    const asked = roundRuns(view, now) ? leaveAskedAt : null;
    useShell.setState({ view, result: now, met: metAfter(met, view), leaveAskedAt: asked, route: 'home', attempt: null });
  };

  deps.prepareSound(useShell.getState().settings);
  const client: C = deps.start({ onView });
  sendProfile();
  return { useShell, client };
}
