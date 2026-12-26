import { describe, expect, it } from 'vitest';

import { fnv1a32, hashState } from '../hash';
import { seedForRound } from '../seed';
import { rngInt, xorshift32 } from '../xorshift32';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('fnv1a32', () => {
  it('matches the published FNV-1a 32-bit vectors', () => {
    for (const [s, h] of [
      ['', 0x811c9dc5],
      ['a', 0xe40c292c],
      ['foobar', 0xbf9cf968],
    ] as const) {
      expect(fnv1a32(bytes(s), s.length)).toBe(h);
    }
  });

  it('hashes only the first len bytes', () => {
    expect(fnv1a32(bytes('foobarXYZ'), 6)).toBe(0xbf9cf968);
  });

  it('hashState hashes exactly what serialize wrote', () => {
    const m = { serialize: (_: number, out: Uint8Array) => (out.set(bytes('foobar')), 6) };
    expect(hashState(m, 0, new Uint8Array(16))).toBe(0xbf9cf968);
  });
});

describe('xorshift32', () => {
  it('matches the reference sequence and never sticks at 0', () => {
    expect(xorshift32(1)).toBe(270369);
    expect(xorshift32(270369)).toBe(67634689);
    expect(xorshift32(0)).not.toBe(0);
    let s = 1;
    for (let i = 0; i < 10_000; i++) {
      s = xorshift32(s);
      expect(s).not.toBe(0);
      expect(s).toBe(s >>> 0);
    }
    expect(rngInt(0xffffffff, 9)).toBe(0xffffffff % 9);
  });
});

describe('seedForRound', () => {
  it('is a pure function, never 0, distinct per round', () => {
    const seen = new Set<number>();
    for (let r = 0; r < 256; r++) {
      const s = seedForRound(0xdeadbeef, r);
      expect(s).toBe(seedForRound(0xdeadbeef, r));
      expect(s).not.toBe(0);
      seen.add(s);
    }
    expect(seen.size).toBe(256);
    expect(seedForRound(1, 0)).not.toBe(seedForRound(2, 0));
  });
});
