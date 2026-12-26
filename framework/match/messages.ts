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
} as const;
export type MsgTypeId = (typeof MsgType)[keyof typeof MsgType];

/** Exact total size (type byte included) per type. Anything else is malformed. */
export const MSG_SIZE: Readonly<Record<MsgTypeId, number>> = Object.freeze({
  [MsgType.MATCH_START]: 8,
  [MsgType.MOVE_REQ]: 4,
  [MsgType.COMMIT]: 13,
  [MsgType.MOVE_NACK]: 2,
  [MsgType.REMATCH_REQ]: 2,
  [MsgType.BYE]: 2,
});

export const ByeReason = { LEAVE: 0, GAME_MISMATCH: 1, DESYNC: 2 } as const;
export type ByeReasonId = (typeof ByeReason)[keyof typeof ByeReason];

const MAX_MSG = 13;

/** Decoded fields; one reused object. Only the fields of `type` are meaningful. */
export type DecodedMsg = {
  type: MsgTypeId;
  gameId: number;
  gameVersion: number;
  round: number;
  seed: number;
  tick: number;
  player: 0 | 1;
  input: number;
  hash: number;
  reason: ByeReasonId;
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
    tick: 0,
    player: 0,
    input: 0,
    hash: 0,
    reason: ByeReason.LEAVE,
  };

  constructor() {
    for (let n = 0; n <= MAX_MSG; n++) this.views.push(this.buf.subarray(0, n));
  }

  matchStart(gameId: number, gameVersion: number, round: number, seed: number): Uint8Array {
    const b = this.buf;
    b[0] = MsgType.MATCH_START;
    b[1] = gameId;
    b[2] = gameVersion;
    b[3] = round;
    putU32(b, 4, seed);
    return this.views[8]!;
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
    if (size === undefined || length !== size) return false;
    const m = this.msg;
    const o = offset;
    m.type = type;
    switch (type) {
      case MsgType.MATCH_START:
        m.gameId = bytes[o + 1]!;
        m.gameVersion = bytes[o + 2]!;
        m.round = bytes[o + 3]!;
        m.seed = getU32(bytes, o + 4);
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

function putU16(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 8) & 0xff;
  b[o + 1] = v & 0xff;
}

function putU32(b: Uint8Array, o: number, v: number): void {
  b[o] = v >>> 24;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

function getU16(b: Uint8Array, o: number): number {
  return (b[o]! << 8) | b[o + 1]!;
}

function getU32(b: Uint8Array, o: number): number {
  return ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
}
