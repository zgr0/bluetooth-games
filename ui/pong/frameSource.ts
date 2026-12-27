import type { RealtimeController } from '../../framework/match/realtimeController';
import { FIXED_ONE } from '../../framework/fixed';
import { PONG, type PongIntent, type PongState } from '../../games/pong/pong';
import { glide, glideBall, packFrame, readFrame, type PongFrame } from './field';

export type PongPlayer = RealtimeController<PongState, PongIntent>;

/** What the screen draws of one Pong match. Only the drawing is smoothed; the sim keeps the exact positions. */
export class FrameSource {
  private readonly frame: PongFrame = { ballX: 0, ballY: 0, mine: 0, theirs: 0 };
  private ticksSinceFrame = 0;
  /** What was last drawn; null before the first frame. */
  private drawn: PongFrame | null = null;

  constructor(private readonly player: PongPlayer) {}

  /** Once per tick of the player's phone. */
  tick(): void {
    this.ticksSinceFrame++;
  }

  /** The frame to draw now (packFrame). Null before the first round. */
  next(): number | null {
    const { player } = this;
    const now = player.view();
    const remote = player.remoteView();
    const sure = player.confirmedView();
    if (now === null || remote === null || sure === null) return null;
    readFrame(now, remote, player.snapshot().me ?? 0, this.frame);
    return packFrame(this.smooth(now, sure));
  }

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
}

/**
 * The points of the round, by PlayerIndex; `last` itself while they are the same.
 * From confirmed ticks only: a guessed point could be taken back.
 */
export function confirmedPoints(player: PongPlayer, last: readonly [number, number]): readonly [number, number] {
  const sure = player.confirmedView();
  if (sure === null || (sure[PONG.SCORE0] === last[0] && sure[PONG.SCORE1] === last[1])) return last;
  return [sure[PONG.SCORE0]!, sure[PONG.SCORE1]!];
}
