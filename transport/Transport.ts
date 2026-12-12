import type { Result } from './result';

export type TransportState = 'idle' | 'connecting' | 'connected' | 'disconnected';

export type TransportErrorKind =
  | 'not_connected'
  | 'already_connected'
  | 'write_pending'
  | 'too_large'
  | 'connect_failed'
  | 'link_lost';

export type TransportError = { readonly kind: TransportErrorKind };

export type Unsubscribe = () => void;

/**
 * A byte-stream link to exactly one peer. Knows nothing about frames,
 * packets or games — RFCOMM is a stream, so a single `send` may arrive split
 * across several `onReceive` chunks, and several sends may arrive in one.
 *
 * Write contract: at most one write in flight. `send` while a write is
 * pending returns `write_pending`; `onWritable` fires when the link can take
 * the next one. The coalescing send queue (protocol/sendQueue.ts) is the only
 * intended caller and is what keeps latency bounded when the producer outruns
 * the link.
 *
 * `send` must not retain the caller's buffer after it returns — callers reuse
 * one buffer every tick.
 *
 * A received chunk is only valid for the duration of the callback.
 *
 * Timeouts: implementations must bound `connect()` (report `disconnected` +
 * `connect_failed`) and must surface a dead socket as `disconnected` +
 * `link_lost`. ProtocolSession adds its own backstops on top — no frame from
 * the peer for 3 s (`peer_timeout`), no write completing for 2 s
 * (`write_stalled`) — because a Bluetooth socket can hang without erroring.
 */
export interface Transport {
  /** Starts connecting. Completion and failure are reported via onStateChange. */
  connect(): Result<void, TransportError>;
  /** Idempotent. Cancels pending timers and delivers nothing afterwards. */
  disconnect(): void;
  send(bytes: Uint8Array): Result<void, TransportError>;
  isWritable(): boolean;
  state(): TransportState;
  onReceive(cb: (chunk: Uint8Array) => void): Unsubscribe;
  onStateChange(cb: (state: TransportState, error?: TransportError) => void): Unsubscribe;
  onWritable(cb: () => void): Unsubscribe;
}

/** Integer milliseconds. Injected everywhere so tests run on virtual time. */
export interface Clock {
  now(): number;
}
