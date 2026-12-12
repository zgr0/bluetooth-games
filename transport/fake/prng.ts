/**
 * xorshift32 for FakeTransport and test generators. transport/ cannot import
 * from framework/, so this is a separate copy from the sim PRNG; it never
 * touches game state.
 */
export class Xorshift32 {
  private s: number;

  constructor(seed: number) {
    // xorshift32 has a fixed point at 0 — a zero seed would emit 0 forever.
    this.s = seed >>> 0 || 0x9e3779b9;
  }

  /** Uniform u32. */
  nextU32(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s;
  }

  /** Uniform integer in [0, n). n must be ≥ 1. Modulo bias is irrelevant at test scale. */
  int(n: number): number {
    return this.nextU32() % n;
  }

  /** Uniform integer in [lo, hi] inclusive. */
  range(lo: number, hi: number): number {
    return lo + this.int(hi - lo + 1);
  }

  /** True with probability `p` (resolution 1e-6). */
  chance(p: number): boolean {
    return this.int(1_000_000) < Math.round(p * 1_000_000);
  }
}

/** Derive an independent sub-seed (splitmix-style integer hash). */
export function deriveSeed(seed: number, stream: number): number {
  let z = (seed ^ Math.imul(stream + 1, 0x9e3779b9)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}
