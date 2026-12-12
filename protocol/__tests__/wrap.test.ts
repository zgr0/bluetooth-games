import { describe, expect, it } from 'vitest';

import { seqDiff, seqNewer, u32, u32Diff, unwrapTick } from '../wrap';

describe('u16 wrapping', () => {
  it('seqNewer is wrap-aware across 65535 → 0', () => {
    expect(seqNewer(0, 65535)).toBe(true);
    expect(seqNewer(65535, 0)).toBe(false);
    expect(seqNewer(5, 3)).toBe(true);
    expect(seqNewer(3, 3)).toBe(false);
    expect(seqNewer(100, 65500)).toBe(true);
  });

  it('seqDiff is signed within half the space', () => {
    expect(seqDiff(0, 65535)).toBe(1);
    expect(seqDiff(65535, 0)).toBe(-1);
    expect(seqDiff(0x8000, 0)).toBe(-0x8000);
    expect(seqDiff(0x7fff, 0)).toBe(0x7fff);
  });

  it('unwrapTick picks the full tick nearest the reference, across the wrap', () => {
    expect(unwrapTick(65530, 65540)).toBe(65530);
    expect(unwrapTick(4, 65530)).toBe(65540);
    expect(unwrapTick(10, 10)).toBe(10);
    expect(unwrapTick(100, 3 * 65536 + 90)).toBe(3 * 65536 + 100);
    expect(unwrapTick(65535, 3 * 65536 + 2)).toBe(3 * 65536 - 1);
  });
});

describe('u32 timestamps', () => {
  it('truncates and diffs across 2^32', () => {
    expect(u32(-1)).toBe(0xffffffff);
    expect(u32(2 ** 32 + 5)).toBe(5);
    expect(u32Diff(5, 0xfffffffb)).toBe(10);
    expect(u32Diff(0xfffffffb, 5)).toBe(-10);
  });
});
