import { describe, expect, it } from 'vitest';

import { MAX_RELIABLE_DATA } from '../../protocol/constants';
import { MAX_SECRET_BYTES } from '../gameModule';
import { ByeReason, MessageCodec, MSG_SIZE, MsgType } from '../match/messages';

// Byte layouts pinned here are the wire contract in docs/wire-format.md →
// Framework messages. If one of these fails, the wire format changed:
// bump PROTOCOL_VERSION and update the doc in the same commit.

const c = new MessageCodec();
const arr = (b: Uint8Array) => Array.from(b);
const count = (from: number, n: number) => Uint8Array.from({ length: n }, (_, i) => from + i);

describe('framework match messages', () => {
  it('pins every byte layout', () => {
    expect(arr(c.matchStart(1, 2, 3, 0xa1b2c3d4, 0x05060708))).toEqual([0x01, 1, 2, 3, 0xa1, 0xb2, 0xc3, 0xd4, 5, 6, 7, 8]);
    expect(arr(c.moveReq(7, 0x1234))).toEqual([0x02, 7, 0x12, 0x34]);
    expect(arr(c.commit(9, 0x01020304, 1, 0xbeef, 0xdeadbeef))).toEqual([0x03, 9, 1, 2, 3, 4, 1, 0xbe, 0xef, 0xde, 0xad, 0xbe, 0xef]);
    expect(arr(c.moveNack(4))).toEqual([0x04, 4]);
    expect(arr(c.rematchReq(5))).toEqual([0x05, 5]);
    expect(arr(c.bye(ByeReason.DESYNC))).toEqual([0x06, 2]);
    expect(arr(c.commitment(3, count(0x10, 32)))).toEqual([0x07, 3, ...count(0x10, 32)]);
    expect(arr(c.reveal(4, count(0x40, 16), Uint8Array.of(9, 8, 7)))).toEqual([0x08, 4, ...count(0x40, 16), 9, 8, 7]);
  });

  it('every message fits a RELIABLE payload and sizes match the table', () => {
    for (const size of Object.values(MSG_SIZE)) expect(size).toBeLessThanOrEqual(MAX_RELIABLE_DATA);
    expect(c.matchStart(0, 0, 0, 1, 0).length).toBe(MSG_SIZE[MsgType.MATCH_START]);
    expect(c.moveReq(0, 0).length).toBe(MSG_SIZE[MsgType.MOVE_REQ]);
    expect(c.commit(0, 0, 0, 0, 0).length).toBe(MSG_SIZE[MsgType.COMMIT]);
    expect(c.commitment(0, new Uint8Array(32)).length).toBe(MSG_SIZE[MsgType.COMMITMENT]);
    // The largest secret fills the payload exactly.
    expect(c.reveal(0, new Uint8Array(16), new Uint8Array(MAX_SECRET_BYTES)).length).toBe(MAX_RELIABLE_DATA);
    expect(MSG_SIZE[MsgType.REVEAL]).toBe(MAX_RELIABLE_DATA);
  });

  it('round-trips every field, at any offset', () => {
    const d = new MessageCodec();
    const at = (b: Uint8Array) => {
      const buf = new Uint8Array(b.length + 5);
      buf.set(b, 3);
      expect(d.decode(buf, 3, b.length)).toBe(true);
      return { ...d.msg };
    };
    expect(at(c.matchStart(0xff, 0xfe, 0xfd, 0xffffffff, 0xfffffffe))).toMatchObject({
      type: 1, gameId: 0xff, gameVersion: 0xfe, round: 0xfd, seed: 0xffffffff, startAt: 0xfffffffe,
    });
    expect(at(c.moveReq(0xff, 0xffff))).toMatchObject({ type: 2, round: 0xff, input: 0xffff });
    expect(at(c.commit(1, 0xffffffff, 1, 0xffff, 0x80000000))).toMatchObject({ type: 3, round: 1, tick: 0xffffffff, player: 1, input: 0xffff, hash: 0x80000000 });
    expect(at(c.moveNack(3))).toMatchObject({ type: 4, round: 3 });
    expect(at(c.rematchReq(6))).toMatchObject({ type: 5, round: 6 });
    for (const r of [ByeReason.LEAVE, ByeReason.GAME_MISMATCH, ByeReason.DESYNC]) expect(at(c.bye(r))).toMatchObject({ type: 6, reason: r });
    expect(at(c.commitment(0xff, count(1, 32)))).toMatchObject({ type: 7, round: 0xff, digest: count(1, 32) });
    for (const n of [1, 5, MAX_SECRET_BYTES]) {
      expect(at(c.reveal(8, count(200, 16), count(3, n)))).toMatchObject({ type: 8, round: 8, nonce: count(200, 16), secret: count(3, n) });
    }
  });

  it('rejects unknown types, wrong lengths and out-of-range fields; never throws', () => {
    const d = new MessageCodec();
    const no = (bytes: number[], len = bytes.length) => expect(d.decode(Uint8Array.from(bytes), 0, len)).toBe(false);
    no([]);
    no([0x00]);
    no([0x07, 0]);
    no([0x07, ...new Array<number>(32).fill(0)]); // short digest
    no([0x07, ...new Array<number>(34).fill(0)]);
    no([0x08, ...new Array<number>(17).fill(0)]); // no secret
    no([0x08, ...new Array<number>(18 + MAX_SECRET_BYTES).fill(0)]); // too long
    no([0x09, 0]);
    no([0xff, 0, 0]);
    no([0x01, 1, 1, 0, 0, 0, 0, 1]); // MATCH_START as v2 sent it: no startAt
    no([0x01, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 9]); // long
    no([0x01, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // seed 0
    no([0x02, 0, 0]);
    no([0x03, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]); // player 2
    no([0x04]);
    no([0x05, 0, 0]);
    no([0x06, 3]); // unknown BYE reason
    for (let i = 0; i < 2000; i++) {
      const len = i % 16;
      const b = Uint8Array.from({ length: len }, (_, k) => (i * 31 + k * 7) & 0xff);
      expect(() => d.decode(b, 0, len)).not.toThrow();
    }
  });
});
