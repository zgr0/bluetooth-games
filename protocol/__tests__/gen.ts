import { Xorshift32 } from '../../transport/fake/prng';
import { MAX_GAME_DATA, MAX_RELIABLE_DATA, PacketType, PROTOCOL_VERSION } from '../constants';
import type { Packet } from '../codec';

/** Seeded generators for property tests. Edges are over-weighted on purpose. */
export function u16(r: Xorshift32): number {
  return r.chance(0.2) ? (r.chance(0.5) ? 0 : 0xffff) : r.int(0x10000);
}

export function u32v(r: Xorshift32): number {
  return r.chance(0.2) ? (r.chance(0.5) ? 0 : 0xffffffff) : r.nextU32();
}

export function bytes(r: Xorshift32, max: number): Uint8Array {
  const len = r.chance(0.2) ? (r.chance(0.5) ? 0 : max) : r.int(max + 1);
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i++) b[i] = r.int(256);
  return b;
}

const TYPES = Object.values(PacketType);

export function randomPacket(r: Xorshift32): Packet {
  const type = TYPES[r.int(TYPES.length)]!;
  const seq = u16(r);
  const tick = u16(r);
  switch (type) {
    case PacketType.HELLO:
      return { type, seq, tick, version: PROTOCOL_VERSION, roleIntent: r.int(256), nonce: u32v(r) };
    case PacketType.WELCOME:
    case PacketType.READY:
      return { type, seq, tick, seed: u32v(r) };
    case PacketType.REJECT:
      return { type, seq, tick, reason: r.int(256), senderVersion: r.int(256) };
    case PacketType.KEEPALIVE:
      return { type, seq, tick };
    case PacketType.PING:
      return { type, seq, tick, t0: u32v(r) };
    case PacketType.PONG:
      return { type, seq, tick, t0: u32v(r), t1: u32v(r), t2: u32v(r) };
    case PacketType.ACK:
      return { type, seq, tick, ackId: u16(r), ackBits: u16(r) };
    case PacketType.RELIABLE:
      return { type, seq, tick, msgId: u16(r), data: bytes(r, MAX_RELIABLE_DATA) };
    case PacketType.GAME:
      return { type, seq, tick, data: bytes(r, MAX_GAME_DATA) };
  }
}
