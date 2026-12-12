import { err, ok, type Result } from '../transport/result';
import { MAX_RELIABLE_DATA } from './constants';
import type { RttStats } from './rtt';
import { seqDiff } from './wrap';

/** Outstanding (sent, not yet ACKed) reliable messages at most. */
export const RELIABLE_WINDOW = 16;
export const MAX_ATTEMPTS = 8;
export const INITIAL_RTO_MS = 250;
/** Cap per retry interval so 8 attempts give up in ~12 s, not minutes. */
export const MAX_BACKOFF_MS = 2000;

/**
 * Retransmit timeout from the RTT percentiles. p95, not a mean: we want to
 * resend only once the ACK is genuinely late. +34 ms covers the up-to-two
 * ticks an ACK may wait for a send slot on each side.
 */
export function computeRto(rtt: Readonly<RttStats>): number {
  if (rtt.samples === 0) return INITIAL_RTO_MS;
  return Math.max(60, Math.min(1000, rtt.p95 + 34));
}

export type ReliableSendError = { readonly kind: 'too_large' | 'window_full' };

type OutSlot = {
  acked: boolean;
  msgId: number;
  data: Uint8Array;
  len: number;
  attempts: number;
  nextSendAt: number;
};

type InSlot = { full: boolean; data: Uint8Array; len: number };

/**
 * Ordered, reliable delivery of small control messages (lobby, round events)
 * over a link the upper layers must treat as lossy.
 *
 * - Each message gets its own u16 msgId, independent of the frame seq.
 * - Receiver delivers strictly in msgId order, drops duplicates, buffers
 *   out-of-order arrivals within the window, and owes an ACK after every
 *   RELIABLE frame (including duplicates — the previous ACK may have been lost).
 * - ACK = [ackId: last in-order msgId][ackBits: bit i ⇔ ackId+2+i received].
 * - Sender resends the oldest due message with exponential backoff and gives
 *   up after MAX_ATTEMPTS: the session then fails with `peer_unresponsive`.
 *
 * Realtime GAME data never goes through here — a stale input is worthless.
 * Storage is preallocated; nothing allocates per message.
 */
export class ReliableChannel {
  private readonly out: OutSlot[] = [];
  private readonly inb: InSlot[] = [];
  /** Oldest msgId not yet ACKed. */
  private base = 0;
  private nextId = 0;
  /** Next msgId the receiver will deliver. */
  private expected = 0;
  private ackOwed = false;
  private gaveUp = false;

  /** Result fields for `takeAck`, reused. */
  readonly ack = { ackId: 0, ackBits: 0 };

  constructor(
    private readonly deliver: (bytes: Uint8Array, offset: number, length: number) => void,
    private readonly rto: () => number
  ) {
    for (let i = 0; i < RELIABLE_WINDOW; i++) {
      this.out.push({ acked: false, msgId: 0, data: new Uint8Array(MAX_RELIABLE_DATA), len: 0, attempts: 0, nextSendAt: 0 });
      this.inb.push({ full: false, data: new Uint8Array(MAX_RELIABLE_DATA), len: 0 });
    }
  }

  // --- sending ---------------------------------------------------------------

  send(data: Uint8Array, now: number): Result<number, ReliableSendError> {
    if (data.length > MAX_RELIABLE_DATA) return err({ kind: 'too_large' });
    if (this.outstanding() >= RELIABLE_WINDOW) return err({ kind: 'window_full' });
    const id = this.nextId;
    const s = this.out[id % RELIABLE_WINDOW]!;
    s.acked = false;
    s.msgId = id;
    s.data.set(data, 0);
    s.len = data.length;
    s.attempts = 0;
    s.nextSendAt = now;
    this.nextId = (id + 1) & 0xffff;
    return ok(id);
  }

  outstanding(): number {
    return seqDiff(this.nextId, this.base);
  }

  /** True once a message exhausted MAX_ATTEMPTS without an ACK. Sticky. */
  failed(): boolean {
    return this.gaveUp;
  }

  /**
   * The oldest unACKed message whose resend time has come, or null. Also the
   * point where the channel gives up on a message that used every attempt.
   */
  due(now: number): Readonly<OutSlot> | null {
    const n = this.outstanding();
    for (let k = 0; k < n; k++) {
      const s = this.out[(this.base + k) % RELIABLE_WINDOW]!;
      if (s.acked || s.nextSendAt > now) continue;
      if (s.attempts >= MAX_ATTEMPTS) {
        this.gaveUp = true;
        return null;
      }
      return s;
    }
    return null;
  }

  /** Record that `msgId` (from `due`) was just written. */
  markSent(msgId: number, now: number): void {
    const s = this.out[msgId % RELIABLE_WINDOW]!;
    s.attempts++;
    s.nextSendAt = now + Math.min(MAX_BACKOFF_MS, this.rto() * 2 ** (s.attempts - 1));
  }

  onAck(ackId: number, ackBits: number): void {
    // An ACK for something we never sent is garbage (or a buggy peer): it
    // must not free unsent messages.
    if (seqDiff(ackId, (this.nextId - 1) & 0xffff) > 0) return;
    const n = this.outstanding();
    for (let k = 0; k < n; k++) {
      const id = (this.base + k) & 0xffff;
      const d = seqDiff(id, ackId);
      // d ≤ 0: covered by the cumulative ackId. d ≥ 2: maybe by a bit.
      if (d <= 0 || (d >= 2 && d <= 17 && (ackBits >> (d - 2)) & 1)) {
        this.out[id % RELIABLE_WINDOW]!.acked = true;
      }
    }
    while (this.outstanding() > 0) {
      const s = this.out[this.base % RELIABLE_WINDOW]!;
      if (!s.acked) break;
      this.base = (this.base + 1) & 0xffff;
    }
  }

  // --- receiving -------------------------------------------------------------

  receive(msgId: number, bytes: Uint8Array, offset: number, length: number): void {
    const d = seqDiff(msgId, this.expected);
    if (d >= RELIABLE_WINDOW) return; // beyond any window a sane peer could use: no ACK
    this.ackOwed = true;
    if (d < 0) return; // duplicate of something already delivered
    if (d > 0) {
      const slot = this.inb[msgId % RELIABLE_WINDOW]!;
      if (!slot.full) {
        slot.full = true;
        slot.len = length;
        for (let i = 0; i < length; i++) slot.data[i] = bytes[offset + i]!;
      }
      return;
    }
    this.deliver(bytes, offset, length);
    this.expected = (this.expected + 1) & 0xffff;
    for (;;) {
      const slot = this.inb[this.expected % RELIABLE_WINDOW]!;
      if (!slot.full) break;
      slot.full = false;
      this.deliver(slot.data, 0, slot.len);
      this.expected = (this.expected + 1) & 0xffff;
    }
  }

  ackOwedNow(): boolean {
    return this.ackOwed;
  }

  /** Fill `this.ack` and clear the owed flag. */
  takeAck(): Readonly<{ ackId: number; ackBits: number }> {
    this.ackOwed = false;
    const ackId = (this.expected - 1) & 0xffff;
    let bits = 0;
    for (let i = 0; i < 16; i++) {
      const id = (ackId + 2 + i) & 0xffff;
      if (seqDiff(id, this.expected) < RELIABLE_WINDOW && this.inb[id % RELIABLE_WINDOW]!.full) bits |= 1 << i;
    }
    this.ack.ackId = ackId;
    this.ack.ackBits = bits;
    return this.ack;
  }
}
