import { describe, expect, it } from 'vitest';

import { MAX_RELIABLE_DATA } from '../../protocol/constants';
import { utf8Encode } from '../../protocol/joinTicket';
import { Xorshift32 } from '../../transport/fake/prng';
import { MsgType } from '../match/messages';
import { cutNickname, isRoomMessage, RefuseReason, RoomCodec, RoomMsgType } from '../room/roomMessages';

// Byte layouts pinned here are the wire contract in docs/wire-format.md →
// Lobby messages. If one of these fails, the wire format changed:
// bump PROTOCOL_VERSION and update the doc in the same commit.

const c = new RoomCodec();
const arr = (b: Uint8Array) => Array.from(b);
const decode = (bytes: number[]) => c.decode(Uint8Array.from(bytes), 0, bytes.length);

/** A ROOM_HELLO built by hand, for bytes our encoder would never write. */
const hello = (nick: number[], { code = 'K7QM', flags = 0, nickLen = nick.length } = {}) => [
  0x40, ...[...code].map((ch) => ch.charCodeAt(0)), 0, 0, 0, 1, flags, nickLen, ...nick,
];

describe('lobby messages', () => {
  it('pins every byte layout', () => {
    expect(arr(c.hello('K7QM', 0xa1b2c3d4, true, 'Aş'))).toEqual(
      [0x40, 0x4b, 0x37, 0x51, 0x4d, 0xa1, 0xb2, 0xc3, 0xd4, 1, 3, 0x41, 0xc5, 0x9f],
    );
    expect(arr(c.refuse(RefuseReason.GAME_MISMATCH))).toEqual([0x41, 3]);
    expect(arr(c.status(true))).toEqual([0x42, 1]);
    expect(arr(c.status(false))).toEqual([0x42, 0]);
    expect(arr(c.gamePick(2, 5))).toEqual([0x43, 2, 5]);
    expect(arr(c.gamePick(null, 3))).toEqual([0x43, 0, 3]);
    expect(arr(c.matchOpen(9, 2, 7, 5, 3, 1))).toEqual([0x44, 9, 2, 7, 5, 3, 1]);
    expect(arr(c.matchReady(9))).toEqual([0x45, 9]);
    expect(arr(c.seriesRematch(8))).toEqual([0x46, 8]);
    expect(arr(c.bye())).toEqual([0x47]);
    expect(arr(c.gameChoice(2))).toEqual([0x48, 2]);
  });

  it('round-trips every type, at any offset', () => {
    const d = new RoomCodec();
    const at = (b: Uint8Array) => {
      const buf = new Uint8Array(b.length + 5);
      buf.set(b, 3);
      return d.decode(buf, 3, b.length);
    };
    expect(at(c.hello('ZZ99', 0xffffffff, false, 'Işıl 🎮'))).toEqual(
      { type: RoomMsgType.ROOM_HELLO, code: 'ZZ99', clientId: 0xffffffff, powerSave: false, nickname: 'Işıl 🎮' },
    );
    expect(at(c.hello('ABCD', 0, true, ''))).toEqual(
      { type: RoomMsgType.ROOM_HELLO, code: 'ABCD', clientId: 0, powerSave: true, nickname: '' },
    );
    for (const reason of Object.values(RefuseReason)) {
      expect(at(c.refuse(reason))).toEqual({ type: RoomMsgType.ROOM_REFUSE, reason });
    }
    expect(at(c.status(true))).toEqual({ type: RoomMsgType.ROOM_STATUS, powerSave: true });
    expect(at(c.gamePick(0xff, 1))).toEqual({ type: RoomMsgType.GAME_PICK, gameId: 0xff, bestOf: 1 });
    expect(at(c.gamePick(null, 5))).toEqual({ type: RoomMsgType.GAME_PICK, gameId: null, bestOf: 5 });
    expect(at(c.gameChoice(0xff))).toEqual({ type: RoomMsgType.GAME_CHOICE, gameId: 0xff });
    expect(at(c.matchOpen(0xff, 0xfe, 0xfd, 3, 1, 2))).toEqual(
      { type: RoomMsgType.MATCH_OPEN, matchNo: 0xff, gameId: 0xfe, gameVersion: 0xfd, bestOf: 3, winsHost: 1, winsGuest: 2 },
    );
    expect(at(c.matchReady(0xff))).toEqual({ type: RoomMsgType.MATCH_READY, matchNo: 0xff });
    expect(at(c.seriesRematch(4))).toEqual({ type: RoomMsgType.SERIES_REMATCH, matchNo: 4 });
    expect(at(c.bye())).toEqual({ type: RoomMsgType.ROOM_BYE });
  });

  it('every message fits a RELIABLE payload and is told apart from match messages', () => {
    const longest = c.hello('ABCD', 1, false, 'a'.repeat(100));
    expect(longest.length).toBe(35);
    expect(longest.length).toBeLessThanOrEqual(MAX_RELIABLE_DATA);
    for (const type of Object.values(RoomMsgType)) expect(isRoomMessage(type)).toBe(true);
    for (const type of Object.values(MsgType)) expect(isRoomMessage(type)).toBe(false);
    expect(isRoomMessage(0x3f)).toBe(false);
  });

  it('refuses unknown types and wrong lengths', () => {
    expect(decode([])).toBeNull();
    expect(decode([0x49])).toBeNull();
    expect(decode([0x01, 0])).toBeNull();
    for (const good of [[0x41, 1], [0x42, 0], [0x43, 1, 3], [0x44, 1, 1, 1, 3, 0, 0], [0x45, 1], [0x46, 1], [0x47], [0x48, 1], hello([0x61])]) {
      expect(decode(good)).not.toBeNull();
      expect(decode([...good, 0])).toBeNull();
      expect(decode(good.slice(0, -1))).toBeNull();
    }
  });

  it('refuses a length that runs past the end of the buffer', () => {
    for (const good of [[0x41, 1], [0x45, 1], [0x46, 1], [0x48, 1], hello([0x61])]) {
      const cut = Uint8Array.from(good.slice(0, -1));
      expect(c.decode(cut, 0, good.length)).toBeNull();
      expect(c.decode(Uint8Array.from([0, ...good]), 2, good.length)).toBeNull();
    }
  });

  it('never throws on random bytes', () => {
    const rng = new Xorshift32(7);
    let accepted = 0;
    for (let i = 0; i < 5000; i++) {
      const bytes = Uint8Array.from({ length: rng.range(0, 40) }, () => rng.nextU32() & 0xff);
      // Mostly real types, or nearly everything would stop at the first byte.
      if (bytes.length > 0 && i % 8 !== 0) bytes[0] = rng.range(0x40, 0x49);
      if (bytes.length > 11 && i % 2 === 0) bytes.set([0x41, 0x42, 0x43, 0x44, 1, 2, 3, 4, 0, bytes.length - 11], 1);
      const offset = rng.range(0, 3);
      const length = i % 3 === 0 ? rng.range(0, 45) : Math.max(0, bytes.length - offset);
      expect(() => {
        if (c.decode(bytes, i % 2 === 0 ? 0 : offset, i % 2 === 0 ? bytes.length : length)) accepted++;
      }).not.toThrow();
    }
    expect(accepted).toBeGreaterThan(100); // the bytes got past the first checks
  });

  it('refuses out-of-range fields', () => {
    expect(decode([0x41, 0])).toBeNull();
    expect(decode([0x41, 4])).toBeNull();
    expect(decode([0x42, 2])).toBeNull();
    expect(decode([0x43, 1, 2])).toBeNull();
    expect(decode([0x48, 0])).toBeNull(); // a choice that is none
    expect(decode([0x44, 1, 1, 1, 7, 0, 0])).toBeNull();
    expect(decode(hello([], { flags: 2 }))).toBeNull();
    expect(decode(hello(new Array<number>(25).fill(0x61)))).toBeNull();
    expect(decode(hello([0x61], { nickLen: 2 }))).toBeNull();
    for (const code of ['K7Q0', 'k7qm', 'IOIO']) expect(decode(hello([], { code }))).toBeNull();
  });

  it('refuses win counts that best of N cannot produce', () => {
    const open = (bestOf: number, host: number, guest: number) => decode([0x44, 1, 1, 1, bestOf, host, guest]);
    for (const [bestOf, need] of [[1, 1], [3, 2], [5, 3]] as const) {
      expect(open(bestOf, need, need - 1)).not.toBeNull();
      expect(open(bestOf, need - 1, need)).not.toBeNull();
      expect(open(bestOf, need + 1, 0)).toBeNull();
      expect(open(bestOf, 0, need + 1)).toBeNull();
      expect(open(bestOf, need, need)).toBeNull();
    }
  });

  it('cleans a received nickname instead of refusing it', () => {
    const nickname = (bytes: number[]) => {
      const m = decode(hello(bytes));
      return m?.type === RoomMsgType.ROOM_HELLO ? m.nickname : null;
    };
    expect(nickname([0x20, 0x61, 0x0a, 0x62, 0x7f, 0x20])).toBe('ab');
    expect(nickname([0x61, 0xff, 0x62])).toBe('a\ufffdb');
    // U+FFFD is 3 bytes, so bad input can outgrow the limit and is cut again.
    expect(nickname(new Array<number>(24).fill(0xff))).toBe('\ufffd'.repeat(8));
  });
});

describe('cutNickname', () => {
  it('trims and cuts between characters', () => {
    expect(cutNickname('  Işıl  ')).toBe('Işıl');
    expect(utf8Encode(cutNickname('ğ'.repeat(20))).length).toBe(24);
    expect(cutNickname('🎮'.repeat(7))).toBe('🎮'.repeat(6));
    expect(cutNickname('a'.repeat(23) + 'ş')).toBe('a'.repeat(23));
  });

  it('stops at the first character that does not fit', () => {
    expect(cutNickname('a'.repeat(23) + 'şb')).toBe('a'.repeat(23));
  });

  it('leaves no space or zero-width joiner at the end of a cut', () => {
    expect(cutNickname('a'.repeat(23) + ' b')).toBe('a'.repeat(23));
    // 17 + man (4) + joiner (3) is exactly 24, so the woman is what gets cut.
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}';
    expect(cutNickname('a'.repeat(17) + family)).toBe('a'.repeat(17) + '\u{1f468}');
  });

  it('removes control characters before trimming', () => {
    expect(cutNickname('\u0000 A\tli\u001f \u007f')).toBe('Ali');
  });
});
