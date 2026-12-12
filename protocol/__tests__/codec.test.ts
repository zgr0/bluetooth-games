import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import {
  encodeGame,
  encodePacket,
  encodeReliable,
  ENCODE_TOO_LARGE,
  PacketDecoder,
  toPacket,
  type Packet,
} from '../codec';
import { MAGIC_0, MAGIC_1, MAX_FRAME, MAX_GAME_DATA, MAX_RELIABLE_DATA, PacketType, PROTOCOL_VERSION } from '../constants';
import { randomPacket } from './gen';

const SEED = 0xc0dec;

function roundTrip(p: Packet): { len: number; back: Packet } {
  const buf = new Uint8Array(MAX_FRAME);
  const len = encodePacket(buf, p);
  const dec = new PacketDecoder();
  const r = dec.decode(buf, len);
  if (!r.ok) throw new Error(`decode failed: ${r.error.kind} for ${JSON.stringify(p)}`);
  return { len, back: toPacket(r.value) };
}

/** Largest legal instance of each packet type. */
const WORST: Packet[] = [
  { type: PacketType.HELLO, seq: 0xffff, tick: 0xffff, version: PROTOCOL_VERSION, roleIntent: 2, nonce: 0xffffffff },
  { type: PacketType.WELCOME, seq: 1, tick: 1, seed: 0xffffffff },
  { type: PacketType.READY, seq: 1, tick: 1, seed: 1 },
  { type: PacketType.REJECT, seq: 1, tick: 1, reason: 255, senderVersion: 255 },
  { type: PacketType.KEEPALIVE, seq: 1, tick: 1 },
  { type: PacketType.PING, seq: 1, tick: 1, t0: 0xffffffff },
  { type: PacketType.PONG, seq: 1, tick: 1, t0: 1, t1: 2, t2: 3 },
  { type: PacketType.ACK, seq: 1, tick: 1, ackId: 0xffff, ackBits: 0xffff },
  { type: PacketType.RELIABLE, seq: 1, tick: 1, msgId: 0xffff, data: new Uint8Array(MAX_RELIABLE_DATA).fill(0xab) },
  { type: PacketType.GAME, seq: 1, tick: 1, data: new Uint8Array(MAX_GAME_DATA).fill(0xcd) },
];

describe('protocol codec', () => {
  it('round-trips every realtime packet type and keeps each under 100 bytes', () => {
    const r = new Xorshift32(SEED);
    const seen = new Set<number>();
    for (let i = 0; i < 10_000; i++) {
      const p = randomPacket(r);
      seen.add(p.type);
      const { len, back } = roundTrip(p);
      expect(back, `seed ${SEED} sample ${i}`).toEqual(p);
      expect(len).toBeLessThan(100);
    }
    expect(seen.size).toBe(Object.keys(PacketType).length);
  });

  it('worst case of every type is under 100 bytes, and the exact sizes are pinned', () => {
    const sizes = WORST.map((p) => {
      const { len, back } = roundTrip(p);
      expect(back).toEqual(p);
      return [p.type, len];
    });
    expect(Object.fromEntries(sizes)).toEqual({
      [PacketType.HELLO]: 14,
      [PacketType.WELCOME]: 10,
      [PacketType.READY]: 10,
      [PacketType.REJECT]: 8,
      [PacketType.KEEPALIVE]: 6,
      [PacketType.PING]: 10,
      [PacketType.PONG]: 18,
      [PacketType.ACK]: 10,
      [PacketType.RELIABLE]: 99,
      [PacketType.GAME]: 99,
    });
  });

  it('pins the byte layout (big-endian, header [len][type][seq][tick])', () => {
    const buf = new Uint8Array(MAX_FRAME);
    const len = encodePacket(buf, { type: PacketType.PONG, seq: 0x0102, tick: 0x0304, t0: 0x05060708, t1: 0x090a0b0c, t2: 0x0d0e0f10 });
    expect(Array.from(buf.subarray(0, len))).toEqual([
      17, 0x12, 0x01, 0x02, 0x03, 0x04, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
    const h = encodePacket(buf, { type: PacketType.HELLO, seq: 0, tick: 0, version: 1, roleIntent: 2, nonce: 0xa1b2c3d4 });
    expect(Array.from(buf.subarray(0, h))).toEqual([13, 0x01, 0, 0, 0, 0, MAGIC_0, MAGIC_1, 1, 2, 0xa1, 0xb2, 0xc3, 0xd4]);
  });

  it('refuses to encode payloads over budget', () => {
    const buf = new Uint8Array(MAX_FRAME);
    expect(encodeGame(buf, 0, 0, new Uint8Array(MAX_GAME_DATA + 1), MAX_GAME_DATA + 1)).toBe(ENCODE_TOO_LARGE);
    expect(encodeReliable(buf, 0, 0, 0, new Uint8Array(MAX_RELIABLE_DATA + 1), MAX_RELIABLE_DATA + 1)).toBe(ENCODE_TOO_LARGE);
  });
});

describe('protocol decoder rejects malformed frames as values', () => {
  const dec = new PacketDecoder();
  const kind = (bytes: number[], len = bytes.length) => {
    const r = dec.decode(Uint8Array.from(bytes), len);
    return r.ok ? 'ok' : r.error.kind;
  };

  it('length problems', () => {
    expect(kind([], 0)).toBe('bad_length');
    expect(kind([5, 0x10, 0, 0, 0, 0], 7)).toBe('bad_length'); // frameLen beyond buffer
    expect(kind([4, 0x10, 0, 0, 0])).toBe('bad_length'); // len below header
    expect(kind([99, ...new Array<number>(99).fill(0)])).toBe('bad_length'); // len above max
    expect(kind([6, 0x10, 0, 0, 0, 0])).toBe('bad_length'); // len disagrees with frame
  });

  it('unknown type and wrong fixed body sizes', () => {
    expect(kind([5, 0x7f, 0, 0, 0, 0])).toBe('unknown_type');
    expect(kind([6, 0x10, 0, 0, 0, 0, 0])).toBe('bad_body'); // KEEPALIVE with a body
    expect(kind([8, 0x11, 0, 0, 0, 0, 1, 2, 3])).toBe('bad_body'); // PING short
    expect(kind([6, 0x20, 0, 0, 0, 0, 1])).toBe('bad_body'); // RELIABLE without msgId
  });

  it('HELLO: magic, frozen prefix, and current-version body size', () => {
    expect(kind([7, 0x01, 0, 0, 0, 0, MAGIC_0, MAGIC_1])).toBe('bad_body'); // no version byte
    expect(kind([8, 0x01, 0, 0, 0, 0, 0x47, 0x45, 0x54])).toBe('bad_magic'); // "GET"
    expect(kind([8, 0x01, 0, 0, 0, 0, MAGIC_0, 0x00, 1])).toBe('bad_magic');
    expect(kind([8, 0x01, 0, 0, 0, 0, MAGIC_0, MAGIC_1, PROTOCOL_VERSION])).toBe('bad_body');
  });

  it('HELLO from another version decodes just far enough to be refused', () => {
    // A hypothetical v9 HELLO with a longer body we know nothing about.
    const v9 = [20, 0x01, 0, 7, 0, 9, MAGIC_0, MAGIC_1, 9, ...new Array<number>(12).fill(0xee)];
    const r = dec.decode(Uint8Array.from(v9), v9.length);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ type: PacketType.HELLO, seq: 7, tick: 9, version: 9, roleIntent: 0, nonce: 0 });
    // …and a 3-byte HELLO from v0 too.
    expect(kind([8, 0x01, 0, 0, 0, 0, MAGIC_0, MAGIC_1, 0])).toBe('ok');
  });

  it('fuzz: random bytes and every truncated prefix never throw', () => {
    const r = new Xorshift32(SEED + 1);
    const buf = new Uint8Array(128);
    let oks = 0;
    for (let i = 0; i < 10_000; i++) {
      const n = r.int(buf.length + 1);
      for (let j = 0; j < n; j++) buf[j] = r.int(256);
      if (r.chance(0.5) && n > 0) buf[0] = n - 1; // plausible length byte
      const res = dec.decode(buf, n);
      if (res.ok) oks++;
    }
    expect(oks).toBeGreaterThan(0);

    const frame = new Uint8Array(MAX_FRAME);
    for (const p of WORST) {
      const len = encodePacket(frame, p);
      for (let k = 0; k < len; k++) expect(dec.decode(frame, k).ok).toBe(false);
      expect(dec.decode(frame, len).ok).toBe(true);
    }
  });
});
