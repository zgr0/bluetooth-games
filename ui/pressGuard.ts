/**
 * Android itself still takes two taps for a double tap if the finger comes back
 * 300 ms after it went up. A bit more, for the time until the new screen is drawn.
 */
export const SETTLE_MS = 350;

/**
 * Every screen has its buttons at the bottom, so the second tap of a double tap
 * would press a button of the next screen, unread. This tells which presses to
 * ignore. They are asked about one by one, so no button has to be drawn again
 * to work again.
 */
export class PressGuard {
  private what: string | null = null;
  private since = -Infinity;

  /** What the player sees, as any text that changes with it. Times are any monotonic ms. */
  show(what: string, now: number): void {
    if (what === this.what) return;
    this.what = what;
    this.since = now;
  }

  /** `down`: when the finger came down. If that was before the change, the press was meant for what is gone. */
  allows(down: number): boolean {
    return down - this.since >= SETTLE_MS;
  }
}

/** The one of the app: App tells it what is on screen, Tap asks it. */
export const pressGuard = new PressGuard();
