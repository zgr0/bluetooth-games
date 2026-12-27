import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession, type SessionFailure } from '../../protocol/session';
import type { PeerConnector } from '../../transport/Nearby';
import type { Clock, Transport } from '../../transport/Transport';
import { BYE_ACK_TIMEOUT_TICKS, PEER_BYE_LINGER_TICKS } from '../match/matchLifecycle';
import { linkStage, RECONNECTING_MS } from './linkStage';

/** From the start of one dial to the start of the next, while the friend is missing. */
export const REDIAL_MS = 1000;
/** The same once the player has been told that it did not work: spares the battery. */
export const SLOW_REDIAL_MS = 5000;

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
 * The Room's sessions, one after the other: when to open the next one, hanging
 * up, letting go, and how long the friend has not been heard. What any of it
 * means for the players is the Room's business.
 *
 * Any phone may be at the other end of a new session. It counts as the friend
 * from `accept()` on, and only then does the time since contact start again.
 *
 * Every tick: `update()`, `tidy()`, and `openWhenDue()` for as long as the
 * friend is wanted. The owner pumps `session()`.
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
  /** The friend is at the other end of the session. */
  private accepted = false;
  /** When the friend was last heard, once its session is gone. -1: there was no friend yet. */
  private contactAt = -1;
  private openedAt = 0;
  /** The next session has to wait for its turn. If not, it opens as soon as this one is gone. */
  private paced = false;
  private disposed = false;

  constructor(
    private readonly cfg: RoomLinkConfig,
    private readonly events: RoomLinkEvents
  ) {}

  /** Null between two dials, and when everything is over. */
  session(): ProtocolSession | null {
    return this.session_;
  }

  /** Once a hang-up is scheduled, the peer is no longer listened to. */
  hangingUp(): boolean {
    return this.hangupFrom >= 0;
  }

  /** The friend is there and can be talked to. */
  up(): boolean {
    return this.accepted;
  }

  /** Whoever is at the other end has proved to be the friend. */
  accept(): void {
    this.accepted = true;
  }

  /** Ms since the friend was last heard, across sessions. */
  silentMs(): number {
    if (this.accepted || this.contactAt < 0) return this.session_?.silentMs() ?? 0;
    return this.cfg.clock.now() - this.contactAt;
  }

  /**
   * The guest dials, at most once per REDIAL_MS, also when the friend was there
   * for a moment: a link that comes and goes must not keep the radio busy. A
   * session that has lasted longer is followed by a dial at once. The host
   * listens again as soon as a caller is gone, but waits as well if listening
   * itself does not work.
   */
  openWhenDue(): void {
    if (this.disposed || this.session_ !== null) return;
    const slow = this.cfg.role === 'guest' && linkStage(this.silentMs()) === 'gave_up';
    if (this.paced && this.cfg.clock.now() - this.openedAt < (slow ? SLOW_REDIAL_MS : REDIAL_MS)) return;
    this.open();
  }

  /** The player asks for another try: the friend counts as missing for RECONNECTING_MS again, and nobody waits. */
  retry(): void {
    if (this.accepted || this.contactAt < 0) return;
    this.contactAt = Math.max(this.contactAt, this.cfg.clock.now() - RECONNECTING_MS);
    const st = this.session_?.state();
    if (st === 'handshaking' || st === 'established') return; // a dial, or a caller, that may still work out
    this.paced = false;
    this.openWhenDue();
  }

  private open(): void {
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
    this.openedAt = this.cfg.clock.now();
    this.paced = this.cfg.role === 'guest';
    // Before any MatchPort exists, so the Room never misses an event because a
    // port was disposed in the middle of it. For the same reason a failure is
    // only noted here: handling it disposes the port.
    s.onFailed((f) => this.failed(f));
    s.onEstablished(() => this.events.established());
    s.onReliable((b, off, len) => this.events.reliable(b, off, len));
    s.start();
    if (!transport.connect().ok) {
      this.failed({ kind: 'connect_failed' });
      s.close();
    }
  }

  private failed(f: SessionFailure): void {
    this.lost = f;
    if (f.kind === 'connect_failed') this.paced = true;
    this.loseContact();
  }

  private loseContact(): void {
    if (!this.accepted) return;
    this.accepted = false;
    this.contactAt = this.cfg.clock.now() - this.session_!.silentMs();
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
    this.loseContact();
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
    this.disposed = true;
    this.accepted = false;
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
