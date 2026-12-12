import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import { encodePacket } from '../codec';
import { MAX_FRAME } from '../constants';
import { FrameBuffer, FrameReader } from '../framing';
import { randomPacket } from './gen';

function streamOf(count: number, seed: number): { stream: Uint8Array; frames: number[][] } {
  const r = new Xorshift32(seed);
  const buf = new Uint8Array(MAX_FRAME);
  const frames: number[][] = [];
  for (let i = 0; i < count; i++) frames.push(Array.from(buf.subarray(0, encodePacket(buf, randomPacket(r)))));
  return { stream: Uint8Array.from(frames.flat()), frames };
}

function collector() {
  const got: number[][] = [];
  const reader = new FrameReader((b, len) => got.push(Array.from(b.subarray(0, len))));
  return { got, reader };
}

describe('FrameReader', () => {
  it('reassembles a frame split at every possible byte offset', () => {
    const { stream, frames } = streamOf(1, 3);
    for (let cut = 0; cut <= stream.length; cut++) {
      const { got, reader } = collector();
      expect(reader.feed(stream.subarray(0, cut)).ok).toBe(true);
      expect(reader.buffered()).toBe(cut === stream.length ? 0 : cut);
      expect(reader.feed(stream.subarray(cut)).ok).toBe(true);
      expect(got).toEqual(frames);
    }
  });

  it('splits many frames arriving in one chunk (larger than its buffer)', () => {
    const { stream, frames } = streamOf(200, 4);
    expect(stream.length).toBeGreaterThan(256);
    const { got, reader } = collector();
    expect(reader.feed(stream).ok).toBe(true);
    expect(got).toEqual(frames);
    expect(reader.buffered()).toBe(0);
  });

  it('survives random re-chunking (seeded)', () => {
    for (const seed of [10, 11, 12, 13]) {
      const { stream, frames } = streamOf(300, seed);
      const r = new Xorshift32(seed);
      const { got, reader } = collector();
      let off = 0;
      while (off < stream.length) {
        const n = Math.min(stream.length - off, 1 + r.int(150));
        expect(reader.feed(stream.subarray(off, off + n)).ok).toBe(true);
        off += n;
      }
      expect(got, `seed ${seed}`).toEqual(frames);
    }
  });

  it('a corrupt length byte fails the stream for good until reset', () => {
    const { got, reader } = collector();
    expect(reader.feed(Uint8Array.from([5, 0x10, 0, 0, 0, 0])).ok).toBe(true);
    expect(reader.feed(Uint8Array.from([200, 1, 2]))).toEqual({ ok: false, error: { kind: 'bad_length' } });
    expect(reader.feed(Uint8Array.from([5, 0x10, 0, 0, 0, 0])).ok).toBe(false);
    expect(reader.feed(Uint8Array.from([2])).ok).toBe(false);
    expect(got.length).toBe(1);
    reader.reset();
    expect(reader.feed(Uint8Array.from([5, 0x10, 0, 0, 0, 0])).ok).toBe(true);
    expect(got.length).toBe(2);
  });

  it('rejects a length byte below the header size', () => {
    const { reader } = collector();
    expect(reader.feed(Uint8Array.from([4, 0, 0, 0, 0])).ok).toBe(false);
  });
});

describe('FrameBuffer', () => {
  it('hands out stable precreated views over one buffer', () => {
    const fb = new FrameBuffer();
    expect(fb.view(10)).toBe(fb.view(10));
    expect(fb.view(10).length).toBe(10);
    expect(fb.view(MAX_FRAME).length).toBe(MAX_FRAME);
    fb.bytes[0] = 42;
    expect(fb.view(1)[0]).toBe(42);
  });
});
