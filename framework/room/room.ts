import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession, type SessionFailure } from '../../protocol/session';
import type { PeerConnector } from '../../transport/Nearby';
import type { Clock, Transport, Unsubscribe } from '../../transport/Transport';
import type { AnyGameModule, PlayerIndex } from '../gameModule';
import type { EndReason } from '../match/lobbyFsm';
import { MatchController } from '../match/matchController';
import { BYE_ACK_TIMEOUT_TICKS, PEER_BYE_LINGER_TICKS } from '../match/matchLifecycle';
import { ByeReason, MessageCodec } from '../match/messages';
import { RealtimeController } from '../match/realtimeController';
import { linkStage, type LinkStage } from './linkStage';
import { MatchPort } from './matchPort';
import { isRoomMessage, RefuseReason, RoomCodec, RoomMsgType, type RoomMsg } from './roomMessages';
import { applyResult, newSeries, type BestOf, type Series } from './series';

/** Between two rounds of a series: 3 s to look at the result. */
export const INTERMISSION_TICKS = 180;
/**
 * From an established session to an accepted hello, 5 s at most. The hello is the
 * first message and is resent several times in that span, even on a bad link.
 */
export const HELLO_TIMEOUT_TICKS = 300;

export type RoomEnd =
  | { readonly kind: 'left' }
  | { readonly kind: 'peer_left' }
  | { readonly kind: 'wrong_host' }
  | { readonly kind: 'bad_message' }
  | { readonly kind: 'refused'; readonly reason: 'wrong_code' | 'busy' }
  | { readonly kind: 'session'; readonly failure: SessionFailure };

/** Why the players are back in the lobby. */
export type RoomNotice =
  | { readonly kind: 'peer_left_match' }
  | { readonly kind: 'game_mismatch' }
  | { readonly kind: 'match_failed'; readonly reason: EndReason };

export type RoomView = {
  readonly stage: 'connecting' | 'lobby' | 'match' | 'series_over' | 'ended';
  readonly link: LinkStage;
  readonly me: PlayerIndex;
  readonly peer: { readonly nickname: string; readonly powerSave: boolean } | null;
  readonly pick: { readonly gameId: number; readonly bestOf: BestOf };
  /** The running series, or the last one. */
  readonly series: Series;
  readonly rematch: { readonly local: boolean; readonly peer: boolean };
  /** Stays until the next match starts or another notice replaces it. */
  readonly notice: RoomNotice | null;
  readonly end: RoomEnd | null;
};

export type RoomConfig = {
  role: 'host' | 'guest';
  code: string;
  clientId: number;
  nickname: string;
  powerSave: boolean;
  connector: PeerConnector;
  clock: Clock;
  entropy: () => number;
  games: readonly AnyGameModule[];
};

export type RoomMatch =
  | { readonly kind: 'turns'; readonly game: AnyGameModule; readonly ctl: MatchController<any, any, any> }
  | { readonly kind: 'realtime'; readonly game: AnyGameModule; readonly ctl: RealtimeController<any, any> };

/** A match the host has announced and the guest has not answered yet. */
type Opening = { readonly game: AnyGameModule; readonly series: Series };

const NO_REMATCH = { local: false, peer: false } as const;
const PEER_LEFT_MATCH = { kind: 'peer_left_match' } as const;
const GAME_MISMATCH = { kind: 'game_mismatch' } as const;
/** For a session we close because the friend has stopped confirming messages, or never said hello. */
const UNRESPONSIVE: SessionFailure = { kind: 'peer_unresponsive' };

/**
 * The link to the friend, from the first call to the goodbye: lobby, matches
 * and the best-of-N score. Matches come and go on one session; each gets its
 * own MatchPort.
 *
 * Call `tick()` 60 times a second for as long as `session()` is not null, also
 * after the room has ended: the goodbye still has to go out.
 *
 * No friend may be left in a match with a dead opponent. Every way a match
 * ends must therefore reach the friend as a match BYE, a lobby BYE or a closed
 * link. `settleMatch()` decides which.
 */
export class Room {
  private readonly me: PlayerIndex;
  private readonly codec = new RoomCodec();
  private readonly listeners: ((v: RoomView) => void)[] = [];
  private v: RoomView;
  /** The view the listeners know. */
  private shown: RoomView;
  private lastTick = 0;

  // --- the link ---
  private session_: ProtocolSession | null = null;
  private transport: Transport | null = null;
  /** Set by the session, handled by the next update. */
  private lost: SessionFailure | null = null;
  /** -1: no hang-up scheduled. Once it is, the peer is no longer listened to. */
  private hangupFrom = -1;
  private hangupMin = 0;
  private hangupMax = 0;
  /** Tick by which the other side must have said a proper hello. -1: no session is established. */
  private helloBy = -1;
  private powerSave: boolean;
  /** What the friend was last told; null until our hello is out. */
  private toldPowerSave: boolean | null = null;

  // --- the match ---
  private current: RoomMatch | null = null;
  private port: MatchPort | null = null;
  /** u8, wraps. Number of the latest match, announced ones included. */
  private matchNo = 0;
  private opening: Opening | null = null;
  /** This round's result is already in the series. */
  private counted = false;
  /** -1: no round is due. */
  private nextRoundAt = -1;

  constructor(private readonly cfg: RoomConfig) {
    this.me = cfg.role === 'host' ? 0 : 1;
    this.powerSave = cfg.powerSave;
    this.v = {
      stage: 'connecting',
      link: 'ok',
      me: this.me,
      peer: null,
      pick: { gameId: cfg.games[0]?.id ?? 0, bestOf: 3 },
      series: newSeries(3),
      rematch: NO_REMATCH,
      notice: null,
      end: null,
    };
    this.shown = this.v;
    this.openSession();
  }

  // --- driving -------------------------------------------------------------------

  /** The whole tick: update, then pump, even if update throws. */
  tick(tick: number): void {
    try {
      this.update(tick);
    } finally {
      this.session_?.pump(tick);
    }
  }

  private update(tick: number): void {
    this.lastTick = tick;
    if (this.session_ === null) return;

    if (this.lost !== null) {
      const f = this.lost;
      this.lost = null;
      this.sessionGone(f);
    }
    this.hangUpWhenDue(this.session_);
    this.releaseSession();
    try {
      if (this.session_ !== null && this.v.stage !== 'ended') this.updateLive(this.session_, tick);
    } finally {
      this.publish();
    }
  }

  /** What belongs to the link comes first: a game that throws must not hide it from the player. */
  private updateLive(s: ProtocolSession, tick: number): void {
    if (this.v.stage === 'connecting') {
      if (this.helloBy >= 0 && tick >= this.helloBy) this.hangUp();
      // How well we hear a caller who may be anyone is no news for the player.
      if (this.me === 0) return;
    }
    const link = linkStage(s.silentMs());
    if (link !== this.v.link) this.set({ link });
    if (this.toldPowerSave !== null && this.toldPowerSave !== this.powerSave && s.sendReliable(this.codec.status(this.powerSave)).ok) {
      this.toldPowerSave = this.powerSave;
    }

    if (this.current === null || this.port === null) return;
    if (!this.port.closed()) this.current.ctl.update(tick);
    if (this.nextRoundAt >= 0 && tick >= this.nextRoundAt) {
      this.nextRoundAt = -1;
      this.current.ctl.requestRematch();
    }
    this.settleMatch();
  }

  // --- the player's side -----------------------------------------------------------

  setPowerSave(on: boolean): void {
    // The next update tells the friend, and tries again if the channel is full.
    this.powerSave = on;
  }

  /** Host, in the lobby. False if the friend could not be told; the pick then stays as it was. */
  pickGame(gameId: number, bestOf: BestOf): boolean {
    if (!this.hostInLobby() || !this.gameOf(gameId)) return false;
    const { pick } = this.v;
    if (pick.gameId === gameId && pick.bestOf === bestOf) return true;
    if (!this.trySend(this.codec.gamePick(gameId, bestOf))) return false;
    this.set({ pick: { gameId, bestOf } });
    this.publish();
    return true;
  }

  /** Host, in the lobby. The match begins once the friend is ready for it. */
  startMatch(): boolean {
    const game = this.gameOf(this.v.pick.gameId);
    return this.hostInLobby() && game !== undefined && this.openMatch({ game, series: newSeries(this.v.pick.bestOf) });
  }

  /** Skips our intermission. The round begins when the friend's is over too. */
  nextRound(): boolean {
    return this.v.stage === 'match' && this.current !== null && this.current.ctl.requestRematch();
  }

  /** After a decided series: play another with the same settings, if both want to. */
  rematchSeries(): boolean {
    if (this.v.stage !== 'series_over' || this.v.rematch.local || !this.roundOver()) return false;
    if (!this.trySend(this.codec.seriesRematch(this.matchNo))) return false;
    this.set({ rematch: { local: true, peer: this.v.rematch.peer } });
    this.rematchIfBoth();
    this.publish();
    return true;
  }

  /** Leave the match but keep the friend. The stage changes once the friend has been told. */
  backToLobby(): void {
    if (this.v.stage !== 'match' && this.v.stage !== 'series_over') return;
    if (this.opening === null) {
      this.current?.ctl.leave();
      return;
    }
    // A rematch is announced: the old port is closed, and the friend enters the
    // new match before it hears this. So the BYE is meant for the new one.
    this.opening = null;
    if (this.sendOrHangUp(new MessageCodec().bye(ByeReason.LEAVE))) this.toLobby(null);
    this.publish();
  }

  /** Task 8: dial again now. */
  retryNow(): void {}

  /** Leave the friend. Keep ticking until `session()` is null, so that the goodbye goes out. */
  leave(): void {
    if (this.v.stage === 'ended') return;
    this.finish({ kind: 'left' }, true);
    this.publish();
  }

  /** Drop everything now, without a goodbye. */
  dispose(): void {
    this.listeners.length = 0;
    this.opening = null;
    this.dropMatch();
    this.session_?.close();
    this.session_ = null;
    this.cfg.connector.dispose();
  }

  // --- reading -------------------------------------------------------------------

  /** The same object until something in it changes. */
  view(): RoomView {
    return this.v;
  }

  onChange(cb: (v: RoomView) => void): Unsubscribe {
    this.listeners.push(cb);
    return () => {
      const i = this.listeners.indexOf(cb);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** The match on screen. Null in the lobby and once the room has ended. */
  match(): RoomMatch | null {
    return this.current;
  }

  /** Null when there is nothing left to tick for. */
  session(): ProtocolSession | null {
    return this.session_;
  }

  // --- the link --------------------------------------------------------------------

  private openSession(): void {
    const transport = this.cfg.connector.open();
    const s = new ProtocolSession({
      transport,
      clock: this.cfg.clock,
      roleIntent: this.me === 0 ? RoleIntent.HOST : RoleIntent.GUEST,
      entropy: this.cfg.entropy,
    });
    this.transport = transport;
    this.session_ = s;
    this.lost = null;
    this.hangupFrom = -1;
    this.helloBy = -1;
    this.toldPowerSave = null;
    // Before any MatchPort exists, so the Room never misses an event because a
    // port was disposed in the middle of it. For the same reason a failure is
    // only noted here: handling it disposes the port.
    s.onFailed((f) => {
      this.lost = f;
    });
    s.onEstablished(() => {
      this.helloBy = this.lastTick + HELLO_TIMEOUT_TICKS;
      if (this.me === 1) this.sendHello();
    });
    s.onReliable((b, off, len) => this.onReliable(b, off, len));
    s.start();
    if (!transport.connect().ok) {
      this.lost = { kind: 'connect_failed' };
      s.close();
    }
  }

  /** The one place that decides what a lost session means. */
  private sessionGone(failure: SessionFailure): void {
    if (this.v.stage === 'ended') return;
    // Whoever that was, it was not the friend yet: releaseSession() listens
    // again. A version mismatch is the exception, because the player can fix it.
    if (this.v.stage === 'connecting' && this.me === 0 && failure.kind !== 'version_mismatch') return;
    this.finish({ kind: 'session', failure }, false);
  }

  /**
   * Give up on this session: a message the friend needs cannot be sent, or no
   * hello came. Closing the link is the only thing the other side will notice.
   */
  private hangUp(): void {
    this.session_?.close();
    // It may have failed by itself since the last tick.
    this.sessionGone(this.lost ?? UNRESPONSIVE);
  }

  private hangUpLater(minTicks: number, maxTicks: number): void {
    this.hangupFrom = this.lastTick;
    this.hangupMin = minTicks;
    this.hangupMax = maxTicks;
  }

  private hangUpWhenDue(s: ProtocolSession): void {
    if (this.hangupFrom < 0) return;
    const waited = this.lastTick - this.hangupFrom;
    if (waited >= this.hangupMin && (s.pendingReliable() === 0 || waited >= this.hangupMax)) s.close();
  }

  /**
   * Let go of a session that is over. A failed one may still be writing its
   * REJECT, which tells the other phone why, so wait for the transport.
   */
  private releaseSession(): void {
    const st = this.session_?.state();
    if (st !== 'failed' && st !== 'closed') return;
    const t = this.transport!.state();
    if (t === 'connected' || t === 'connecting') return;
    this.session_ = null;
    this.transport = null;
    if (this.v.stage === 'connecting') this.openSession(); // only a host gets here
  }

  /** End the room. `bye`: the friend does not know yet. */
  private finish(end: RoomEnd, bye: boolean): void {
    this.opening = null;
    this.dropMatch();
    this.set({ stage: 'ended', end });
    const s = this.session_;
    if (s === null) return;
    // Hanging up already, or failed and writing its REJECT: let it finish.
    if (this.hangupFrom < 0 && s.state() !== 'failed') {
      if (s.state() !== 'established') s.close();
      else if (!bye) this.hangUpLater(PEER_BYE_LINGER_TICKS, PEER_BYE_LINGER_TICKS);
      else if (s.sendReliable(this.codec.bye()).ok) this.hangUpLater(0, BYE_ACK_TIMEOUT_TICKS);
      else s.close();
    }
    this.releaseSession();
  }

  // --- messages ----------------------------------------------------------------------

  private trySend(bytes: Uint8Array): boolean {
    return this.session_ !== null && this.session_.sendReliable(bytes).ok;
  }

  /** For a message the friend waits for: without it, only a closed link can help. */
  private sendOrHangUp(bytes: Uint8Array): boolean {
    if (this.trySend(bytes)) return true;
    this.hangUp();
    return false;
  }

  private sendHello(): void {
    const { code, clientId, nickname } = this.cfg;
    this.toldPowerSave = this.powerSave;
    this.sendOrHangUp(this.codec.hello(code, clientId, this.powerSave, nickname));
  }

  private onReliable(bytes: Uint8Array, offset: number, length: number): void {
    // Messages that waited for a lost one arrive together with it, also behind
    // the one that made us hang up.
    if (this.v.stage === 'ended' || this.hangupFrom >= 0 || this.session_?.state() !== 'established') return;
    if (length > 0 && !isRoomMessage(bytes[offset]!)) {
      // Without an open port it is the rest of a match we have already left.
      this.port?.deliver(bytes, offset, length);
      return;
    }
    const m = this.codec.decode(bytes, offset, length);
    const bad = m === null || !this.fromRightRole(m);
    if (this.me === 0 && this.v.stage === 'connecting' && (bad || m.type === RoomMsgType.ROOM_BYE)) {
      // RFCOMM is insecure here: any phone in range can call. Until one has said
      // a proper hello, it may not end the room, only lose its call.
      this.hangUp();
    } else if (bad) {
      this.finish({ kind: 'bad_message' }, true);
    } else {
      this.onRoomMessage(m);
    }
  }

  /** What no build of ours sends in the other phone's role. Anything else can at worst be late. */
  private fromRightRole(m: RoomMsg): boolean {
    const byHost = this.me === 1;
    switch (m.type) {
      case RoomMsgType.GAME_PICK:
      case RoomMsgType.MATCH_OPEN:
        return byHost;
      case RoomMsgType.MATCH_READY:
        return !byHost;
      case RoomMsgType.ROOM_REFUSE:
        return byHost === (m.reason !== RefuseReason.GAME_MISMATCH);
      default:
        return true;
    }
  }

  private onRoomMessage(m: RoomMsg): void {
    if (m.type === RoomMsgType.ROOM_BYE) return this.finish({ kind: 'peer_left' }, false);
    if (m.type === RoomMsgType.ROOM_HELLO) return this.onHello(m);
    if (m.type === RoomMsgType.ROOM_REFUSE) return this.onRefuse(m.reason);
    const { stage, peer, pick, rematch } = this.v;
    if (stage === 'connecting' || peer === null) return; // nobody has said hello

    switch (m.type) {
      case RoomMsgType.ROOM_STATUS:
        if (m.powerSave !== peer.powerSave) this.set({ peer: { nickname: peer.nickname, powerSave: m.powerSave } });
        return;

      case RoomMsgType.GAME_PICK:
        if (m.gameId !== pick.gameId || m.bestOf !== pick.bestOf) this.set({ pick: { gameId: m.gameId, bestOf: m.bestOf } });
        return;

      case RoomMsgType.MATCH_OPEN: {
        // Accepted in any stage. If it crossed our "back to lobby", the host
        // waits for an answer all the same.
        const game = this.gameOf(m.gameId);
        if (!game || game.version !== m.gameVersion) {
          if (this.sendOrHangUp(this.codec.refuse(RefuseReason.GAME_MISMATCH))) this.toLobby(GAME_MISMATCH);
          return;
        }
        this.matchNo = m.matchNo;
        this.beginMatch({ game, series: newSeries(m.bestOf, [m.winsHost, m.winsGuest]) });
        // Only now: MATCH_START may follow at once, and must find the match.
        this.sendOrHangUp(this.codec.matchReady(m.matchNo));
        return;
      }

      case RoomMsgType.MATCH_READY:
        if (this.opening !== null && m.matchNo === this.matchNo) this.beginMatch(this.opening);
        return;

      case RoomMsgType.SERIES_REMATCH:
        // In stage `match` it is early: the friend saw the last round end before
        // us. It is never sent again, so remember it.
        if (stage === 'lobby' || m.matchNo !== this.matchNo || rematch.peer) return;
        this.set({ rematch: { local: rematch.local, peer: true } });
        this.rematchIfBoth();
        return;
    }
  }

  private onHello(m: Extract<RoomMsg, { type: typeof RoomMsgType.ROOM_HELLO }>): void {
    if (this.v.stage !== 'connecting') return;
    if (m.code !== this.cfg.code) {
      if (this.me === 1) return this.finish({ kind: 'wrong_host' }, true);
      // Not our friend. Say so, hang up, and wait for the next caller.
      if (this.trySend(this.codec.refuse(RefuseReason.WRONG_CODE))) this.hangUpLater(0, BYE_ACK_TIMEOUT_TICKS);
      else this.session_?.close();
      return;
    }
    this.set({ stage: 'lobby', peer: { nickname: m.nickname, powerSave: m.powerSave } });
    if (this.me === 1) return;
    this.sendHello();
    this.sendOrHangUp(this.codec.gamePick(this.v.pick.gameId, this.v.pick.bestOf));
  }

  private onRefuse(reason: number): void {
    if (reason !== RefuseReason.GAME_MISMATCH) {
      this.finish({ kind: 'refused', reason: reason === RefuseReason.BUSY ? 'busy' : 'wrong_code' }, false);
    } else if (this.opening !== null) {
      this.toLobby(GAME_MISMATCH);
    }
  }

  // --- matches -------------------------------------------------------------------------

  /** Host: announce the next match. The stage stays as it is until the guest answers. */
  private openMatch(o: Opening): boolean {
    const no = (this.matchNo + 1) & 0xff;
    const { bestOf, wins } = o.series;
    if (!this.trySend(this.codec.matchOpen(no, o.game.id, o.game.version, bestOf, wins[0], wins[1]))) return false;
    this.matchNo = no;
    this.opening = o;
    return true;
  }

  private beginMatch(o: Opening): void {
    // The old port must be closed before the new match can send anything.
    this.dropMatch();
    this.opening = null;
    const port = new MatchPort(this.session_!, this.matchNo);
    const { game } = o;
    const match: RoomMatch = game.realtime
      ? { kind: 'realtime', game, ctl: new RealtimeController(port, game, this.cfg.clock, { mode: 'rollback' }) }
      : { kind: 'turns', game, ctl: new MatchController(port, game) };
    this.port = port;
    this.current = match;
    this.counted = false;
    // Not polled: a listener may ask for the next round before our next tick,
    // and the result of this one would be gone.
    match.ctl.onChange(() => this.onMatchChange(match));
    this.set({ stage: 'match', series: o.series, rematch: NO_REMATCH, notice: null });
  }

  /** Runs inside the controller, so it only takes notes. Listeners hear of it on the next tick. */
  private onMatchChange(match: RoomMatch): void {
    if (match !== this.current) return;
    const p = match.ctl.snapshot().phase;
    if (p.kind === 'playing') {
      this.counted = false;
      this.nextRoundAt = -1;
    } else if (p.kind === 'round_over' && !this.counted) {
      this.counted = true;
      const series = applyResult(this.v.series, p.result);
      if (series.winner !== null) {
        this.set({ series, stage: 'series_over' });
      } else {
        this.set({ series });
        this.nextRoundAt = this.lastTick + INTERMISSION_TICKS;
      }
    }
  }

  /**
   * If the match is over for good, decide where the players go. The port says
   * whether the friend knows: without a BYE it still sees a running match.
   */
  private settleMatch(): void {
    if (this.current === null || this.port === null || !this.port.closed()) return;
    const p = this.current.ctl.snapshot().phase;
    // Not ended: we closed the port ourselves to open a rematch.
    if (p.kind !== 'ended') return;
    if (p.reason.kind === 'bad_message') return this.finish({ kind: 'bad_message' }, true);
    if (!this.port.byePassed()) return this.hangUp();
    switch (p.reason.kind) {
      case 'left':
        return this.toLobby(null);
      case 'peer_left':
        return this.toLobby(PEER_LEFT_MATCH);
      case 'game_mismatch':
        return this.toLobby(GAME_MISMATCH);
      default:
        return this.toLobby({ kind: 'match_failed', reason: p.reason });
    }
  }

  private toLobby(notice: RoomNotice | null): void {
    this.opening = null;
    this.dropMatch();
    this.set({ stage: 'lobby', rematch: NO_REMATCH, notice });
  }

  private dropMatch(): void {
    this.current?.ctl.dispose();
    this.port?.dispose();
    this.current = null;
    this.port = null;
    this.nextRoundAt = -1;
  }

  private rematchIfBoth(): void {
    const { stage, rematch, series } = this.v;
    if (this.me !== 0 || stage !== 'series_over' || !rematch.local || !rematch.peer || !this.roundOver()) return;
    // Both have seen the last round end, so nobody needs the old match any more.
    // Closed now, it cannot send a BYE behind MATCH_OPEN, where the friend would
    // take it for the new match's; and a BYE from the friend, who may be leaving
    // at this moment, no longer matters: it answers MATCH_OPEN in any case.
    this.port!.close();
    if (!this.openMatch({ game: this.current!.game, series: newSeries(series.bestOf) })) this.hangUp();
  }

  // --- small helpers ---------------------------------------------------------------------

  private hostInLobby(): boolean {
    return this.me === 0 && this.v.stage === 'lobby' && this.opening === null && this.session_ !== null;
  }

  /** The match is alive and between rounds. */
  private roundOver(): boolean {
    return this.current?.ctl.snapshot().phase.kind === 'round_over';
  }

  private gameOf(id: number): AnyGameModule | undefined {
    return this.cfg.games.find((g) => g.id === id);
  }

  private set(patch: Partial<RoomView>): void {
    const next = { ...this.v, ...patch };
    const keys = Object.keys(patch) as (keyof RoomView)[];
    if (keys.some((k) => next[k] !== this.v[k])) this.v = next;
  }

  /**
   * Tell the listeners, if there is news. Only called where nothing is half
   * done: they may give commands. If one does, the nested call has told
   * everybody the newest view, so the outer one stops.
   */
  private publish(): void {
    const v = this.v;
    if (v === this.shown) return;
    this.shown = v;
    for (const cb of this.listeners.slice()) {
      if (this.shown !== v) return;
      cb(v);
    }
  }
}
