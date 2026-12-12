import type { Clock } from '../Transport';

/**
 * A device clock that disagrees with `base`: fixed offset plus crystal drift
 * in parts per million. Integer output — phone clocks are read as integer ms.
 */
export function skewedClock(base: Clock, offsetMs: number, driftPpm = 0): Clock {
  return {
    now: () => {
      const t = base.now();
      return t + offsetMs + Math.trunc((t * driftPpm) / 1_000_000);
    },
  };
}
