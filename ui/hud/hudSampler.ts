import type { SessionStats } from '../../protocol/session';

export type HudLink = Pick<
  SessionStats,
  'rttP50' | 'rttP95' | 'rttP99' | 'jitter' | 'queueDepth' | 'maxQueueDepth' | 'sent' | 'received' | 'lost'
>;
export type HudMatch = { readonly rollbacks: number; readonly tick: number };

export type HudSample = Readonly<HudLink> &
  HudMatch & {
    /** Null until there are two samples to compare. */
    readonly sentPerSec: number | null;
    readonly receivedPerSec: number | null;
  };

/**
 * Turns the running counters into what the debug HUD shows. `sample` allocates,
 * so call it from the UI about once per second, never from the tick loop.
 */
export class HudSampler {
  private last: { readonly at: number; readonly sent: number; readonly received: number } | null = null;
  private sentPerSec: number | null = null;
  private receivedPerSec: number | null = null;

  constructor(
    private readonly session: { stats(): Readonly<HudLink> },
    private readonly match: { stats(): HudMatch }
  ) {}

  sample(nowMs: number): HudSample {
    const l = this.session.stats();
    const m = this.match.stats();
    if (this.last === null || nowMs > this.last.at) {
      if (this.last !== null) {
        const s = (nowMs - this.last.at) / 1000;
        this.sentPerSec = Math.round((l.sent - this.last.sent) / s);
        this.receivedPerSec = Math.round((l.received - this.last.received) / s);
      }
      this.last = { at: nowMs, sent: l.sent, received: l.received };
    }
    return {
      rttP50: l.rttP50,
      rttP95: l.rttP95,
      rttP99: l.rttP99,
      jitter: l.jitter,
      queueDepth: l.queueDepth,
      maxQueueDepth: l.maxQueueDepth,
      sent: l.sent,
      received: l.received,
      lost: l.lost,
      rollbacks: m.rollbacks,
      tick: m.tick,
      sentPerSec: this.sentPerSec,
      receivedPerSec: this.receivedPerSec,
    };
  }
}
