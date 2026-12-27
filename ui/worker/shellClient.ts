import {
  createSynchronizable,
  createWorkletRuntime,
  scheduleOnRN,
  scheduleOnRuntime,
  type FixedSynchronizable,
  type WorkletRuntime,
} from 'react-native-worklets';

import type { PongThread } from '../demo/pongHost';
import { logMetric } from '../hud/logMetric';
import { NO_FINGER, NO_FRAME } from '../pong/field';
import { ShellHost } from '../shell/shellHost';
import type { ShellCommand, ShellView } from '../shell/shellTypes';
import { createWorld } from '../shell/world';
import { sendCommand, startShellMatch, stopShell } from './shellWorker';

/** The shell as the screens see it, whichever thread it is on. */
export type ShellClient = {
  /** The newest frame (packFrame), written by the match and read on the UI thread. NO_FRAME between matches. */
  readonly frame: FixedSynchronizable<number>;
  /** Field units already turned for the player (fingerToField), or null when the finger lifts. */
  setFinger(x: number | null): void;
  send(c: ShellCommand): void;
  dispose(): void;
};

export type ShellEvents = {
  /** Every view, in order. The first one comes unasked. */
  onView(v: ShellView): void;
};

/**
 * One worker for the life of the app, and not the demo's: the keepalives of a
 * real link must not wait for a demo match.
 */
let worker: WorkletRuntime | null = null;

export function startShell(events: ShellEvents, thread: PongThread = 'worker'): ShellClient {
  const frame = createSynchronizable<number>(NO_FRAME, { fixedType: true });
  const finger = createSynchronizable<number>(NO_FINGER, { fixedType: true });
  // Views may still be on their way when the shell is disposed.
  let live = true;
  const onView = (v: ShellView) => {
    if (live) events.onView(v);
  };
  const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0 || 1;
  const run = thread === 'worker' ? runOnWorker : runOnJs;
  const shell = run(seed, frame, finger, onView);
  return {
    frame,
    // Outside the field to the left would be negative, and NO_FINGER is -1.
    setFinger: (x) => finger.setDirty(x === null ? NO_FINGER : Math.max(0, x)),
    send: shell.send,
    dispose: () => {
      live = false;
      shell.dispose();
    },
  };
}

type Shell = Pick<ShellClient, 'send' | 'dispose'>;
type Slot = FixedSynchronizable<number>;

function runOnWorker(seed: number, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
  worker ??= createWorkletRuntime({ name: 'shell' });
  const w = worker;
  // A local, so the worker gets a reference to call back, not its own copy of a
  // module that needs React Native.
  const onLog = logMetric;
  scheduleOnRuntime(w, () => {
    'worklet';
    startShellMatch(seed, {
      readFinger: () => finger.getDirty(),
      showFrame: (code) => frame.setDirty(code),
      onView: (v) => scheduleOnRN(onView, v),
      onLog: (line) => scheduleOnRN(onLog, line),
    });
  });
  return {
    send: (c) =>
      scheduleOnRuntime(w, () => {
        'worklet';
        sendCommand(c);
      }),
    dispose: () =>
      scheduleOnRuntime(w, () => {
        'worklet';
        stopShell();
      }),
  };
}

/** One step per displayed frame, on the JS thread. For a radio that cannot be reached from a worker. */
function runOnJs(seed: number, frame: Slot, finger: Slot, onView: ShellEvents['onView']): Shell {
  const host = new ShellHost(createWorld(seed), {
    now: () => performance.now(),
    readFinger: () => finger.getDirty(),
    showFrame: (code) => frame.setDirty(code),
    onView,
    onLog: logMetric,
  });
  let id = 0;
  const step = () => {
    id = requestAnimationFrame(step);
    host.pace(performance.now());
  };
  id = requestAnimationFrame(step);
  return {
    send: (c) => host.send(c),
    dispose: () => {
      cancelAnimationFrame(id);
      host.dispose();
    },
  };
}
