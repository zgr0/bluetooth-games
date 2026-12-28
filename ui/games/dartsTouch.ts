import { TICK_HZ } from '../../framework/tickLoop';
import { crosshairAt } from '../../games/darts/aim';
import { encodeLanding, type Point } from '../../games/darts/board';
import type { DartsView } from '../../games/darts/darts';
import { FLIGHT_TICKS, flightAt, type DartInFlight } from '../../games/darts/flight';

/** Without an answer from our own game for this long, it did not take the dart. */
export const REFUSED_MS = 1000;

/** A dart on the screen, and when it was thrown. */
type Dart = { readonly landing: number; readonly at: number } | null;

export type DartsFrame = { readonly cross: Point; readonly mine: DartInFlight | null; readonly theirs: DartInFlight | null };

/**
 * The player's hand: the first touch stops the crosshair sideways, the second one
 * throws. And the darts as they are to be drawn. Knows nothing of React, so that it
 * can be tested; `now` is in ms, positions in Q16.16 mm.
 *
 * What the player sees is what counts: a touch takes what the last frame showed. Our
 * own dart leaves with the touch, before the game has heard of it.
 */
export class DartsTouch {
  private aimSeed = 0;
  /** When the crosshair began to go sideways. */
  private from = 0;
  /** Ticks it has gone sideways, as last shown. */
  private across = 0;
  /** When a touch stopped it sideways, null before. */
  private stopped: number | null = null;
  private cross: Point = { x: 0, y: 0 };

  private canThrow = false;
  /** Of the latest view; -1 before the first. */
  private thrown = -1;
  private mine: Dart = null;
  private theirs: Dart = null;
  /** Our dart that is not in any view yet. `before` is the one it took the place of. */
  private pending: { readonly at: number; readonly before: Dart } | null = null;

  /** Whenever there is a new view. `active` is false while no round is running or the link is down. */
  see(view: DartsView, active: boolean, now: number): void {
    this.canThrow = active && view.isMyTurn;
    if (view.thrown === this.thrown) return;
    const inOrder = this.thrown >= 0 && view.thrown > this.thrown;
    // Not with the friend's dart: whoever follows the crosshair meanwhile would lose it.
    if (!inOrder || view.last === 'mine' || this.pending !== null) {
      this.aimSeed = view.aimSeed;
      this.startOver(now);
    }
    const shown = (dart: Dart, seen: DartsView['mine'], flies: boolean): Dart => {
      if (seen === null) return null;
      if (flies) return { landing: seen.landing, at: now };
      return dart?.landing === seen.landing ? dart : { landing: seen.landing, at: -Infinity };
    };
    const known = this.pending !== null && this.mine?.landing === view.mine?.landing;
    this.mine = shown(this.mine, view.mine, inOrder && view.last === 'mine' && !known);
    this.theirs = shown(this.theirs, view.theirs, inOrder && view.last === 'theirs');
    this.pending = null;
    this.thrown = view.thrown;
  }

  /** For every frame on the screen. */
  frame(now: number): DartsFrame {
    if (this.pending !== null && now - this.pending.at > REFUSED_MS) {
      this.mine = this.pending.before;
      this.pending = null;
      this.startOver(now);
    }
    // While the game has not answered, it stands where the dart went.
    if (this.pending === null) {
      if (this.stopped === null) this.across = ticks(now - this.from);
      this.cross = crosshairAt(this.aimSeed, this.across, this.stopped === null ? 0 : ticks(now - this.stopped));
    }
    return { cross: this.cross, mine: flying(this.mine, now), theirs: flying(this.theirs, now) };
  }

  /**
   * A finger comes down, anywhere. Returns the landing code if that threw the dart,
   * otherwise 0. On the friend's turn it does nothing, or one touch too many would
   * already aim the next dart.
   */
  touch(now: number): number {
    if (!this.canThrow || this.pending !== null) return 0;
    if (this.stopped === null) {
      this.stopped = now;
      return 0;
    }
    const landing = encodeLanding(this.cross.x, this.cross.y);
    this.pending = { at: now, before: this.mine };
    this.mine = { landing, at: now };
    return landing;
  }

  private startOver(now: number): void {
    this.from = now;
    this.stopped = null;
  }
}

function flying(dart: Dart, now: number): DartInFlight | null {
  return dart && flightAt(dart.landing, Math.min(FLIGHT_TICKS, ticks(now - dart.at)));
}

/** Whole ticks. A little more than nothing on top, or a frame of exactly one tick would sometimes be none. */
function ticks(ms: number): number {
  return Math.floor((ms * TICK_HZ) / 1000 + 1e-6);
}
