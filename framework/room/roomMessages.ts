import { CODE_ALPHABET, utf8Decode, utf8Encode } from '../../protocol/joinTicket';
import { getU32, putU32 } from '../match/bytes';
import { winsNeeded, type BestOf } from './series';

/**
 * Lobby messages, carried as RELIABLE payloads beside the match messages
 * (framework/match/messages.ts). Binary, big-endian, byte 0 = type. Layouts are
 * part of the wire contract (docs/wire-format.md → Lobby messages): changing one
 * means bumping PROTOCOL_VERSION in the same commit.
 *
 * As in MessageCodec, encoders share one buffer: a returned view is only valid
 * until the next encode (sendReliable copies it).
 */

export const RoomMsgType = {
  ROOM_HELLO: 0x40,
  ROOM_REFUSE: 0x41,
  ROOM_STATUS: 0x42,
  GAME_PICK: 0x43,
  MATCH_OPEN: 0x44,
  MATCH_READY: 0x45,
  SERIES_REMATCH: 0x46,
  ROOM_BYE: 0x47,
  GAME_CHOICE: 0x48,
} as const;

export const RefuseReason = { WRONG_CODE: 1, BUSY: 2, GAME_MISMATCH: 3 } as const;
export type RefuseReasonId = (typeof RefuseReason)[keyof typeof RefuseReason];

export type RoomMsg =
  | {
      readonly type: typeof RoomMsgType.ROOM_HELLO;
      readonly code: string;
      readonly clientId: number;
      readonly powerSave: boolean;
      readonly nickname: string;
    }
  | { readonly type: typeof RoomMsgType.ROOM_REFUSE; readonly reason: RefuseReasonId }
  | { readonly type: typeof RoomMsgType.ROOM_STATUS; readonly powerSave: boolean }
  /** The host's choice, null for none yet, and the length of the series. */
  | { readonly type: typeof RoomMsgType.GAME_PICK; readonly gameId: number | null; readonly bestOf: BestOf }
  | {
      readonly type: typeof RoomMsgType.MATCH_OPEN;
      readonly matchNo: number;
      readonly gameId: number;
      readonly gameVersion: number;
      readonly bestOf: BestOf;
      readonly winsHost: number;
      readonly winsGuest: number;
    }
  | { readonly type: typeof RoomMsgType.MATCH_READY; readonly matchNo: number }
  | { readonly type: typeof RoomMsgType.SERIES_REMATCH; readonly matchNo: number }
  | { readonly type: typeof RoomMsgType.ROOM_BYE }
  /** The guest's choice. */
  | { readonly type: typeof RoomMsgType.GAME_CHOICE; readonly gameId: number };

const NICK_BYTES = 24;
/** ROOM_HELLO up to the nickname: type, code, clientId, flags, nickLen. */
const HELLO_HEAD = 11;
const MAX_MSG = HELLO_HEAD + NICK_BYTES;
const FLAG_POWER_SAVE = 1;
const CODE_LENGTH = 4;
/** In place of a game id: nothing chosen yet. */
const NO_GAME = 0;

/** Lobby and match messages share one channel; the first byte tells them apart. */
export function isRoomMessage(firstByte: number): boolean {
  return firstByte >= RoomMsgType.ROOM_HELLO;
}

/** A nickname fit to send and show: no control characters, at most 24 UTF-8 bytes. */
export function cutNickname(s: string): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  let out = '';
  let bytes = 0;
  // for-of walks code points, so a surrogate pair is never split.
  for (const ch of clean) {
    bytes += utf8Encode(ch).length;
    if (bytes > NICK_BYTES) break;
    out += ch;
  }
  // A cut can end on a space, or on the joiner of a half-kept emoji family.
  return out.replace(/[\s\u200d]+$/, '');
}

const isBestOf = (n: number): n is BestOf => n === 1 || n === 3 || n === 5;

export class RoomCodec {
  private readonly buf = new Uint8Array(MAX_MSG);

  hello(code: string, clientId: number, powerSave: boolean, nickname: string): Uint8Array {
    const b = this.buf;
    const nick = utf8Encode(cutNickname(nickname));
    b[0] = RoomMsgType.ROOM_HELLO;
    for (let i = 0; i < CODE_LENGTH; i++) b[1 + i] = code.charCodeAt(i);
    putU32(b, 5, clientId);
    b[9] = powerSave ? FLAG_POWER_SAVE : 0;
    b[10] = nick.length;
    b.set(nick, HELLO_HEAD);
    return b.subarray(0, HELLO_HEAD + nick.length);
  }

  refuse(reason: RefuseReasonId): Uint8Array {
    return this.put(RoomMsgType.ROOM_REFUSE, reason);
  }

  status(powerSave: boolean): Uint8Array {
    return this.put(RoomMsgType.ROOM_STATUS, powerSave ? FLAG_POWER_SAVE : 0);
  }

  gamePick(gameId: number | null, bestOf: BestOf): Uint8Array {
    return this.put(RoomMsgType.GAME_PICK, gameId ?? NO_GAME, bestOf);
  }

  gameChoice(gameId: number): Uint8Array {
    return this.put(RoomMsgType.GAME_CHOICE, gameId);
  }

  matchOpen(matchNo: number, gameId: number, gameVersion: number, bestOf: BestOf, winsHost: number, winsGuest: number): Uint8Array {
    return this.put(RoomMsgType.MATCH_OPEN, matchNo, gameId, gameVersion, bestOf, winsHost, winsGuest);
  }

  matchReady(matchNo: number): Uint8Array {
    return this.put(RoomMsgType.MATCH_READY, matchNo);
  }

  seriesRematch(matchNo: number): Uint8Array {
    return this.put(RoomMsgType.SERIES_REMATCH, matchNo);
  }

  bye(): Uint8Array {
    return this.put(RoomMsgType.ROOM_BYE);
  }

  private put(...bytes: number[]): Uint8Array {
    this.buf.set(bytes);
    return this.buf.subarray(0, bytes.length);
  }

  /**
   * Decode `bytes[offset .. offset+length)`. Null for an unknown type, a wrong
   * length, too few bytes or an out-of-range field. Never throws. Allocates: lobby traffic is rare.
   */
  decode(bytes: Uint8Array, offset: number, length: number): RoomMsg | null {
    if (length < 1) return null;
    const b = bytes.subarray(offset, offset + length);
    if (b.length !== length) return null;
    switch (b[0]) {
      case RoomMsgType.ROOM_HELLO: {
        if (length < HELLO_HEAD) return null;
        const code = String.fromCharCode(...b.subarray(1, 1 + CODE_LENGTH));
        const flags = b[9]!;
        const nickLen = b[10]!;
        if (nickLen > NICK_BYTES || length !== HELLO_HEAD + nickLen) return null;
        if (flags > FLAG_POWER_SAVE || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) return null;
        return {
          type: RoomMsgType.ROOM_HELLO,
          code,
          clientId: getU32(b, 5),
          powerSave: flags === FLAG_POWER_SAVE,
          // The peer's cleaning is not trusted.
          nickname: cutNickname(utf8Decode(b.subarray(HELLO_HEAD))),
        };
      }
      case RoomMsgType.ROOM_REFUSE: {
        const reason = b[1]!;
        if (length !== 2 || reason < RefuseReason.WRONG_CODE || reason > RefuseReason.GAME_MISMATCH) return null;
        return { type: RoomMsgType.ROOM_REFUSE, reason: reason as RefuseReasonId };
      }
      case RoomMsgType.ROOM_STATUS:
        if (length !== 2 || b[1]! > FLAG_POWER_SAVE) return null;
        return { type: RoomMsgType.ROOM_STATUS, powerSave: b[1] === FLAG_POWER_SAVE };
      case RoomMsgType.GAME_PICK: {
        const bestOf = b[2]!;
        if (length !== 3 || !isBestOf(bestOf)) return null;
        return { type: RoomMsgType.GAME_PICK, gameId: b[1] === NO_GAME ? null : b[1]!, bestOf };
      }
      case RoomMsgType.MATCH_OPEN: {
        const bestOf = b[4]!;
        if (length !== 7 || !isBestOf(bestOf)) return null;
        const winsHost = b[5]!;
        const winsGuest = b[6]!;
        const need = winsNeeded(bestOf);
        if (winsHost > need || winsGuest > need || (winsHost === need && winsGuest === need)) return null;
        return { type: RoomMsgType.MATCH_OPEN, matchNo: b[1]!, gameId: b[2]!, gameVersion: b[3]!, bestOf, winsHost, winsGuest };
      }
      case RoomMsgType.MATCH_READY:
        return length === 2 ? { type: RoomMsgType.MATCH_READY, matchNo: b[1]! } : null;
      case RoomMsgType.SERIES_REMATCH:
        return length === 2 ? { type: RoomMsgType.SERIES_REMATCH, matchNo: b[1]! } : null;
      case RoomMsgType.ROOM_BYE:
        return length === 1 ? { type: RoomMsgType.ROOM_BYE } : null;
      case RoomMsgType.GAME_CHOICE:
        return length === 2 && b[1] !== NO_GAME ? { type: RoomMsgType.GAME_CHOICE, gameId: b[1]! } : null;
      default:
        return null;
    }
  }
}
