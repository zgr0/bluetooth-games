import { describe, expect, it } from 'vitest';

import { MAX_RELIABLE_DATA } from '../../protocol/constants';
import { ByeReason, MessageCodec, MSG_SIZE, MsgType } from '../match/messages';

// Byte layouts pinned here are the wire contract in docs/wire-format.md →
// Framework messages. If one of these fails, the wire format changed:
// bump PROTOCOL_VERSION and update the doc in the same commit.

const c = new MessageCodec();
const arr = (b: Uint8Array) => Array.from(b);

describe('framework match messages', () => {
  it('pins every byte layout', () => {
    expect(arr(c.matchStart(1, 2, 3, 0xa1b2c3d4, 0x05060708))).toEqual([0x01, 1, 2, 3, 0xa1, 0xb2, 0xc3, 0xd4, 5, 6, 7, 8]);
    expect(arr(c.moveReq(7, 0x1234))).toEqual([0x02, 7, 0x12, 0x34]);
    expect(arr(c.commit(9, 0x01020304, 1, 0xbeef, 0xdeadbeef))).toEqual([0x03, 9, 1, 2, 3, 4, 1, 0xbe, 0xef, 0xde, 0xad, 0xbe, 0xef]);
    expect(arr(c.moveNack(4))).toEqual([0x04, 4]);
    expect(arr(c.rematchReq(5))).toEqual([0x05, 5]);
    expect(arr(c.bye(ByeReason.DESYNC))).toEqual([0x06, 2]);
  });

  it('every message fits a RELIABLE payload and sizes match the table', () => {
    for (const size of Object.values(MSG_SIZE)) expect(size).toBeLessThanOrEqual(MAX_RELIABLE_DATA);
    expect(c.matchStart(0, 0, 0, 1, 0).length).toBe(MSG_SIZE[MsgType.MATCH_START]);
    expect(c.moveReq(0, 0).length).toBe(MSG_SIZE[MsgType.MOVE_REQ]);
    expect(c.commit(0, 0, 0, 0, 0).length).toBe(MSG_SIZE[MsgType.COMMIT]);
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
  });

  it('rejects unknown types, wrong lengths and out-of-range fields; never throws', () => {
    const d = new MessageCodec();
    const no = (bytes: number[], len = bytes.length) => expect(d.decode(Uint8Array.from(bytes), 0, len)).toBe(false);
    no([]);
    no([0x00]);
    no([0x07, 0]);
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
