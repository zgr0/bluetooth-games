/**
 * Seed for round `round` of a match, from the seed the handshake agreed on.
 * Both peers derive it independently; the host also sends it in MATCH_START
 * so a disagreement is caught before the first move rather than as a desync.
 *
 * splitmix-style integer finalizer. Never 0 (xorshift32 is stuck at 0).
 */
export function seedForRound(baseSeed: number, round: number): number {
  let z = (baseSeed ^ Math.imul((round & 0xff) + 1, 0x9e3779b9)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  return z || 1;
}
