import { tickDeadline, TickLoop, type TickTimer } from '../../framework/tickLoop';
import type { RealtimeSnapshot } from '../../framework/match/realtimeController';
import { FIXED_ONE } from '../../framework/fixed';
import { PONG, type PongState } from '../../games/pong/pong';
import type { ProfileName } from '../../transport/fake/profiles';
import { HudSampler, type HudSample } from '../hud/hudSampler';
import { TickGaps, type TickGapSample } from '../hud/tickGaps';
import { glide, glideBall, NO_FINGER, packFrame, readFrame, type PongFrame } from '../pong/field';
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
  private readonly frame: PongFrame = { ballX: 0, ballY: 0, mine: 0, theirs: 0 };
  /** Reused: a new one per tick would feed the GC. */
  private readonly intent: { x: number | null } = { x: null };
  private points: readonly [number, number] = [0, 0];
  private disposed = false;
  private ticksSinceFrame = 0;
  /** What was last drawn; null before the first frame. */
  private drawn: PongFrame | null = null;

  constructor(
    private readonly cfg: PongMatchConfig,
    private readonly ports: PongPorts
  ) {
    this.match = createLocalPong({
      profile: cfg.profile,
      seed: cfg.seed,
      onTick: () => {
        this.gaps.tick(ports.now());
        this.ticksSinceFrame++;
      },
      onMetric: (line) => this.everySecond(line),
    });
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

    const now = player.view();
    const remote = player.remoteView();
    const sure = player.confirmedView();
    if (now === null || remote === null || sure === null) return;
    readFrame(now, remote, player.snapshot().me ?? 0, this.frame);
    this.ports.showFrame(packFrame(this.smooth(now, sure)));
    // Points come from confirmed ticks only: a guessed one could be taken back.
    if (sure[PONG.SCORE0] !== this.points[0] || sure[PONG.SCORE1] !== this.points[1]) {
      this.points = [sure[PONG.SCORE0]!, sure[PONG.SCORE1]!];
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

  /** Only the drawing is smoothed; the sim keeps the exact positions. */
  private smooth(now: Readonly<PongState>, sure: Readonly<PongState>): PongFrame {
    const f = this.frame;
    const ticks = this.ticksSinceFrame;
    this.ticksSinceFrame = 0;
    if (this.drawn === null) return (this.drawn = { ...f });
    const d = this.drawn;
    d.mine = f.mine;
    d.theirs = glide(d.theirs, f.theirs, ticks);
    if (now[PONG.SERVE_IN] === 0) {
      glideBall(d, f.ballX, f.ballY, Math.hypot(now[PONG.VX]!, now[PONG.VY]!) / FIXED_ONE, ticks);
    } else if (now[PONG.SCORE0] === sure[PONG.SCORE0] && now[PONG.SCORE1] === sure[PONG.SCORE1]) {
      d.ballX = f.ballX;
      d.ballY = f.ballY;
    }
    // Else the point is still a guess: leave the ball where it went out, rather
    // than have it jump to the centre and perhaps back.
    return d;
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
export function runPongLoop(host: PongHost, timer: TickTimer): () => void {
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
