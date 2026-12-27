import { err, OK_VOID, type Result } from '../transport/result';
import type { Clock, Transport, TransportError, TransportState, Unsubscribe } from '../transport/Transport';
import { ClockSync, SYNC_WINDOW } from './clockSync';
import {
  encodeAck,
  encodeGame,
  encodeKeepalive,
  encodePing,
  encodePong,
  encodeReliable,
  PacketDecoder,
  type DecodedPacket,
} from './codec';
import { MAX_GAME_DATA, PacketType, PROTOCOL_VERSION, type RoleIntentId } from './constants';
import { FrameBuffer, FrameReader } from './framing';
import { Handshake, type HandshakeFailure, type Role } from './handshake';
import { computeRto, ReliableChannel, type ReliableSendError } from './reliable';
import { RttEstimator } from './rtt';
import { CoalescingSendQueue } from './sendQueue';
import { seqDiff, seqNewer, u32 } from './wrap';

/** Steady-state PING cadence once the initial sync burst is done. */
export const PING_INTERVAL_MS = 250;
/** How long a failing session waits for its REJECT to be written before hanging up. */
export const REJECT_FLUSH_MS = 500;
/**
 * No frame from an established peer for this long → `peer_timeout`. The peer
 * sends 60 frames/s (keepalives included), so 3 s of silence is a dead link
 * even if the socket never reports an error — RFCOMM may not, until the
 * stack's supervision timeout, or ever.
 */
export const PEER_TIMEOUT_MS = 3000;
/**
 * No write completed for this long while one is in flight → `write_stalled`.
 * Normal writes take ~1 ms; a slow-but-moving link resets it on every write.
 */
export const WRITE_STALL_MS = 2000;
/**
 * The stale-GAME filter compares against the last delivered GAME seq. seq
 * advances on every frame, so after a long stretch without GAME (lobby,
 * pause) that reference drifts half the u16 space away and every new GAME
 * would read as "older". Once the peer's seq is this far past it, forget it.
 */
const GAME_SEQ_EXPIRY = 0x4000;

export type SessionFailure =
  | HandshakeFailure
  | { readonly kind: 'connect_failed' }
  | { readonly kind: 'link_lost' }
  | { readonly kind: 'protocol_error' }
  | { readonly kind: 'peer_unresponsive' }
  | { readonly kind: 'peer_timeout' }
  | { readonly kind: 'write_stalled' };

export type SessionState = 'idle' | 'handshaking' | 'established' | 'failed' | 'closed';

export type SessionConfig = {
  transport: Transport;
  clock: Clock;
  roleIntent: RoleIntentId;
  entropy: () => number;
  /** Override only to test version mismatch. */
  version?: number;
};

export type SessionStats = {
  rttP50: number;
  rttP95: number;
  rttP99: number;
  jitter: number;
  queueDepth: number;
  maxQueueDepth: number;
  /** Frames our coalescing queue overwrote or discarded before writing them. */
  queueReplaced: number;
  queueDropped: number;
  /** Frames handed to the transport. */
  sent: number;
  /** Valid frames that arrived, of any type. */
  received: number;
  offsetMs: number;
  synced: boolean;
  /**
   * Seq gaps in what the peer sent. Includes frames the PEER's coalescing
   * queue overwrote (indistinguishable from here) and overcounts if the link
   * reorders — compare with the peer's queueReplaced/queueDropped.
   */
  lost: number;
  /** GAME frames that arrived after a newer one and were dropped. */
  stale: number;
  /** Non-handshake frames that arrived before we were established. */
  early: number;
  pumps: number;
};

export type SendError = ReliableSendError | { readonly kind: 'not_established' };

type GameListener = (bytes: Uint8Array, offset: number, length: number, seq: number, tick: number) => void;

/**
 * One peer-to-peer connection over a Transport: handshake, then a stream of
 * exactly one frame per `pump()`.
 *
 * `pump()` is driven by the framework's fixed 60 Hz loop and ALWAYS emits a
 * frame — KEEPALIVE when there is nothing else. That is not waste: Android
 * drops an idle Bluetooth link into sniff mode and the next packet lands
 * 100 ms+ late. Do not add an "if nothing changed, skip" branch here.
 *
 * Per-pump priority (one frame per pump, so the order matters):
 *   handshake (REJECT/READY/HELLO/WELCOME) > PONG > ACK > due RELIABLE
 *   > due PING > GAME > KEEPALIVE
 * A PING/PONG/ACK/RELIABLE pump displaces that tick's GAME payload (4 PING +
 * 4 PONG per second per side ≈ 13% of pumps at steady state; all of them
 * during the guest's ~0.5 s sync burst, on both sides). Game inputs are
 * expected to carry redundancy for that.
 *
 * The hot path (pump, receive) allocates nothing: frames are encoded into a
 * reused buffer and payloads are passed as (bytes, offset, length) windows
 * valid only during the callback.
 */
export class ProtocolSession {
  private st: SessionState = 'idle';
  private fail: SessionFailure | null = null;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly hs: Handshake;
  private readonly queue: CoalescingSendQueue;
  private readonly reader: FrameReader;
  private readonly decoder = new PacketDecoder();
  private readonly out = new FrameBuffer();
  private readonly rtt = new RttEstimator();
  readonly clockSync = new ClockSync();
  private readonly reliable: ReliableChannel;
  private readonly subs: Unsubscribe[] = [];

  private seq = 0;
  private peerSeq = -1;
  private lastGameSeq = -1;
  private pongPending = false;
  private pongT0 = 0;
  private pongT1 = 0;
  private pingsSent = 0;
  private nextPingAt = 0;
  private readonly game = new Uint8Array(MAX_GAME_DATA);
  private gameLen = -1;
  private closeAt = -1;
  private lastRxAt = 0;
  /** silentMs() as it was when the session ended. */
  private silentAtEnd = 0;
  private writeBusySince = -1;

  private readonly st_: SessionStats = {
    rttP50: 0,
    rttP95: 0,
    rttP99: 0,
    jitter: 0,
    queueDepth: 0,
    maxQueueDepth: 0,
    queueReplaced: 0,
    queueDropped: 0,
    sent: 0,
    received: 0,
    offsetMs: 0,
    synced: false,
    lost: 0,
    stale: 0,
    early: 0,
    pumps: 0,
  };
  /** Frames written per packet type, for tests and diagnostics. */
  readonly sentByType = new Uint32Array(256);

  private readonly establishedListeners: ((role: Role, seed: number) => void)[] = [];
  private readonly failedListeners: ((f: SessionFailure) => void)[] = [];
  private readonly reliableListeners: ((bytes: Uint8Array, offset: number, length: number) => void)[] = [];
  private readonly gameListeners: GameListener[] = [];

  constructor(cfg: SessionConfig) {
    this.transport = cfg.transport;
    this.clock = cfg.clock;
    this.hs = new Handshake({ version: cfg.version ?? PROTOCOL_VERSION, roleIntent: cfg.roleIntent, entropy: cfg.entropy });
    this.queue = new CoalescingSendQueue(cfg.transport);
    this.reader = new FrameReader((b, len) => this.onFrame(b, len));
    this.reliable = new ReliableChannel(
      (b, off, len) => {
        for (const cb of this.reliableListeners) cb(b, off, len);
      },
      () => computeRto(this.rtt.stats())
    );
  }

  // --- lifecycle ---------------------------------------------------------------

  /** Begin handshaking as soon as the transport is connected (now, if it already is). */
  start(): void {
    if (this.st !== 'idle') return;
    this.st = 'handshaking';
    this.subs.push(
      this.transport.onReceive((chunk) => this.onChunk(chunk)),
      this.transport.onStateChange((s, e) => this.onTransportState(s, e)),
      this.transport.onWritable(() => this.onWritable())
    );
    if (this.transport.state() === 'connected') this.hs.start(this.clock.now());
  }

  /**
   * Local, deliberate hang-up. No failure is reported. On a failed session
   * still flushing its REJECT, hangs up now instead of waiting.
   */
  close(): void {
    if (this.st === 'failed') {
      if (this.closeAt >= 0) this.teardown();
      return;
    }
    if (this.st === 'closed') return;
    this.silentAtEnd = this.silentMs();
    this.st = 'closed';
    this.teardown();
  }

  state(): SessionState {
    return this.st;
  }

  failure(): SessionFailure | null {
    return this.fail;
  }

  /**
   * Ms since the last valid frame from an established peer; 0 before that.
   * Stops growing when the session ends, so it still says when contact was
   * really lost.
   */
  silentMs(): number {
    return this.st === 'established' ? this.clock.now() - this.lastRxAt : this.silentAtEnd;
  }

  role(): Role | null {
    return this.hs.role();
  }

  seed(): number {
    return this.hs.seed();
  }

  onEstablished(cb: (role: Role, seed: number) => void): Unsubscribe {
    return listen(this.establishedListeners, cb);
  }

  onFailed(cb: (f: SessionFailure) => void): Unsubscribe {
    return listen(this.failedListeners, cb);
  }

  onReliable(cb: (bytes: Uint8Array, offset: number, length: number) => void): Unsubscribe {
    return listen(this.reliableListeners, cb);
  }

  onGame(cb: GameListener): Unsubscribe {
    return listen(this.gameListeners, cb);
  }

  // --- sending -----------------------------------------------------------------

  /** Payload for the next GAME frame. Latest call before a pump wins; sent once. */
  setGamePayload(bytes: Uint8Array): Result<void, { readonly kind: 'too_large' }> {
    if (bytes.length > MAX_GAME_DATA) return err({ kind: 'too_large' });
    this.game.set(bytes, 0);
    this.gameLen = bytes.length;
    return OK_VOID;
  }

  /**
   * Reliable messages sent but not yet ACKed by the peer. Lets a caller hang
   * up only once its last word (e.g. a goodbye) is known to have arrived.
   */
  pendingReliable(): number {
    return this.reliable.outstanding();
  }

  sendReliable(bytes: Uint8Array): Result<number, SendError> {
    if (this.st !== 'established') return err({ kind: 'not_established' });
    return this.reliable.send(bytes, this.clock.now());
  }

  /**
   * Build and offer exactly one frame. Call at a fixed rate; never skip.
   * Keep calling after `failed` too: a failing session hangs up from here
   * if its REJECT write does not complete in time.
   */
  pump(tick: number): void {
    const now = this.clock.now();
    if (this.closeAt >= 0 && now >= this.closeAt) this.teardown();
    if (this.st !== 'handshaking' && this.st !== 'established') return;
    this.st_.pumps++;
    if (this.watchdogs(now)) return;

    const len = this.buildFrame(now, tick & 0xffff);
    if (this.st !== 'handshaking' && this.st !== 'established') return;
    const type = this.out.bytes[1]!;
    this.sentByType[type]!++;
    this.seq = (this.seq + 1) & 0xffff;
    this.queue.offer(this.out.view(len), type !== PacketType.GAME && type !== PacketType.KEEPALIVE);
  }

  /** Detect a dead link the socket did not report. Returns true if it failed the session. */
  private watchdogs(now: number): boolean {
    if (this.st === 'established' && now - this.lastRxAt > PEER_TIMEOUT_MS) {
      this.failWith({ kind: 'peer_timeout' });
      return true;
    }
    if (this.transport.state() === 'connected' && !this.transport.isWritable()) {
      if (this.writeBusySince < 0) this.writeBusySince = now;
      else if (now - this.writeBusySince > WRITE_STALL_MS) {
        this.failWith({ kind: 'write_stalled' });
        return true;
      }
    } else {
      this.writeBusySince = -1;
    }
    return false;
  }

  stats(): Readonly<SessionStats> {
    const r = this.rtt.stats();
    const s = this.st_;
    s.rttP50 = r.p50;
    s.rttP95 = r.p95;
    s.rttP99 = r.p99;
    s.jitter = r.jitter;
    s.queueDepth = this.queue.depth();
    s.maxQueueDepth = this.queue.maxDepth;
    s.queueReplaced = this.queue.replaced;
    s.queueDropped = this.queue.dropped;
    s.sent = this.queue.sent;
    s.offsetMs = this.clockSync.offsetMs();
    s.synced = this.clockSync.synced();
    return s;
  }

  private buildFrame(now: number, tick: number): number {
    const b = this.out.bytes;
    const seq = this.seq;

    const h = this.hs.poll(now, b, seq, tick);
    if (h > 0) return h;
    if (this.hs.state() === 'failed') {
      this.failWith(this.hs.failure()!);
      return 0;
    }
    if (this.st !== 'established') return encodeKeepalive(b, seq, tick);

    if (this.pongPending) {
      this.pongPending = false;
      return encodePong(b, seq, tick, this.pongT0, this.pongT1, u32(now));
    }
    if (this.reliable.ackOwedNow()) {
      const a = this.reliable.takeAck();
      return encodeAck(b, seq, tick, a.ackId, a.ackBits);
    }
    const due = this.reliable.due(now);
    if (due) {
      this.reliable.markSent(due.msgId, now);
      return encodeReliable(b, seq, tick, due.msgId, due.data, due.len);
    }
    if (this.reliable.failed()) {
      this.failWith({ kind: 'peer_unresponsive' });
      return 0;
    }
    // The guest needs the host's clock, so it bursts: a PING every pump until
    // the sync window is full. The host is the time authority and pings only
    // for its RTT metric — if both burst, each side's PONGs (higher priority)
    // starve its own PINGs. After the burst, one PING per 250 ms tracks drift.
    if (now >= this.nextPingAt) {
      this.pingsSent++;
      const burst =
        this.hs.role() === 'guest' && this.pingsSent < SYNC_WINDOW && this.clockSync.samples() < SYNC_WINDOW;
      this.nextPingAt = burst ? now : now + PING_INTERVAL_MS;
      return encodePing(b, seq, tick, u32(now));
    }
    if (this.gameLen >= 0) {
      const n = encodeGame(b, seq, tick, this.game, this.gameLen);
      this.gameLen = -1;
      return n;
    }
    return encodeKeepalive(b, seq, tick);
  }

  // --- receiving ---------------------------------------------------------------

  private onChunk(chunk: Uint8Array): void {
    if (this.st !== 'handshaking' && this.st !== 'established') return;
    if (!this.reader.feed(chunk).ok) this.failWith({ kind: 'protocol_error' });
  }

  private onFrame(bytes: Uint8Array, length: number): void {
    if (this.st !== 'handshaking' && this.st !== 'established') return;
    const r = this.decoder.decode(bytes, length);
    if (!r.ok) {
      if (this.st === 'established') {
        this.failWith({ kind: 'protocol_error' });
      } else {
        this.hs.onCodecError();
        this.failWith(this.hs.failure()!);
      }
      return;
    }
    const p = r.value;
    const now = this.clock.now();
    this.lastRxAt = now;
    this.st_.received++;

    if (this.peerSeq >= 0 && seqNewer(p.seq, this.peerSeq)) this.st_.lost += ((p.seq - this.peerSeq) & 0xffff) - 1;
    if (this.peerSeq < 0 || seqNewer(p.seq, this.peerSeq)) this.peerSeq = p.seq;
    if (this.lastGameSeq >= 0 && seqDiff(p.seq, this.lastGameSeq) > GAME_SEQ_EXPIRY) this.lastGameSeq = -1;

    switch (p.type) {
      case PacketType.HELLO:
      case PacketType.WELCOME:
      case PacketType.READY:
      case PacketType.REJECT:
        this.onHandshakePacket(p, now);
        return;
      case PacketType.KEEPALIVE:
        return;
    }
    if (this.st !== 'established') {
      this.st_.early++;
      return;
    }
    switch (p.type) {
      case PacketType.PING:
        this.pongPending = true;
        this.pongT0 = p.t0;
        this.pongT1 = u32(now);
        return;
      case PacketType.PONG: {
        const rtt = this.clockSync.addSample(p.t0, p.t1, p.t2, u32(now));
        if (rtt >= 0) this.rtt.add(rtt);
        return;
      }
      case PacketType.ACK:
        this.reliable.onAck(p.ackId, p.ackBits);
        return;
      case PacketType.RELIABLE:
        this.reliable.receive(p.msgId, p.bytes, p.dataOffset, p.dataLength);
        return;
      default: // GAME
        if (this.lastGameSeq >= 0 && !seqNewer(p.seq, this.lastGameSeq)) {
          this.st_.stale++;
          return;
        }
        this.lastGameSeq = p.seq;
        for (const cb of this.gameListeners) cb(p.bytes, p.dataOffset, p.dataLength, p.seq, p.tick);
    }
  }

  private onHandshakePacket(p: Readonly<DecodedPacket>, now: number): void {
    this.hs.onPacket(p, now);
    const hsState = this.hs.state();
    if (hsState === 'failed') {
      this.failWith(this.hs.failure()!);
    } else if (hsState === 'established' && this.st === 'handshaking') {
      this.st = 'established';
      this.nextPingAt = now;
      this.lastRxAt = now;
      for (const cb of this.establishedListeners) cb(this.hs.role()!, this.hs.seed());
    }
  }

  // --- transport events ----------------------------------------------------------

  private onTransportState(s: TransportState, e?: TransportError): void {
    if (s === 'connected') {
      // Only reachable while handshaking: any disconnect fails the session
      // and unsubscribes it. Handshake.start() is idempotent regardless.
      this.hs.start(this.clock.now());
      return;
    }
    if (s === 'disconnected' && (this.st === 'handshaking' || this.st === 'established')) {
      this.failWith(e?.kind === 'connect_failed' ? { kind: 'connect_failed' } : { kind: 'link_lost' });
    }
  }

  private onWritable(): void {
    // A write completed: the link is slow at worst, not stalled.
    this.writeBusySince = -1;
    // A failing session hangs up once its REJECT write has COMPLETED, not
    // merely started. The queue subscribed to onWritable first, so if it had
    // the REJECT waiting it has just begun writing it and the transport is
    // not writable yet — we hang up on the next writable event instead.
    if (this.closeAt >= 0 && this.transport.isWritable()) this.teardown();
  }

  // --- failure -------------------------------------------------------------------

  /** Callers only reach this while handshaking/established, so it runs once. */
  private failWith(f: SessionFailure): void {
    // Before the state changes, and before onFailed listeners ask for it.
    this.silentAtEnd = this.silentMs();
    this.st = 'failed';
    this.fail = f;
    for (const cb of this.failedListeners) cb(f);
    // If the handshake owes the peer a REJECT, put it on the wire first, so
    // the peer learns *why* (e.g. "update the app") instead of seeing a
    // dropped link. Then hang up once written, or after REJECT_FLUSH_MS.
    const len = this.hs.takeReject(this.out.bytes, this.seq, 0);
    if (len > 0 && this.transport.state() === 'connected') {
      // closeAt first: a transport may report the write done synchronously.
      this.closeAt = this.clock.now() + REJECT_FLUSH_MS;
      this.seq = (this.seq + 1) & 0xffff;
      this.sentByType[this.out.bytes[1]!]!++;
      this.queue.offer(this.out.view(len), true);
      return;
    }
    this.teardown();
  }

  private teardown(): void {
    this.closeAt = -1;
    for (const off of this.subs.splice(0)) off();
    this.queue.dispose();
    this.transport.disconnect();
  }
}

function listen<T>(list: T[], cb: T): Unsubscribe {
  list.push(cb);
  return () => {
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  };
}
