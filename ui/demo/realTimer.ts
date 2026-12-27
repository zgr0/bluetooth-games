import type { TickTimer } from '../../framework/tickLoop';

/** The device's own clock and timers. Works on the JS thread and on a worker. */
export const realTimer: TickTimer = {
  now: () => Math.floor(performance.now()),
  after: (delayMs, fn) => setTimeout(fn, delayMs) as unknown as number,
  cancel: (id) => clearTimeout(id),
};
