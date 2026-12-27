import { tickDeadline, TickLoop, type TickTimer } from '../../framework/tickLoop';
import type { RealtimeSnapshot } from '../../framework/match/realtimeController';
import type { ProfileName } from '../../transport/fake/profiles';
import { HudSampler, type HudSample } from '../hud/hudSampler';
import { TickGaps, type TickGapSample } from '../hud/tickGaps';
import { NO_FINGER } from '../pong/field';
import { confirmedPoints, FrameSource } from '../pong/frameSource';
import { createLocalPong, type LocalPong } from './localPong';

/** Which thread the whole match runs on. */
export type PongThread = 'js' | 'worker';

export type PongMatchConfig = { readonly profile: ProfileName; readonly seed: number; readonly thread: PongThread };

/** Everything the screen needs besides the moving parts. Plain data: it crosses threads. */
export type PongStatus = RealtimeSnapshot & { readonly points: readonly [number, number] };
export type PongHud = HudSample & TickGapSample & { readonly thread: PongThread };

/** The host's only contact with the outside, so it does not know which thread it is on. */
export type PongPorts = {
  /** Wall clock, any monotonic ms. */
  now(): number;
  /** Where the finger is, in field units, or NO_FINGER. */
  readFinger(): number;
  /** A new frame (packFrame). Called every tick. */
  showFrame(code: number): void;
  /** Phase, score or points changed. */
  onStatus(s: PongStatus): void;
  /** Once per second. */
  onHud(h: PongHud): void;
  /** A line for logcat, tag BTGAME. */
  onLog(line: string): void;
};

/**
 * A whole Pong match (both phones, link, netcode, sim) plus what the screen
 * reads from it. The same class runs on the JS thread and on the worker, which
 * is what makes the two comparable.
 */
export class PongHost {
  private readonly match: LocalPong;
  private readonly gaps = new TickGaps();
  private readonly sampler: HudSampler;
  private readonly frames: FrameSource;
  /** Reused: a new one per tick would feed the GC. */
  private readonly intent: { x: number | null } = { x: null };
  private points: readonly [number, number] = [0, 0];
  private disposed = false;

  constructor(
    private readonly cfg: PongMatchConfig,
    private readonly ports: PongPorts
  ) {
    this.match = createLocalPong({
      profile: cfg.profile,
      seed: cfg.seed,
      onTick: () => {
        this.gaps.tick(ports.now());
        this.frames.tick();
      },
      onMetric: (line) => this.everySecond(line),
    });
    this.frames = new FrameSource(this.match.player);
    this.sampler = new HudSampler(this.match.session, this.match.player);
    this.match.player.onChange(() => this.report());
  }

  /** Bring the match up to `realMs` and publish the result. */
  pace(realMs: number): void {
    if (this.disposed) return;
    const player = this.match.player;
    const x = this.ports.readFinger();
    this.intent.x = x === NO_FINGER ? null : x;
    player.setInput(this.intent);
    this.match.pace(realMs);

    const frame = this.frames.next();
    if (frame === null) return;
    this.ports.showFrame(frame);
    const points = confirmedPoints(player, this.points);
    if (points !== this.points) {
      this.points = points;
      this.report();
    }
  }

  rematch(): void {
    this.match.player.requestRematch();
  }

  dispose(): void {
    this.disposed = true;
    this.match.dispose();
  }

  private report(): void {
    const { phase, me, score } = this.match.player.snapshot();
    this.ports.onStatus({ phase, me, score, points: this.points });
  }

  private everySecond(metric: string): void {
    const g = this.gaps.sample();
    this.ports.onHud({ ...this.sampler.sample(this.ports.now()), ...g, thread: this.cfg.thread });
    this.ports.onLog(metric);
    // A line of its own: the BTGAME_METRIC format is fixed (CLAUDE.md → Logging).
    this.ports.onLog(`BTGAME_SIM thread=${this.cfg.thread} gap_p50=${g.gapP50} gap_p99=${g.gapP99} gap_max=${g.gapMax}`);
  }
}

/** Drive a host with the real 60 Hz TickLoop. Returns the stop function. */
export function runPongLoop(host: Pick<PongHost, 'pace'>, timer: TickTimer): () => void {
  const start = timer.now();
  // Starts the match's own clock on the same instant, so both share deadlines.
  host.pace(start);
  const loop = new TickLoop({
    timer,
    // A timer may fire a fraction of a ms early. Pacing to that instant would
    // run no tick now and two next time, so pace to the deadline at least.
    onTick: (t) => host.pace(Math.max(timer.now(), tickDeadline(start, t))),
  });
  loop.start();
  return () => loop.stop();
}
