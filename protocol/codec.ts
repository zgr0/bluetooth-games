import { err, type Result } from '../transport/result';
import {
  BODY,
  FRAME_OVERHEAD,
  MAGIC_0,
  MAGIC_1,
  MAX_GAME_DATA,
  MAX_LEN,
  MAX_RELIABLE_DATA,
  MIN_LEN,
  PacketType,
  PROTOCOL_VERSION,
  type PacketTypeId,
} from './constants';

/**
 * Binary codec for the wire format of PROTOCOL_VERSION. Big-endian throughout.
 *
 * Frame: [len:u8][type:u8][seq:u16][tick:u16][body…], len = bytes after itself.
 *
 * Encoders write a whole frame at offset 0 of a caller-owned buffer and
 * return its length, or ENCODE_TOO_LARGE. They touch bytes directly instead
 * of creating a DataView: the tick loop encodes every 16 ms and must not
 * allocate.
 */

export const ENCODE_TOO_LARGE = -1;

function w16(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 8) & 0xff;
  b[o + 1] = v & 0xff;
}

function w32(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

function r16(b: Uint8Array, o: number): number {
  return (b[o]! << 8) | b[o + 1]!;
}

function r32(b: Uint8Array, o: number): number {
  return ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
}

/** Writes len/type/seq/tick; returns the body offset (6). */
function header(b: Uint8Array, type: PacketTypeId, seq: number, tick: number, bodyLen: number): number {
  b[0] = FRAME_OVERHEAD - 1 + bodyLen;
  b[1] = type;
  w16(b, 2, seq);
  w16(b, 4, tick);
  return FRAME_OVERHEAD;
}

export function encodeHello(b: Uint8Array, seq: number, tick: number, version: number, roleIntent: number, nonce: number): number {
  const o = header(b, PacketType.HELLO, seq, tick, BODY.HELLO);
  b[o] = MAGIC_0;
  b[o + 1] = MAGIC_1;
  b[o + 2] = version;
  b[o + 3] = roleIntent;
  w32(b, o + 4, nonce);
  return o + BODY.HELLO;
}

export function encodeWelcome(b: Uint8Array, seq: number, tick: number, seed: number): number {
  const o = header(b, PacketType.WELCOME, seq, tick, BODY.WELCOME);
  w32(b, o, seed);
  return o + BODY.WELCOME;
}

export function encodeReady(b: Uint8Array, seq: number, tick: number, seed: number): number {
  const o = header(b, PacketType.READY, seq, tick, BODY.READY);
  w32(b, o, seed);
  return o + BODY.READY;
}

export function encodeReject(b: Uint8Array, seq: number, tick: number, reason: number, senderVersion: number): number {
  const o = header(b, PacketType.REJECT, seq, tick, BODY.REJECT);
  b[o] = reason;
  b[o + 1] = senderVersion;
  return o + BODY.REJECT;
}

export function encodeKeepalive(b: Uint8Array, seq: number, tick: number): number {
  return header(b, PacketType.KEEPALIVE, seq, tick, BODY.KEEPALIVE);
}

export function encodePing(b: Uint8Array, seq: number, tick: number, t0: number): number {
  const o = header(b, PacketType.PING, seq, tick, BODY.PING);
  w32(b, o, t0);
  return o + BODY.PING;
}

export function encodePong(b: Uint8Array, seq: number, tick: number, t0: number, t1: number, t2: number): number {
  const o = header(b, PacketType.PONG, seq, tick, BODY.PONG);
  w32(b, o, t0);
  w32(b, o + 4, t1);
  w32(b, o + 8, t2);
  return o + BODY.PONG;
}

export function encodeAck(b: Uint8Array, seq: number, tick: number, ackId: number, ackBits: number): number {
  const o = header(b, PacketType.ACK, seq, tick, BODY.ACK);
  w16(b, o, ackId);
  w16(b, o + 2, ackBits);
  return o + BODY.ACK;
}

export function encodeReliable(b: Uint8Array, seq: number, tick: number, msgId: number, data: Uint8Array, dataLen: number): number {
  if (dataLen > MAX_RELIABLE_DATA) return ENCODE_TOO_LARGE;
  const o = header(b, PacketType.RELIABLE, seq, tick, BODY.RELIABLE_HEADER + dataLen);
  w16(b, o, msgId);
  for (let i = 0; i < dataLen; i++) b[o + 2 + i] = data[i]!;
  return o + BODY.RELIABLE_HEADER + dataLen;
}

export function encodeGame(b: Uint8Array, seq: number, tick: number, data: Uint8Array, dataLen: number): number {
  if (dataLen > MAX_GAME_DATA) return ENCODE_TOO_LARGE;
  const o = header(b, PacketType.GAME, seq, tick, dataLen);
  for (let i = 0; i < dataLen; i++) b[o + i] = data[i]!;
  return o + dataLen;
}

// --- decoding ---------------------------------------------------------------

export type CodecErrorKind = 'bad_length' | 'unknown_type' | 'bad_body' | 'bad_magic';
export type CodecError = { readonly kind: CodecErrorKind };

const E_LENGTH = err<CodecError>({ kind: 'bad_length' });
const E_TYPE = err<CodecError>({ kind: 'unknown_type' });
const E_BODY = err<CodecError>({ kind: 'bad_body' });
const E_MAGIC = err<CodecError>({ kind: 'bad_magic' });

/**
 * Flat, mutable decode target reused for every frame. Only the fields of
 * `type` are meaningful. `bytes[dataOffset … dataOffset+dataLength)` is the
 * RELIABLE/GAME payload — a window into the caller's buffer, valid only until
 * that buffer is next written.
 */
export type DecodedPacket = {
  type: PacketTypeId;
  seq: number;
  tick: number;
  version: number;
  roleIntent: number;
  nonce: number;
  seed: number;
  reason: number;
  senderVersion: number;
  t0: number;
  t1: number;
  t2: number;
  ackId: number;
  ackBits: number;
  msgId: number;
  bytes: Uint8Array;
  dataOffset: number;
  dataLength: number;
};

function emptyPacket(): DecodedPacket {
  return {
    type: PacketType.KEEPALIVE,
    seq: 0,
    tick: 0,
    version: 0,
    roleIntent: 0,
    nonce: 0,
    seed: 0,
    reason: 0,
    senderVersion: 0,
    t0: 0,
    t1: 0,
    t2: 0,
    ackId: 0,
    ackBits: 0,
    msgId: 0,
    bytes: new Uint8Array(0),
    dataOffset: 0,
    dataLength: 0,
  };
}

/** Body size each fixed-size type must have. -1 = variable. */
const FIXED_BODY: Readonly<Record<number, number>> = {
  [PacketType.WELCOME]: BODY.WELCOME,
  [PacketType.READY]: BODY.READY,
  [PacketType.REJECT]: BODY.REJECT,
  [PacketType.KEEPALIVE]: BODY.KEEPALIVE,
  [PacketType.PING]: BODY.PING,
  [PacketType.PONG]: BODY.PONG,
  [PacketType.ACK]: BODY.ACK,
};

/**
 * Decodes one frame starting at offset 0 of `b` with total length `frameLen`
 * (length byte included). Never throws: anything malformed comes back as an
 * error value, because a corrupt frame from a peer must not crash the app.
 */
export class PacketDecoder {
  readonly packet: DecodedPacket = emptyPacket();
  private readonly okResult: Result<DecodedPacket, CodecError> = { ok: true, value: this.packet };

  decode(b: Uint8Array, frameLen: number): Result<DecodedPacket, CodecError> {
    if (frameLen > b.length || frameLen < 1) return E_LENGTH;
    const len = b[0]!;
    if (len < MIN_LEN || len > MAX_LEN || len !== frameLen - 1) return E_LENGTH;
    const p = this.packet;
    const type = b[1]!;
    const o = FRAME_OVERHEAD;
    const body = frameLen - o;
    p.seq = r16(b, 2);
    p.tick = r16(b, 4);
    p.bytes = b;

    const fixed = FIXED_BODY[type];
    if (fixed !== undefined && body !== fixed) return E_BODY;

    switch (type) {
      case PacketType.HELLO:
        // Only magic + version are frozen across versions; the rest of the
        // body is ours only if the version matches. A peer on another
        // version still decodes far enough to be refused with a reason.
        if (body < BODY.HELLO_FROZEN) return E_BODY;
        if (b[o] !== MAGIC_0 || b[o + 1] !== MAGIC_1) return E_MAGIC;
        p.version = b[o + 2]!;
        p.roleIntent = 0;
        p.nonce = 0;
        if (p.version === PROTOCOL_VERSION) {
          if (body !== BODY.HELLO) return E_BODY;
          p.roleIntent = b[o + 3]!;
          p.nonce = r32(b, o + 4);
        }
        break;
      case PacketType.WELCOME:
      case PacketType.READY:
        p.seed = r32(b, o);
        break;
      case PacketType.REJECT:
        p.reason = b[o]!;
        p.senderVersion = b[o + 1]!;
        break;
      case PacketType.KEEPALIVE:
        break;
      case PacketType.PING:
        p.t0 = r32(b, o);
        break;
      case PacketType.PONG:
        p.t0 = r32(b, o);
        p.t1 = r32(b, o + 4);
        p.t2 = r32(b, o + 8);
        break;
      case PacketType.ACK:
        p.ackId = r16(b, o);
        p.ackBits = r16(b, o + 2);
        break;
      case PacketType.RELIABLE:
        if (body < BODY.RELIABLE_HEADER) return E_BODY;
        p.msgId = r16(b, o);
        p.dataOffset = o + BODY.RELIABLE_HEADER;
        p.dataLength = body - BODY.RELIABLE_HEADER;
        break;
      case PacketType.GAME:
        p.dataOffset = o;
        p.dataLength = body;
        break;
      default:
        return E_TYPE;
    }
    p.type = type;
    return this.okResult;
  }
}

// --- value form (tests, handshake, docs) ------------------------------------

/** Immutable, allocation-happy view of a packet. Not for the tick loop. */
export type Packet =
  | { type: typeof PacketType.HELLO; seq: number; tick: number; version: number; roleIntent: number; nonce: number }
  | { type: typeof PacketType.WELCOME; seq: number; tick: number; seed: number }
  | { type: typeof PacketType.READY; seq: number; tick: number; seed: number }
  | { type: typeof PacketType.REJECT; seq: number; tick: number; reason: number; senderVersion: number }
  | { type: typeof PacketType.KEEPALIVE; seq: number; tick: number }
  | { type: typeof PacketType.PING; seq: number; tick: number; t0: number }
  | { type: typeof PacketType.PONG; seq: number; tick: number; t0: number; t1: number; t2: number }
  | { type: typeof PacketType.ACK; seq: number; tick: number; ackId: number; ackBits: number }
  | { type: typeof PacketType.RELIABLE; seq: number; tick: number; msgId: number; data: Uint8Array }
  | { type: typeof PacketType.GAME; seq: number; tick: number; data: Uint8Array };

export function encodePacket(b: Uint8Array, p: Packet): number {
  switch (p.type) {
    case PacketType.HELLO:
      return encodeHello(b, p.seq, p.tick, p.version, p.roleIntent, p.nonce);
    case PacketType.WELCOME:
      return encodeWelcome(b, p.seq, p.tick, p.seed);
    case PacketType.READY:
      return encodeReady(b, p.seq, p.tick, p.seed);
    case PacketType.REJECT:
      return encodeReject(b, p.seq, p.tick, p.reason, p.senderVersion);
    case PacketType.KEEPALIVE:
      return encodeKeepalive(b, p.seq, p.tick);
    case PacketType.PING:
      return encodePing(b, p.seq, p.tick, p.t0);
    case PacketType.PONG:
      return encodePong(b, p.seq, p.tick, p.t0, p.t1, p.t2);
    case PacketType.ACK:
      return encodeAck(b, p.seq, p.tick, p.ackId, p.ackBits);
    case PacketType.RELIABLE:
      return encodeReliable(b, p.seq, p.tick, p.msgId, p.data, p.data.length);
    case PacketType.GAME:
      return encodeGame(b, p.seq, p.tick, p.data, p.data.length);
  }
}

/** Copy the decoded scratch packet out into a value. */
export function toPacket(d: DecodedPacket): Packet {
  const { seq, tick } = d;
  switch (d.type) {
    case PacketType.HELLO:
      return { type: d.type, seq, tick, version: d.version, roleIntent: d.roleIntent, nonce: d.nonce };
    case PacketType.WELCOME:
    case PacketType.READY:
      return { type: d.type, seq, tick, seed: d.seed };
    case PacketType.REJECT:
      return { type: d.type, seq, tick, reason: d.reason, senderVersion: d.senderVersion };
    case PacketType.KEEPALIVE:
      return { type: d.type, seq, tick };
    case PacketType.PING:
      return { type: d.type, seq, tick, t0: d.t0 };
    case PacketType.PONG:
      return { type: d.type, seq, tick, t0: d.t0, t1: d.t1, t2: d.t2 };
    case PacketType.ACK:
      return { type: d.type, seq, tick, ackId: d.ackId, ackBits: d.ackBits };
    case PacketType.RELIABLE:
      return { type: d.type, seq, tick, msgId: d.msgId, data: d.bytes.slice(d.dataOffset, d.dataOffset + d.dataLength) };
    case PacketType.GAME:
      return { type: d.type, seq, tick, data: d.bytes.slice(d.dataOffset, d.dataOffset + d.dataLength) };
  }
}
