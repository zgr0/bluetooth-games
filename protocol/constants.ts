/**
 * Wire protocol constants. Any change to what the encoder writes must bump
 * PROTOCOL_VERSION and update docs/wire-format.md in the same commit.
 *
 * v2: the framework's match messages (inside RELIABLE payloads) became part
 * of the wire contract. The codec is unchanged, but a v1 build would connect
 * and then never answer MATCH_START — a half-connect — so it must be refused
 * at the handshake instead.
 *
 * v3: realtime games. MATCH_START carries the shared start time, and GAME
 * payloads have a defined layout (framework/match/inputPacket.ts).
 *
 * v4: lobby messages (nickname, game choice, series) inside RELIABLE payloads
 * (framework/room/roomMessages.ts). A v3 build would connect and never answer
 * ROOM_HELLO.
 *
 * v5: games with secrets. Match messages COMMITMENT and REVEAL
 * (framework/match/messages.ts). A v4 build would end the room over the first one.
 *
 * v6: both players choose the game. The guest says its choice in GAME_CHOICE, and
 * GAME_PICK can say that the host has none yet (framework/room/roomMessages.ts).
 * A v5 host would end the room over the first GAME_CHOICE.
 */
export const PROTOCOL_VERSION = 6;

/** 'B','T' — lets a HELLO from a non-peer be told apart from a version mismatch. */
export const MAGIC_0 = 0x42;
export const MAGIC_1 = 0x54;

/** Length prefix (1) + header [type:1][seq:2][tick:2]. */
export const LEN_PREFIX = 1;
export const HEADER_SIZE = 5;
export const FRAME_OVERHEAD = LEN_PREFIX + HEADER_SIZE;
/** Hard budget: every frame on the wire is under 100 bytes. */
export const MAX_FRAME = 99;
export const MAX_BODY = MAX_FRAME - FRAME_OVERHEAD; // 93
/** Valid values of the length byte (bytes after itself). */
export const MIN_LEN = HEADER_SIZE;
export const MAX_LEN = MAX_FRAME - LEN_PREFIX; // 98

export const PacketType = {
  HELLO: 0x01,
  WELCOME: 0x02,
  READY: 0x03,
  REJECT: 0x04,
  KEEPALIVE: 0x10,
  PING: 0x11,
  PONG: 0x12,
  ACK: 0x13,
  RELIABLE: 0x20,
  GAME: 0x30,
} as const;
export type PacketTypeId = (typeof PacketType)[keyof typeof PacketType];

export const RoleIntent = { ANY: 0, HOST: 1, GUEST: 2 } as const;
export type RoleIntentId = (typeof RoleIntent)[keyof typeof RoleIntent];

export const RejectReason = {
  VERSION: 1,
  ROLE_CONFLICT: 2,
  SEED_MISMATCH: 3,
} as const;
export type RejectReasonId = (typeof RejectReason)[keyof typeof RejectReason];

/** Fixed body sizes. RELIABLE and GAME are variable; HELLO is fixed for *this* version only. */
export const BODY = {
  HELLO: 8,
  HELLO_FROZEN: 3, // magic(2) + version(1): readable from any version
  WELCOME: 4,
  READY: 4,
  REJECT: 2,
  KEEPALIVE: 0,
  PING: 4,
  PONG: 12,
  ACK: 4,
  RELIABLE_HEADER: 2,
} as const;

export const MAX_RELIABLE_DATA = MAX_BODY - BODY.RELIABLE_HEADER; // 91
export const MAX_GAME_DATA = MAX_BODY; // 93
