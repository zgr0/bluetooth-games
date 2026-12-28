import { MAX_SECRET_BYTES } from '../gameModule';
import { DIGEST_BYTES } from '../sha256';
import { getU16, getU32, putU16, putU32 } from './bytes';

/**
 * The framework's match messages, carried as RELIABLE payloads. Binary,
 * big-endian, byte 0 = type. Layouts are part of the wire contract
 * (docs/wire-format.md → Framework messages): changing one means bumping
 * PROTOCOL_VERSION in the same commit.
 *
 * Encoders write into one preallocated buffer and return a pre-created view
 * of exactly the message's length — nothing is allocated per message. The
 * returned view is only valid until the next encode (sendReliable copies it).
 */

export const MsgType = {
  MATCH_START: 0x01,
  MOVE_REQ: 0x02,
  COMMIT: 0x03,
  MOVE_NACK: 0x04,
  REMATCH_REQ: 0x05,
  BYE: 0x06,
  COMMITMENT: 0x07,
  REVEAL: 0x08,
} as const;
export type MsgTypeId = (typeof MsgType)[keyof typeof MsgType];

export const NONCE_BYTES = 16;
/** REVEAL up to the secret: type, round, nonce. */
export const REVEAL_HEAD = 2 + NONCE_BYTES;

/** Exact total size (type byte included) per type; for REVEAL the largest. Anything else is malformed. */
export const MSG_SIZE: Readonly<Record<MsgTypeId, number>> = Object.freeze({
  [MsgType.MATCH_START]: 12,
  [MsgType.MOVE_REQ]: 4,
  [MsgType.COMMIT]: 13,
  [MsgType.MOVE_NACK]: 2,
  [MsgType.REMATCH_REQ]: 2,
  [MsgType.BYE]: 2,
  [MsgType.COMMITMENT]: 2 + DIGEST_BYTES,
  [MsgType.REVEAL]: REVEAL_HEAD + MAX_SECRET_BYTES,
});

export const ByeReason = { LEAVE: 0, GAME_MISMATCH: 1, DESYNC: 2 } as const;
export type ByeReasonId = (typeof ByeReason)[keyof typeof ByeReason];

const MAX_MSG = REVEAL_HEAD + MAX_SECRET_BYTES;

/** Decoded fields; one reused object. Only the fields of `type` are meaningful. */
export type DecodedMsg = {
  type: MsgTypeId;
  gameId: number;
  gameVersion: number;
  round: number;
  seed: number;
  /** Realtime games: host clock (u32 ms) at tick 0. Turn-based games send 0 and ignore it. */
  startAt: number;
  tick: number;
  player: 0 | 1;
  input: number;
  hash: number;
  reason: ByeReasonId;
  /** These three are reused too: copy what must outlive the call. */
  readonly digest: Uint8Array;
  readonly nonce: Uint8Array;
  /** A view of exactly the secret's length. */
  secret: Uint8Array;
};

export class MessageCodec {
  private readonly buf = new Uint8Array(MAX_MSG);
  private readonly views: Uint8Array[] = [];
  readonly msg: DecodedMsg = {
    type: MsgType.BYE,
    gameId: 0,
    gameVersion: 0,
    round: 0,
    seed: 0,
    startAt: 0,
    tick: 0,
    player: 0,
    input: 0,
    hash: 0,
    reason: ByeReason.LEAVE,
    digest: new Uint8Array(DIGEST_BYTES),
    nonce: new Uint8Array(NONCE_BYTES),
    secret: new Uint8Array(0),
  };

  constructor() {
    for (let n = 0; n <= MAX_MSG; n++) this.views.push(this.buf.subarray(0, n));
  }

  matchStart(gameId: number, gameVersion: number, round: number, seed: number, startAt: number): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.MATCH_START;
    b[1] = gameId;
    b[2] = gameVersion;
    b[3] = round;
    putU32(b, 4, seed);
    putU32(b, 8, startAt);
    return this.views[12]!;
  }

  moveReq(round: number, input: number): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.MOVE_REQ;
    b[1] = round;
    putU16(b, 2, input);
    return this.views[4]!;
  }

  commit(round: number, tick: number, player: 0 | 1, input: number, hash: number): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.COMMIT;
    b[1] = round;
    putU32(b, 2, tick);
    b[6] = player;
    putU16(b, 7, input);
    putU32(b, 9, hash);
    return this.views[13]!;
  }

  moveNack(round: number): Uint8Array {
    return this.short(MsgType.MOVE_NACK, round);
  }

  rematchReq(round: number): Uint8Array {
    return this.short(MsgType.REMATCH_REQ, round);
  }

  bye(reason: ByeReasonId): Uint8Array {
    return this.short(MsgType.BYE, reason);
  }

  commitment(round: number, digest: Uint8Array): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.COMMITMENT;
    b[1] = round;
    b.set(digest, 2);
    return this.views[2 + DIGEST_BYTES]!;
  }

  /** `secret` is 1..MAX_SECRET_BYTES long. */
  reveal(round: number, nonce: Uint8Array, secret: Uint8Array): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.REVEAL;
    b[1] = round;
    b.set(nonce, 2);
    b.set(secret, REVEAL_HEAD);
    return this.views[REVEAL_HEAD + secret.length]!;
  }

  private short(type: MsgTypeId, v: number): Uint8Array {
    this.buf[0] = type;
    this.buf[1] = v;
    return this.views[2]!;
  }

  /**
   * Decode `bytes[offset .. offset+length)` into `this.msg`. False for an
   * unknown type, a wrong length or an out-of-range field. Never throws.
   */
  decode(bytes: Uint8Array, offset: number, length: number): boolean {
    if (length < 1) return false;
    const type = bytes[offset]! as MsgTypeId;
    const size = MSG_SIZE[type];
    if (size === undefined) return false;
    if (type === MsgType.REVEAL ? length <= REVEAL_HEAD || length > size : length !== size) return false;
    const m = this.msg;
    const o = offset;
    m.type = type;
    switch (type) {
      case MsgType.MATCH_START:
        m.gameId = bytes[o + 1]!;
        m.gameVersion = bytes[o + 2]!;
        m.round = bytes[o + 3]!;
        m.seed = getU32(bytes, o + 4);
        m.startAt = getU32(bytes, o + 8);
        return m.seed !== 0;
      case MsgType.MOVE_REQ:
        m.round = bytes[o + 1]!;
        m.input = getU16(bytes, o + 2);
        return true;
      case MsgType.COMMIT: {
        const player = bytes[o + 6]!;
        if (player > 1) return false;
        m.round = bytes[o + 1]!;
        m.tick = getU32(bytes, o + 2);
        m.player = player as 0 | 1;
        m.input = getU16(bytes, o + 7);
        m.hash = getU32(bytes, o + 9);
        return true;
      }
      case MsgType.MOVE_NACK:
      case MsgType.REMATCH_REQ:
        m.round = bytes[o + 1]!;
        return true;
      case MsgType.COMMITMENT:
        m.round = bytes[o + 1]!;
        for (let i = 0; i < DIGEST_BYTES; i++) m.digest[i] = bytes[o + 2 + i]!;
        return true;
      case MsgType.REVEAL:
        m.round = bytes[o + 1]!;
        for (let i = 0; i < NONCE_BYTES; i++) m.nonce[i] = bytes[o + 2 + i]!;
        // Once per round, so a copy costs nothing.
        m.secret = bytes.slice(o + REVEAL_HEAD, o + length);
        return true;
      default: {
        // BYE
        const reason = bytes[o + 1]!;
        if (reason > ByeReason.DESYNC) return false;
        m.reason = reason as ByeReasonId;
        return true;
      }
    }
  }
}
