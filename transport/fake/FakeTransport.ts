import { err, OK_VOID, type Result } from '../result';
import type { Transport, TransportError, TransportState, Unsubscribe } from '../Transport';
import { deriveSeed, Xorshift32 } from './prng';
import { linkOptions, type LinkOptions, type ProfileName } from './profiles';
import type { TimerId, VirtualScheduler } from './scheduler';

/** Fake link MTU. Protocol frames are ≤ 99 B; this only catches nonsense. */
export const FAKE_MAX_WRITE = 1024;

const E_NOT_CONNECTED: TransportError = Object.freeze({ kind: 'not_connected' });
const E_ALREADY: TransportError = Object.freeze({ kind: 'already_connected' });
const E_PENDING: TransportError = Object.freeze({ kind: 'write_pending' });
const E_TOO_LARGE: TransportError = Object.freeze({ kind: 'too_large' });
const E_CONNECT_FAILED: TransportError = Object.freeze({ kind: 'connect_failed' });
const E_LINK_LOST: TransportError = Object.freeze({ kind: 'link_lost' });

export type DirectionStats = { sent: number; dropped: number; delivered: number };

export type FakeLinkConfig = {
  scheduler: VirtualScheduler;
  seed: number;
  options?: ProfileName | Partial<LinkOptions>;
};

export type FakeLink = {
  readonly a: FakeTransport;
  readonly b: FakeTransport;
  /** Change pathology mid-run; applies to sends made after the call. */
  setOptions(patch: Partial<LinkOptions>): void;
  options(): Readonly<LinkOptions>;
  /** Radio gone: both ends see `disconnected` + `link_lost` now, nothing in flight arrives. Connect fails until restore(). */
  cut(): void;
  restore(): void;
  stats(): { aToB: DirectionStats; bToA: DirectionStats };
};

/**
 * One direction of the link. Owns its own PRNG streams so that traffic in
 * one direction never perturbs randomness in the other: changing what B
 * sends does not change which of A's packets get dropped.
 */
type Direction = {
  delayRng: Xorshift32;
  chunkRng: Xorshift32;
  /** Latest delivery time scheduled so far; FIFO mode never delivers earlier. */
  lastDelivery: number;
  /** Bytes split off a delivery, prepended to the next one (fragment mode). */
  carry: Uint8Array;
  flushTimer: TimerId | 0;
  stats: DirectionStats;
};

function newDirection(seed: number, stream: number): Direction {
  return {
    delayRng: new Xorshift32(deriveSeed(seed, stream)),
    chunkRng: new Xorshift32(deriveSeed(seed, stream + 2)),
    lastDelivery: 0,
    carry: new Uint8Array(0),
    flushTimer: 0,
    stats: { sent: 0, dropped: 0, delivered: 0 },
  };
}

/**
 * In-memory Transport endpoint. Behaviour (delay, jitter, loss, reorder,
 * re-chunking) is a pure function of the seed and the calls made, so any
 * failure reproduces from its seed.
 *
 * Deliberate deviation from real RFCOMM: real RFCOMM never loses or reorders
 * bytes within a connection. Loss/reorder here act on whole send() units —
 * never mid-frame — and exist to stress everything above the transport.
 */
export class FakeTransport implements Transport {
  /** @internal */ st: TransportState = 'idle';
  /** @internal */ writing = false;
  /** @internal */ readonly timers = new Set<TimerId>();
  /** @internal */ peer!: FakeTransport;
  /** @internal */ out!: Direction;

  private readonly receivers: ((chunk: Uint8Array) => void)[] = [];
  private readonly stateListeners: ((s: TransportState, e?: TransportError) => void)[] = [];
  private readonly writableListeners: (() => void)[] = [];

  constructor(private readonly link: LinkCore) {}

  connect(): Result<void, TransportError> {
    return this.link.connect(this);
  }

  disconnect(): void {
    this.link.disconnect(this);
  }

  /** Closes this end only: the peer is not told, as when the radio has gone silent. */
  abort(): void {
    if (this.st !== 'idle' && this.st !== 'disconnected') this.link.down(this);
  }

  send(bytes: Uint8Array): Result<void, TransportError> {
    if (this.st !== 'connected') return err(E_NOT_CONNECTED);
    if (bytes.length > FAKE_MAX_WRITE) return err(E_TOO_LARGE);
    if (this.writing) return err(E_PENDING);
    this.link.write(this, bytes.slice());
    return OK_VOID;
  }

  isWritable(): boolean {
    return this.st === 'connected' && !this.writing;
  }

  state(): TransportState {
    return this.st;
  }

  onReceive(cb: (chunk: Uint8Array) => void): Unsubscribe {
    return subscribe(this.receivers, cb);
  }

  onStateChange(cb: (s: TransportState, e?: TransportError) => void): Unsubscribe {
    return subscribe(this.stateListeners, cb);
  }

  onWritable(cb: () => void): Unsubscribe {
    return subscribe(this.writableListeners, cb);
  }

  /** @internal */ emitReceive(chunk: Uint8Array): void {
    for (const cb of this.receivers.slice()) cb(chunk);
  }

  /** @internal */ setState(s: TransportState, e?: TransportError): void {
    this.st = s;
    for (const cb of this.stateListeners.slice()) cb(s, e);
  }

  /** @internal */ emitWritable(): void {
    for (const cb of this.writableListeners.slice()) cb();
  }
}

export function subscribe<T>(list: T[], cb: T): Unsubscribe {
  list.push(cb);
  return () => {
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
  };
}

/** Shared state of both endpoints. */
class LinkCore {
  opts: LinkOptions;
  cutFlag = false;

  constructor(
    readonly sched: VirtualScheduler,
    opts: LinkOptions
  ) {
    this.opts = opts;
  }

  /** Schedule a timer owned by `owner`; cancelled if `owner` goes down. */
  timer(owner: FakeTransport, at: number, fn: () => void): TimerId {
    const id = this.sched.schedule(at, () => {
      owner.timers.delete(id);
      fn();
    });
    owner.timers.add(id);
    return id;
  }

  connect(ep: FakeTransport): Result<void, TransportError> {
    const peer = ep.peer;
    const busy = (s: TransportState) => s === 'connecting' || s === 'connected';
    if (busy(ep.st) || busy(peer.st)) return err(E_ALREADY);
    const at = this.sched.now() + this.opts.connectDelayMs;
    if (this.cutFlag) {
      ep.setState('connecting');
      this.timer(ep, at, () => ep.setState('disconnected', E_CONNECT_FAILED));
      return OK_VOID;
    }
    // The peer is listening: both ends go through connecting → connected.
    for (const side of [ep, peer]) {
      side.writing = false;
      side.setState('connecting');
    }
    for (const side of [ep, peer]) {
      this.timer(side, at, () => side.setState('connected'));
    }
    return OK_VOID;
  }

  /** Cancel everything `ep` owns and mark it down. */
  down(ep: FakeTransport, e?: TransportError): void {
    for (const id of ep.timers) this.sched.cancel(id);
    ep.timers.clear();
    ep.writing = false;
    // Everything inbound to `ep` died with its timers; a reconnect starts clean.
    const inbound = ep.peer.out;
    inbound.carry = new Uint8Array(0);
    inbound.flushTimer = 0;
    inbound.lastDelivery = 0;
    ep.setState('disconnected', e);
  }

  disconnect(ep: FakeTransport): void {
    if (ep.st === 'disconnected' || ep.st === 'idle') return;
    const peer = ep.peer;
    this.down(ep);
    if (peer.st === 'connecting') {
      this.down(peer, E_LINK_LOST);
      return;
    }
    if (peer.st !== 'connected') return;
    // Graceful close: bytes already in flight reach the peer before it
    // learns the socket closed — same ordering as a stream socket's FIN.
    const dir = ep.out;
    const at = Math.max(dir.lastDelivery, this.sched.now() + Math.max(1, Math.floor(this.opts.rttMs / 2)));
    this.timer(peer, at, () => {
      if (dir.carry.length) this.flush(peer, dir);
      this.down(peer, E_LINK_LOST);
    });
  }

  cut(a: FakeTransport, b: FakeTransport): void {
    this.cutFlag = true;
    for (const side of [a, b]) {
      if (side.st !== 'idle' && side.st !== 'disconnected') this.down(side, E_LINK_LOST);
    }
  }

  write(ep: FakeTransport, bytes: Uint8Array): void {
    const o = this.opts;
    const dir = ep.out;
    const peer = ep.peer;
    const now = this.sched.now();
    ep.writing = true;
    const done = now + Math.max(1, Math.ceil((bytes.length * 1000) / o.bandwidthBytesPerSec));
    this.timer(ep, done, () => {
      ep.writing = false;
      ep.emitWritable();
    });

    dir.stats.sent++;
    // Peer already gone (we have not been told yet): bytes go nowhere.
    if (peer.st !== 'connected' && peer.st !== 'connecting') {
      dir.stats.dropped++;
      return;
    }
    const lo = Math.max(1, Math.floor((o.rttMs - o.jitterMs) / 2));
    const hi = Math.max(lo, Math.ceil((o.rttMs + o.jitterMs) / 2));
    // Draw delay before the drop decision so toggling dropRate does not
    // shift the delays of the packets that survive.
    const oneWay = dir.delayRng.range(lo, hi);
    if (dir.delayRng.chance(o.dropRate)) {
      dir.stats.dropped++;
      return;
    }
    let at = done + oneWay;
    if (!o.reorder) at = Math.max(at, dir.lastDelivery);
    dir.lastDelivery = Math.max(dir.lastDelivery, at);
    this.timer(peer, at, () => this.deliver(peer, dir, bytes));
  }

  deliver(to: FakeTransport, dir: Direction, bytes: Uint8Array): void {
    // No state guard needed: if `to` went down, this timer was cancelled with
    // it; if it was still connecting at send time, it connected ≥1 ms ago.
    dir.stats.delivered++;
    if (!this.opts.fragment) {
      to.emitReceive(bytes);
      return;
    }
    // Merge: anything held back from the previous delivery goes first.
    let data = bytes;
    if (dir.carry.length) {
      data = new Uint8Array(dir.carry.length + bytes.length);
      data.set(dir.carry, 0);
      data.set(bytes, dir.carry.length);
      dir.carry = new Uint8Array(0);
    }
    // Split: hand over random-sized pieces; sometimes hold the tail back so
    // it arrives glued to the next send (or on a 1 ms flush if none comes).
    let off = 0;
    while (off < data.length) {
      const size = dir.chunkRng.range(1, data.length - off);
      to.emitReceive(data.subarray(off, off + size));
      off += size;
      if (to.st !== 'connected') return;
      if (off < data.length && dir.chunkRng.chance(0.5)) {
        dir.carry = data.slice(off);
        if (!dir.flushTimer) {
          dir.flushTimer = this.timer(to, this.sched.now() + 1, () => {
            dir.flushTimer = 0;
            this.flush(to, dir);
          });
        }
        return;
      }
    }
  }

  flush(to: FakeTransport, dir: Direction): void {
    const rest = dir.carry;
    dir.carry = new Uint8Array(0);
    if (rest.length) to.emitReceive(rest);
  }
}

/** Two connected-on-demand endpoints sharing one simulated radio link. */
export function createFakeLink(config: FakeLinkConfig): FakeLink {
  const core = new LinkCore(config.scheduler, linkOptions(config.options));
  const a = new FakeTransport(core);
  const b = new FakeTransport(core);
  a.peer = b;
  b.peer = a;
  a.out = newDirection(config.seed, 0);
  b.out = newDirection(config.seed, 1);
  return {
    a,
    b,
    setOptions: (patch) => {
      core.opts = { ...core.opts, ...patch };
    },
    options: () => core.opts,
    cut: () => core.cut(a, b),
    restore: () => {
      core.cutFlag = false;
    },
    stats: () => ({ aToB: { ...a.out.stats }, bToA: { ...b.out.stats } }),
  };
}
