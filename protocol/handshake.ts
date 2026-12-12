import type { DecodedPacket } from './codec';
import { encodeHello, encodeReady, encodeReject, encodeWelcome } from './codec';
import { PacketType, RejectReason, RoleIntent, type RoleIntentId } from './constants';

export const HELLO_RESEND_MS = 250;
export const HANDSHAKE_TIMEOUT_MS = 5000;

export type Role = 'host' | 'guest';

export type HandshakeFailure =
  | { readonly kind: 'version_mismatch'; readonly localVersion: number; readonly remoteVersion: number }
  | { readonly kind: 'role_conflict' }
  | { readonly kind: 'seed_mismatch' }
  | { readonly kind: 'not_a_peer' }
  | { readonly kind: 'rejected'; readonly reason: number }
  | { readonly kind: 'handshake_timeout' };

export type HandshakeState = 'idle' | 'hello' | 'await_welcome' | 'await_ready' | 'established' | 'failed';

export type HandshakeConfig = {
  version: number;
  roleIntent: RoleIntentId;
  /** Source of u32 nonces. Production: crypto RNG. Tests: seeded. */
  entropy: () => number;
};

/** Shared PRNG seed from both nonces. Never 0: xorshift32 is stuck at 0. */
export function mixSeed(hostNonce: number, guestNonce: number): number {
  let h = (Math.imul(hostNonce ^ 0x9e3779b9, 0x85ebca6b) ^ guestNonce) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h || 1;
}

/**
 * Connection handshake. Pure state machine: packets and time go in, frames
 * come out of `poll`. It never touches the transport.
 *
 *   both:  HELLO(magic, version, roleIntent, nonce)  — resent every 250 ms
 *   host:  WELCOME(seed)                             — resent every 250 ms until READY
 *   guest: READY(seed)                               — sent for every WELCOME
 *
 * Version is checked before anything else, and a mismatch is final: we send
 * REJECT(VERSION, ourVersion) and fail. Nothing past `established` is ever
 * reachable on a version mismatch — the protocol never half-connects.
 */
export class Handshake {
  private st: HandshakeState = 'idle';
  private fail: HandshakeFailure | null = null;
  private myNonce = 0;
  private peerNonce = 0;
  private myRole: Role | null = null;
  private sharedSeed = 0;
  private startedAt = 0;
  private resendAt = 0;
  private rejectPending = 0;
  private readyPending = false;
  private helloEcho = false;

  constructor(private readonly cfg: HandshakeConfig) {}

  state(): HandshakeState {
    return this.st;
  }

  failure(): HandshakeFailure | null {
    return this.fail;
  }

  role(): Role | null {
    return this.myRole;
  }

  seed(): number {
    return this.sharedSeed;
  }

  start(now: number): void {
    if (this.st !== 'idle') return;
    this.myNonce = this.cfg.entropy() >>> 0;
    this.startedAt = now;
    this.resendAt = now;
    this.st = 'hello';
  }

  /**
   * A frame the codec refused before the handshake finished: whatever is on
   * the other end does not speak this protocol (any version of it).
   */
  onCodecError(): void {
    if (this.st === 'established' || this.st === 'failed') return;
    this.failWith({ kind: 'not_a_peer' });
  }

  onPacket(p: Readonly<DecodedPacket>, now: number): void {
    if (this.st === 'idle' || this.st === 'failed') return;
    switch (p.type) {
      case PacketType.HELLO:
        return this.onHello(p, now);
      case PacketType.WELCOME:
        return this.onWelcome(p.seed);
      case PacketType.READY:
        if (this.st === 'await_ready') {
          if (p.seed === this.sharedSeed) this.st = 'established';
          else this.reject(RejectReason.SEED_MISMATCH, { kind: 'seed_mismatch' });
        }
        return;
      case PacketType.REJECT:
        return this.onReject(p.reason, p.senderVersion);
    }
  }

  /**
   * Writes the frame the handshake wants sent now into `buf` and returns its
   * length, or 0. Also where the overall timeout fires.
   */
  poll(now: number, buf: Uint8Array, seq: number, tick: number): number {
    const r = this.takeReject(buf, seq, tick);
    if (r > 0) return r;
    if (this.readyPending) {
      this.readyPending = false;
      return encodeReady(buf, seq, tick, this.sharedSeed);
    }
    if (this.helloEcho && this.st === 'await_ready') {
      this.helloEcho = false;
      return encodeHello(buf, seq, tick, this.cfg.version, this.cfg.roleIntent, this.myNonce);
    }
    if (this.st !== 'hello' && this.st !== 'await_welcome' && this.st !== 'await_ready') return 0;
    if (now - this.startedAt >= HANDSHAKE_TIMEOUT_MS) {
      this.failWith({ kind: 'handshake_timeout' });
      return 0;
    }
    if (now < this.resendAt) return 0;
    this.resendAt = now + HELLO_RESEND_MS;
    if (this.st === 'await_ready') return encodeWelcome(buf, seq, tick, this.sharedSeed);
    return encodeHello(buf, seq, tick, this.cfg.version, this.cfg.roleIntent, this.myNonce);
  }

  /** Only the owed REJECT, if any — never HELLO/WELCOME/READY. For hanging up. */
  takeReject(buf: Uint8Array, seq: number, tick: number): number {
    if (!this.rejectPending) return 0;
    const reason = this.rejectPending;
    this.rejectPending = 0;
    return encodeReject(buf, seq, tick, reason, this.cfg.version);
  }

  private onHello(p: Readonly<DecodedPacket>, now: number): void {
    if (p.version !== this.cfg.version) {
      this.reject(RejectReason.VERSION, {
        kind: 'version_mismatch',
        localVersion: this.cfg.version,
        remoteVersion: p.version,
      });
      return;
    }
    if (p.roleIntent > RoleIntent.GUEST) {
      this.failWith({ kind: 'not_a_peer' });
      return;
    }
    if (this.st === 'await_ready') {
      // The guest is still saying HELLO, so it may never have heard ours —
      // WELCOME alone cannot tell it who we are. Answer with HELLO.
      this.helloEcho = true;
      return;
    }
    if (this.st !== 'hello') return; // roles already settled; resends cover the rest
    const role = this.resolveRole(p.roleIntent, p.nonce);
    if (role === 'conflict') {
      this.reject(RejectReason.ROLE_CONFLICT, { kind: 'role_conflict' });
      return;
    }
    if (role === 'retry') {
      // Both picked ANY and drew the same nonce: draw again, say HELLO now.
      this.myNonce = this.cfg.entropy() >>> 0;
      this.resendAt = now;
      return;
    }
    this.myRole = role;
    this.peerNonce = p.nonce;
    this.sharedSeed = role === 'host' ? mixSeed(this.myNonce, this.peerNonce) : mixSeed(this.peerNonce, this.myNonce);
    this.st = role === 'host' ? 'await_ready' : 'await_welcome';
    // Host: WELCOME right away. Guest: keep HELLO on its timer in case the
    // host never got ours.
    if (role === 'host') this.resendAt = now;
  }

  private onWelcome(seed: number): void {
    if (this.st !== 'await_welcome' && !(this.st === 'established' && this.myRole === 'guest')) {
      // WELCOME while we are host, or before we know roles: both sides think
      // they host, or the peer skipped the HELLO exchange.
      if (this.myRole === 'host') this.reject(RejectReason.ROLE_CONFLICT, { kind: 'role_conflict' });
      return;
    }
    if (seed !== this.sharedSeed) {
      this.reject(RejectReason.SEED_MISMATCH, { kind: 'seed_mismatch' });
      return;
    }
    // READY for every WELCOME: if our READY was lost, the host resends WELCOME.
    this.readyPending = true;
    this.st = 'established';
  }

  private onReject(reason: number, senderVersion: number): void {
    switch (reason) {
      case RejectReason.VERSION:
        this.failWith({ kind: 'version_mismatch', localVersion: this.cfg.version, remoteVersion: senderVersion });
        return;
      case RejectReason.ROLE_CONFLICT:
        this.failWith({ kind: 'role_conflict' });
        return;
      case RejectReason.SEED_MISMATCH:
        this.failWith({ kind: 'seed_mismatch' });
        return;
      default:
        this.failWith({ kind: 'rejected', reason });
    }
  }

  private resolveRole(peerIntent: number, peerNonce: number): Role | 'conflict' | 'retry' {
    const mine = this.cfg.roleIntent;
    if (mine === RoleIntent.HOST) return peerIntent === RoleIntent.HOST ? 'conflict' : 'host';
    if (mine === RoleIntent.GUEST) return peerIntent === RoleIntent.GUEST ? 'conflict' : 'guest';
    if (peerIntent === RoleIntent.HOST) return 'guest';
    if (peerIntent === RoleIntent.GUEST) return 'host';
    if (this.myNonce === peerNonce) return 'retry';
    return this.myNonce > peerNonce ? 'host' : 'guest';
  }

  private reject(reason: number, failure: HandshakeFailure): void {
    this.rejectPending = reason;
    this.failWith(failure);
  }

  private failWith(f: HandshakeFailure): void {
    this.fail = f;
    this.st = 'failed';
    this.readyPending = false;
  }
}
