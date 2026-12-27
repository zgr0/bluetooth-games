import { describe, expect, it } from 'vitest';

import { parseMetricLine, summarize } from '../../scripts/bench.mjs';
import { METRIC_INTERVAL_TICKS, MetricsReporter } from '../metrics';

const link = { rttP50: 31, rttP95: 74, rttP99: 188, jitter: 22, queueDepth: 0 };

describe('BTGAME_METRIC', () => {
  it('writes exactly the line CLAUDE.md documents', () => {
    const lines: string[] = [];
    const r = new MetricsReporter({ stats: () => link }, { stats: () => ({ rollbacks: 3, tick: 1840 }) }, (l) => lines.push(l));
    r.update(METRIC_INTERVAL_TICKS);
    expect(lines).toEqual(['BTGAME_METRIC rtt_p50=31 rtt_p95=74 rtt_p99=188 jitter=22 queue=0 rollbacks=3 tick=1840']);
  });

  it('`npm run bench` reads the lines back, rollbacks as a running total', () => {
    const lines: string[] = [];
    let n = 0;
    const r = new MetricsReporter({ stats: () => link }, { stats: () => ({ rollbacks: n * 5, tick: n * 60 }) }, (l) => lines.push(l));
    for (n = 1; n <= 3; n++) r.update(n * METRIC_INTERVAL_TICKS);
    expect(parseMetricLine(lines[0])).toEqual({ rtt_p50: 31, rtt_p95: 74, rtt_p99: 188, jitter: 22, queue: 0, rollbacks: 5, tick: 60 });
    expect(summarize(lines.join('\n'))).toMatchObject({ samples: 3, rollbacks: 15, tick: 180, worst_p99: 188 });
  });

  it('one line per second, also when the tick loop jumps over ticks', () => {
    let count = 0;
    const r = new MetricsReporter({ stats: () => link }, { stats: () => ({ rollbacks: 0, tick: 0 }) }, () => count++);
    for (let t = 1; t <= 600; t++) r.update(t);
    expect(count).toBe(10);
    r.update(5000); // late wake: one line, not a burst
    expect(count).toBe(11);
    r.update(5001);
    expect(count).toBe(11);
  });
});
