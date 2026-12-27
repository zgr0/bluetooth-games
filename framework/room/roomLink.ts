import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession, type SessionFailure } from '../../protocol/session';
import type { PeerConnector } from '../../transport/Nearby';
import type { Clock, Transport } from '../../transport/Transport';
import { BYE_ACK_TIMEOUT_TICKS, PEER_BYE_LINGER_TICKS } from '../match/matchLifecycle';

/** For a session we close because the friend has stopped confirming messages, or never said hello. */
const UNRESPONSIVE: SessionFailure = { kind: 'peer_unresponsive' };

export type RoomLinkConfig = {
  role: 'host' | 'guest';
  connector: PeerConnector;
  clock: Clock;
  entropy: () => number;
};

export type RoomLinkEvents = {
  established(): void;
  reliable(bytes: Uint8Array, offset: number, length: number): void;
};

/**
 * The Room's sessions, one after the other: opening them, hanging up, and
 * letting go of them. What any of it means for the players is the Room's
 * business.
 *
 * Every tick: `update()`, then `tidy()`. The owner pumps `session()`.
 */
export class RoomLink {
  private session_: ProtocolSession | null = null;
  private transport: Transport | null = null;
  private lastTick = 0;
  /** Set by the session, handed out by the next update. */
  private lost: SessionFailure | null = null;
  /** -1: no hang-up scheduled. */
  private hangupFrom = -1;
  private hangupMin = 0;
  private hangupMax = 0;

  constructor(
    private readonly cfg: RoomLinkConfig,
    private readonly events: RoomLinkEvents
  ) {}

  /** Null when there is nothing left to tick for. */
  session(): ProtocolSession | null {
    return this.session_;
  }

  /** Once a hang-up is scheduled, the peer is no longer listened to. */
  hangingUp(): boolean {
    return this.hangupFrom >= 0;
  }

  open(): void {
    const transport = this.cfg.connector.open();
    const s = new ProtocolSession({
      transport,
      clock: this.cfg.clock,
      roleIntent: this.cfg.role === 'host' ? RoleIntent.HOST : RoleIntent.GUEST,
      entropy: this.cfg.entropy,
    });
    this.transport = transport;
    this.session_ = s;
    this.lost = null;
    this.hangupFrom = -1;
    // Before any MatchPort exists, so the Room never misses an event because a
    // port was disposed in the middle of it. For the same reason a failure is
    // only noted here: handling it disposes the port.
    s.onFailed((f) => {
      this.lost = f;
    });
    s.onEstablished(() => this.events.established());
    s.onReliable((b, off, len) => this.events.reliable(b, off, len));
    s.start();
    if (!transport.connect().ok) {
      this.lost = { kind: 'connect_failed' };
      s.close();
    }
  }

  /** Why the session has failed since the last update, if it has. */
  update(tick: number): SessionFailure | null {
    this.lastTick = tick;
    const f = this.lost;
    this.lost = null;
    return f;
  }

  /** Hang up if it is time to, and let go of a session that is over. */
  tidy(): void {
    const s = this.session_;
    if (s !== null && this.hangupFrom >= 0) {
      const waited = this.lastTick - this.hangupFrom;
      if (waited >= this.hangupMin && (s.pendingReliable() === 0 || waited >= this.hangupMax)) s.close();
    }
    this.release();
  }

  /** Hang up now, without a word. Returns why the session is over: it may have failed by itself since the last tick. */
  hangUp(): SessionFailure {
    this.session_?.close();
    return this.lost ?? UNRESPONSIVE;
  }

  /** Hang up once the peer has confirmed everything we said. */
  hangUpWhenHeard(): void {
    this.hangUpLater(0, BYE_ACK_TIMEOUT_TICKS);
  }

  /** The last session is over. `bye`: what to tell the peer first; null if it knows. */
  end(bye: Uint8Array | null): void {
    const s = this.session_;
    if (s === null) return;
    // Hanging up already, or failed and writing its REJECT: let it finish.
    if (this.hangupFrom < 0 && s.state() !== 'failed') {
      if (s.state() !== 'established') s.close();
      else if (bye === null) this.hangUpLater(PEER_BYE_LINGER_TICKS, PEER_BYE_LINGER_TICKS);
      else if (s.sendReliable(bye).ok) this.hangUpWhenHeard();
      else s.close();
    }
    this.release();
  }

  /** Drop everything now, without a goodbye. */
  dispose(): void {
    this.session_?.close();
    this.session_ = null;
    this.cfg.connector.dispose();
  }

  private hangUpLater(minTicks: number, maxTicks: number): void {
    this.hangupFrom = this.lastTick;
    this.hangupMin = minTicks;
    this.hangupMax = maxTicks;
  }

  /**
   * Let go of a session that is over. A failed one may still be writing its
   * REJECT, which tells the other phone why, so wait for the transport.
   */
  private release(): void {
    const st = this.session_?.state();
    if (st !== 'failed' && st !== 'closed') return;
    const t = this.transport!.state();
    if (t === 'connected' || t === 'connecting') return;
    this.session_ = null;
    this.transport = null;
  }
}
