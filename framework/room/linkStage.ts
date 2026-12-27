/** What the player is told while nothing is heard from the friend. */
export type LinkStage = 'ok' | 'hold_on' | 'reconnecting' | 'gave_up';

export const HOLD_ON_MS = 2000;
export const RECONNECTING_MS = 5000;
export const GIVE_UP_MS = 30_000;

/** `silentMs` is the time since the friend was last heard. */
export function linkStage(silentMs: number): LinkStage {
  if (silentMs >= GIVE_UP_MS) return 'gave_up';
  if (silentMs >= RECONNECTING_MS) return 'reconnecting';
  if (silentMs >= HOLD_ON_MS) return 'hold_on';
  return 'ok';
}
