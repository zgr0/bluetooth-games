import type { SessionStats } from '../protocol/session';
import { TICK_HZ } from './tickLoop';

/** One line per second: often enough to see a bad spell, too rare to matter to the GC. */
export const METRIC_INTERVAL_TICKS = TICK_HZ;

type LinkStats = Pick<SessionStats, 'rttP50' | 'rttP95' | 'rttP99' | 'jitter' | 'queueDepth'>;
type MatchStats = { readonly rollbacks: number; readonly tick: number };

/**
 * Writes the BTGAME_METRIC line that `npm run bench` parses. The format is
 * fixed (CLAUDE.md → Logging); `rollbacks` is a running total.
 *
 * Where the line goes is the caller's choice. `bench` reads logcat's BTGAME
 * tag, which needs a native logger: console.log would land under React
 * Native's own tag instead.
 */
export class MetricsReporter {
  private lastTick = 0;

  constructor(
    private readonly session: { stats(): Readonly<LinkStats> },
    private readonly match: { stats(): MatchStats },
    private readonly sink: (line: string) => void
  ) {}

  /** Once per TickLoop tick. */
  update(tick: number): void {
    if (tick - this.lastTick < METRIC_INTERVAL_TICKS) return;
    this.lastTick = tick;
    const l = this.session.stats();
    const m = this.match.stats();
    this.sink(
      `BTGAME_METRIC rtt_p50=${l.rttP50} rtt_p95=${l.rttP95} rtt_p99=${l.rttP99} jitter=${l.jitter} queue=${l.queueDepth} rollbacks=${m.rollbacks} tick=${m.tick}`
    );
  }
}
