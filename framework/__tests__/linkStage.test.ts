import { describe, expect, it } from 'vitest';
import { GIVE_UP_MS, HOLD_ON_MS, linkStage, RECONNECTING_MS } from '../room/linkStage';

describe('linkStage', () => {
  it('has the thresholds the screens are designed around', () => {
    expect([HOLD_ON_MS, RECONNECTING_MS, GIVE_UP_MS]).toEqual([2000, 5000, 30_000]);
  });

  it.each([
    [0, 'ok'],
    [1999, 'ok'],
    [2000, 'hold_on'],
    [4999, 'hold_on'],
    [5000, 'reconnecting'],
    [29_999, 'reconnecting'],
    [30_000, 'gave_up'],
  ])('after %i ms of silence is %s', (silentMs, stage) => {
    expect(linkStage(silentMs)).toBe(stage);
  });
});
