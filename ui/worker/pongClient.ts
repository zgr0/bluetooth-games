import {
  createSynchronizable,
  createWorkletRuntime,
  scheduleOnRN,
  scheduleOnRuntime,
  type FixedSynchronizable,
  type WorkletRuntime,
} from 'react-native-worklets';

import { PongHost, type PongHud, type PongMatchConfig, type PongStatus } from '../demo/pongHost';
import { logMetric } from '../hud/logMetric';
import { NO_FINGER, NO_FRAME } from '../pong/field';
import { rematch, startMatch, stopMatch } from './pongWorker';

/** A running match as the screen sees it, whichever thread it is on. */
export type PongClient = {
  /** The newest frame (packFrame), written by the match and read on the UI thread. */
  readonly frame: FixedSynchronizable<number>;
  /** Field units, or null when the finger lifts. */
  setFinger(x: number | null): void;
  rematch(): void;
  dispose(): void;
};

export type PongEvents = { onStatus(s: PongStatus): void; onHud(h: PongHud): void };

/**
 * One worker for the life of the app. It is a plain thread with its own timer:
 * neither a busy JS thread nor a dark screen stops it, and that is what the
 * keepalives need once the link is a real radio.
 */
let worker: WorkletRuntime | null = null;

export function startPong(cfg: PongMatchConfig, events: PongEvents): PongClient {
  const frame = createSynchronizable<number>(NO_FRAME, { fixedType: true });
  const finger = createSynchronizable<number>(NO_FINGER, { fixedType: true });
  // Messages of a match that was just replaced may still be on their way.
  let live = true;
  const onStatus = (s: PongStatus) => {
    if (live) events.onStatus(s);
  };
  const onHud = (h: PongHud) => {
    if (live) events.onHud(h);
  };
  const run = cfg.thread === 'worker' ? runOnWorker : runOnJs;
  const match = run(cfg, frame, finger, onStatus, onHud);
  return {
    frame,
    // Outside the field to the left would be negative, and NO_FINGER is -1.
    setFinger: (x) => finger.setDirty(x === null ? NO_FINGER : Math.max(0, x)),
    rematch: match.rematch,
    dispose: () => {
      live = false;
      match.dispose();
    },
  };
}

type Match = Pick<PongClient, 'rematch' | 'dispose'>;
type Slot = FixedSynchronizable<number>;

function runOnWorker(cfg: PongMatchConfig, frame: Slot, finger: Slot, onStatus: PongEvents['onStatus'], onHud: PongEvents['onHud']): Match {
  worker ??= createWorkletRuntime({ name: 'pong' });
  const w = worker;
  // A local, so the worker gets a reference to call back, not its own copy of a
  // module that needs React Native.
  const onLog = logMetric;
  scheduleOnRuntime(w, () => {
    'worklet';
    startMatch(cfg, {
      readFinger: () => finger.getDirty(),
      showFrame: (code) => frame.setDirty(code),
      onStatus: (s) => scheduleOnRN(onStatus, s),
      onHud: (h) => scheduleOnRN(onHud, h),
      onLog: (line) => scheduleOnRN(onLog, line),
    });
  });
  return {
    rematch: () =>
      scheduleOnRuntime(w, () => {
        'worklet';
        rematch();
      }),
    dispose: () =>
      scheduleOnRuntime(w, () => {
        'worklet';
        stopMatch();
      }),
  };
}

/** The arrangement before the worker existed: one step per displayed frame. Kept to compare. */
function runOnJs(cfg: PongMatchConfig, frame: Slot, finger: Slot, onStatus: PongEvents['onStatus'], onHud: PongEvents['onHud']): Match {
  const host = new PongHost(cfg, {
    now: () => performance.now(),
    readFinger: () => finger.getDirty(),
    showFrame: (code) => frame.setDirty(code),
    onStatus,
    onHud,
    onLog: logMetric,
  });
  let id = 0;
  const step = () => {
    id = requestAnimationFrame(step);
    host.pace(performance.now());
  };
  id = requestAnimationFrame(step);
  return {
    rematch: () => host.rematch(),
    dispose: () => {
      cancelAnimationFrame(id);
      host.dispose();
    },
  };
}
