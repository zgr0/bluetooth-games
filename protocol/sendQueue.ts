import { err, OK_VOID, type Result } from '../transport/result';
import type { Transport, TransportError, Unsubscribe } from '../transport/Transport';
import { MAX_FRAME } from './constants';
import { FrameBuffer } from './framing';

export type OfferError = TransportError | { readonly kind: 'too_large' };
const E_TOO_LARGE = err<OfferError>({ kind: 'too_large' });

/**
 * Send queue of depth ≤ 1 that COALESCES.
 *
 * If the transport still has a write in flight, the newest frame *replaces*
 * whatever was waiting. It never appends. This looks like it throws data away
 * — it does, on purpose: a realtime frame is superseded by the next one 16 ms
 * later, and a backlog of stale frames is pure latency. Appending turns a
 * 30 ms link into a 300 ms one the moment the producer outpaces the radio
 * (bufferbloat), and it never recovers. Anything that must arrive is resent by
 * the reliable channel until ACKed, so losing it here is safe.
 *
 * One refinement: a waiting CONTROL frame (handshake, PING/PONG, ACK,
 * RELIABLE) is not overwritten by a non-control one (GAME, KEEPALIVE) — the
 * newcomer is dropped instead. Otherwise, on a link slower than one write per
 * pump, every ACK/PONG would be replaced by the next pump's GAME frame before
 * it was ever written, and the reliable channel would burn its retries.
 * Depth stays ≤ 1 either way.
 *
 * Frames are copied into one preallocated slot: no allocation per offer.
 */
export class CoalescingSendQueue {
  private readonly slot = new FrameBuffer();
  private pendingLen = 0;
  private pendingControl = false;
  private readonly unsubscribe: Unsubscribe;

  /** Frames that overwrote a waiting frame. */
  replaced = 0;
  /** Non-control frames discarded because a control frame was waiting. */
  dropped = 0;
  /** Writes of a waiting frame the transport refused. */
  writeErrors = 0;
  /** Highest depth ever observed. The invariant is maxDepth ≤ 1. */
  maxDepth = 0;
  /** Frames handed to the transport. */
  sent = 0;

  constructor(private readonly transport: Transport) {
    this.unsubscribe = transport.onWritable(() => this.drain());
  }

  depth(): number {
    return this.pendingLen > 0 ? 1 : 0;
  }

  /** `control`: must not be overwritten by a non-control frame while waiting. */
  offer(frame: Uint8Array, control = false): Result<void, OfferError> {
    if (frame.length > MAX_FRAME) return E_TOO_LARGE;
    if (this.pendingLen === 0 && this.transport.isWritable()) return this.write(frame);
    if (this.transport.state() !== 'connected') return err({ kind: 'not_connected' });
    if (this.pendingLen > 0 && this.pendingControl && !control) {
      this.dropped++;
      return OK_VOID;
    }
    // Replace, never append — see class comment.
    if (this.pendingLen > 0) this.replaced++;
    this.slot.bytes.set(frame, 0);
    this.pendingLen = frame.length;
    this.pendingControl = control;
    if (this.maxDepth < 1) this.maxDepth = 1;
    return OK_VOID;
  }

  /** Drop the waiting frame (link went down). */
  clear(): void {
    this.pendingLen = 0;
  }

  dispose(): void {
    this.clear();
    this.unsubscribe();
  }

  private drain(): void {
    if (this.pendingLen === 0) return;
    const len = this.pendingLen;
    this.pendingLen = 0;
    if (!this.write(this.slot.view(len)).ok) this.writeErrors++;
  }

  private write(frame: Uint8Array): Result<void, OfferError> {
    const r = this.transport.send(frame);
    if (r.ok) this.sent++;
    return r;
  }
}
