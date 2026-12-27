import { describe, expect, it } from 'vitest';

import { HudSampler, type HudLink } from '../hud/hudSampler';

const link = (o: Partial<HudLink> = {}): HudLink => ({
  rttP50: 31, rttP95: 74, rttP99: 188, jitter: 22, queueDepth: 0, maxQueueDepth: 1, sent: 0, received: 0, lost: 0, ...o,
});

describe('HudSampler', () => {
  it('copies the link and match numbers out of the reused stats objects', () => {
    const live = link({ sent: 10, received: 9, lost: 1 });
    const s = new HudSampler({ stats: () => live }, { stats: () => ({ rollbacks: 3, tick: 1840 }) }).sample(1000);
    live.rttP99 = 999;
    expect(s).toMatchObject({ rttP50: 31, rttP95: 74, rttP99: 188, jitter: 22, queueDepth: 0, maxQueueDepth: 1, sent: 10, received: 9, lost: 1, rollbacks: 3, tick: 1840 });
  });

  it('rates need two samples and use the time that really passed', () => {
    let l = link({ sent: 60, received: 60 });
    const h = new HudSampler({ stats: () => l }, { stats: () => ({ rollbacks: 0, tick: 0 }) });
    expect(h.sample(1000)).toMatchObject({ sentPerSec: null, receivedPerSec: null });
    l = link({ sent: 180, received: 150 });
    expect(h.sample(3000)).toMatchObject({ sentPerSec: 60, receivedPerSec: 45 });
    // Two samples at the same instant: no division by zero, keep the last rate.
    expect(h.sample(3000)).toMatchObject({ sentPerSec: 60, receivedPerSec: 45 });
  });
});
