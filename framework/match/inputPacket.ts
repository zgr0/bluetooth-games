import { MAX_GAME_DATA } from '../../protocol/constants';
import { FrameBuffer } from '../../protocol/framing';
import { getU16, getU32, putU16, putU32 } from './bytes';

/**
 * The GAME payload of a realtime round: every input the peer has not
 * acknowledged yet, plus what keeps the two sims together. The layout is part
 * of the wire contract (docs/wire-format.md → Realtime inputs): changing it
 * means bumping PROTOCOL_VERSION in the same commit.
 *
 * GAME frames are never retransmitted, may be displaced by PING/PONG and are
 * dropped when they arrive out of order. Resending ALL unacknowledged inputs
 * every tick is what makes any single frame expendable.
 */

/** Bytes before the first input. */
export const INPUT_HEADER = 16;
/** Most inputs one packet can carry. The realtime loop never needs more than 24. */
export const MAX_INPUTS = Math.floor((MAX_GAME_DATA - INPUT_HEADER) / 2);

const FLAG_WANTS_DELAY = 1;
const FLAG_HAS_HASH = 2;
const KNOWN_FLAGS = FLAG_WANTS_DELAY | FLAG_HAS_HASH;

/** Ticks are the low 16 bits; the receiver unwraps them. */
export type InputPacket = {
  round: number;
  /** Sender hit its prediction limit and asks both sides for input delay. */
  wantsDelay: boolean;
  /** Next tick the sender will simulate. */
  simTick: number;
  /** Ticks the sender believes it is ahead of us (latency included). */
  advantage: number;
  /** First of OUR ticks the sender lacks: acknowledges everything before it. */
  need: number;
  /** Tick of inputs[0]. */
  first: number;
  count: number;
  /** State hash after `hashTick` confirmed ticks. */
  hasHash: boolean;
  hashTick: number;
  hash: number;
  readonly inputs: Uint16Array;
};

function emptyPacket(): InputPacket {
  return {
    round: 0,
    wantsDelay: false,
    simTick: 0,
    advantage: 0,
    need: 0,
    first: 0,
    count: 0,
    hasHash: false,
    hashTick: 0,
    hash: 0,
    inputs: new Uint16Array(MAX_INPUTS),
  };
}

/** Allocates only at construction: both packets and the buffer are reused. */
export class InputPacketCodec {
  /** Fill this, then `encode()`. */
  readonly out = emptyPacket();
  /** Filled by a successful `decode()`. */
  readonly in = emptyPacket();
  private readonly buf = new FrameBuffer();

  /** Bytes of `out`, valid until the next encode (setGamePayload copies them). */
  encode(): Uint8Array {
    const p = this.out;
    const b = this.buf.bytes;
    b[0] = p.round;
    b[1] = (p.wantsDelay ? FLAG_WANTS_DELAY : 0) | (p.hasHash ? FLAG_HAS_HASH : 0);
    putU16(b, 2, p.simTick);
    b[4] = Math.max(-128, Math.min(127, p.advantage)) & 0xff;
    putU16(b, 5, p.need);
    putU16(b, 7, p.first);
    b[9] = p.count;
    putU16(b, 10, p.hashTick);
    putU32(b, 12, p.hash);
    for (let i = 0; i < p.count; i++) putU16(b, INPUT_HEADER + 2 * i, p.inputs[i]!);
    return this.buf.view(INPUT_HEADER + 2 * p.count);
  }

  /** Decode into `in`. False for a wrong length, too many inputs or an unknown flag. Never throws. */
  decode(b: Uint8Array, o: number, length: number): boolean {
    if (length < INPUT_HEADER) return false;
    const flags = b[o + 1]!;
    const count = b[o + 9]!;
    if ((flags & ~KNOWN_FLAGS) !== 0 || count > MAX_INPUTS || length !== INPUT_HEADER + 2 * count) return false;
    const p = this.in;
    p.round = b[o]!;
    p.wantsDelay = (flags & FLAG_WANTS_DELAY) !== 0;
    p.hasHash = (flags & FLAG_HAS_HASH) !== 0;
    p.simTick = getU16(b, o + 2);
    p.advantage = (b[o + 4]! << 24) >> 24;
    p.need = getU16(b, o + 5);
    p.first = getU16(b, o + 7);
    p.count = count;
    p.hashTick = getU16(b, o + 10);
    p.hash = getU32(b, o + 12);
    for (let i = 0; i < count; i++) p.inputs[i] = getU16(b, o + INPUT_HEADER + 2 * i);
    return true;
  }
}
