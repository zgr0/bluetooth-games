import type { ProtocolSession, SessionFailure } from '../../protocol/session';
import type { PeerConnector } from '../../transport/Nearby';
import type { Clock, Unsubscribe } from '../../transport/Transport';
import type { AnyGameModule, PlayerIndex } from '../gameModule';
import type { EndReason } from '../match/lobbyFsm';
import { MatchController } from '../match/matchController';
import { ByeReason, MessageCodec, MsgType } from '../match/messages';
import { RealtimeController } from '../match/realtimeController';
import { linkStage, type LinkStage } from './linkStage';
import { MatchPort } from './matchPort';
import { RoomLink } from './roomLink';
import { isRoomMessage, RefuseReason, RoomCodec, RoomMsgType, type RefuseReasonId, type RoomMsg } from './roomMessages';
import { applyResult, newSeries, type BestOf, type Series } from './series';

export { REDIAL_MS, SLOW_REDIAL_MS } from './roomLink';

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

/**
 * What the two want to play next, by game id. Null: nothing chosen since the last
 * match. Once both name the same game, its match starts. The rounds are the host's.
 */
export type Pick = { readonly mine: number | null; readonly theirs: number | null; readonly bestOf: BestOf };

export type RoomView = {
  readonly stage: 'connecting' | 'lobby' | 'match' | 'series_over' | 'ended';
  /** How long the friend has not been heard, for the player to read. A dropped socket shows here only after 2 s. */
  readonly link: LinkStage;
  /**
   * The friend can be told something right now: the socket is up, and both phones
   * know where they are. False from the tick after a drop until the host's first
   * word on the next session, and at the very start until the guest has that
   * word. Still true while a connected friend has merely gone quiet: see `link`.
   */
  readonly reachable: boolean;
  readonly me: PlayerIndex;
  readonly peer: { readonly nickname: string; readonly powerSave: boolean } | null;
  readonly pick: Pick;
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
  /**
   * Random u32s. Games with secrets draw their nonces from here, so on a real
   * phone this must be a secure source (SecureRandom). With Math.random or a
   * seeded PRNG the friend could work the nonce out, one of these numbers being
   * in every handshake, and then try all secrets against the digest.
   */
  entropy: () => number;
  games: readonly AnyGameModule[];
};

export type RoomMatch =
  | { readonly kind: 'turns'; readonly game: AnyGameModule; readonly ctl: MatchController<any, any, any, any> }
  | { readonly kind: 'realtime'; readonly game: AnyGameModule; readonly ctl: RealtimeController<any, any> };

type Listener = { readonly tell: (v: RoomView) => void };

/** A match the host has announced and the guest has not answered yet. */
type Opening = { readonly game: AnyGameModule; readonly series: Series };

const NO_REMATCH = { local: false, peer: false } as const;
const PEER_LEFT_MATCH = { kind: 'peer_left_match' } as const;
const GAME_MISMATCH = { kind: 'game_mismatch' } as const;

/** What a guest dials again after, to join (JoinFlow) or to get its friend back. Anything else will not get better by itself. */
export const TRY_AGAIN: ReadonlySet<SessionFailure['kind']> = new Set([
  'link_lost',
  'peer_timeout',
  'peer_unresponsive',
  'write_stalled',
  'protocol_error',
  'connect_failed',
  'handshake_timeout',
] as const);

/**
 * The link to the friend, from the first call to the goodbye: lobby, matches
 * and the best-of-N score. Matches come and go on one session; each gets its
 * own MatchPort.
 *
 * Call `tick()` 60 times a second for as long as the stage is not `ended` or
 * `session()` is not null. While the friend is missing there is no session
 * between two dials, and after the end the goodbye still has to go out.
 *
 * No friend may be left in a match with a dead opponent. Every way a match
 * ends must therefore reach the friend as a match BYE, a lobby BYE or a closed
 * link. `settleMatch()` decides which.
 *
 * Once the two have met, a lost session does not end the room. The view stays
 * as it is, except for `link`, and RoomLink gets the friend back. Then the host
 * says where both go on (`land()`), because the phones may have seen different
 * things last. Until then the player can only leave or try again.
 */
export class Room {
  private readonly me: PlayerIndex;
  private readonly codec = new RoomCodec();
  private readonly listeners: Listener[] = [];
  private v: RoomView;
  /** The view the listeners know. */
  private shown: RoomView;
  private shownMatch: RoomMatch | null = null;
  private lastTick = 0;

  // --- the link ---
  private readonly link: RoomLink;
  /** Tick by which the other side must have said a proper hello. Counts from an established session to `link.up()`. */
  private helloBy = 0;
  /** Host: the phone that may come back. */
  private friendId = 0;
  /** The host has said, on this session, where both phones are. */
  private landed = false;
  private powerSave: boolean;
  /** What the friend was last told. */
  private toldPowerSave: boolean;

  // --- the match ---
  private current: RoomMatch | null = null;
  /** Null without a match, and when its session is gone: `current` is then only there to be looked at. */
  private port: MatchPort | null = null;
  /** u8, wraps. Number of the latest match, announced ones included. */
  private matchNo = 0;
  private opening: Opening | null = null;
  /** Host: the guest has not answered the latest MATCH_OPEN. Also true if we have gone back to the lobby meanwhile. */
  private answerDue = false;
  /** Of the latest match, for the next one in its series and for a rematch. */
  private game: AnyGameModule | null = null;
  /** This round's result is already in the series. */
  private counted = false;
  /** -1: no round is due. */
  private nextRoundAt = -1;

  constructor(private readonly cfg: RoomConfig) {
    this.me = cfg.role === 'host' ? 0 : 1;
    this.powerSave = cfg.powerSave;
    this.toldPowerSave = cfg.powerSave;
    this.v = {
      stage: 'connecting',
      link: 'ok',
      reachable: false,
      me: this.me,
      peer: null,
      pick: { mine: null, theirs: null, bestOf: 3 },
      series: newSeries(3),
      rematch: NO_REMATCH,
      notice: null,
      end: null,
    };
    this.shown = this.v;
    this.link = new RoomLink(cfg, {
      established: () => {
        this.helloBy = this.lastTick + HELLO_TIMEOUT_TICKS;
        if (this.me === 1) this.sendHello();
      },
      reliable: (b, off, len) => this.onReliable(b, off, len),
    });
    this.link.openWhenDue();
  }

  // --- driving -------------------------------------------------------------------

  /** The whole tick: update, then pump, even if update throws. */
  tick(tick: number): void {
    try {
      this.update(tick);
    } finally {
      this.link.session()?.pump(tick);
    }
  }

  private update(tick: number): void {
    this.lastTick = tick;
    const lost = this.link.update(tick);
    if (lost !== null) this.sessionGone(lost);
    this.link.tidy();
    try {
      if (this.v.stage === 'ended') return;
      this.link.openWhenDue();
      // First, so that a game that throws cannot hide a dying link from the player.
      this.updateLink(tick);
      this.updateMatch(tick);
      this.startIfAgreed();
    } finally {
      this.publish();
    }
  }

  private updateLink(tick: number): void {
    if (!this.link.up() && this.link.session()?.state() === 'established' && tick >= this.helloBy) this.hangUp();
    // How well we hear a first caller, who may be anyone, is no news for the player.
    if (this.me === 0 && this.v.stage === 'connecting') return;
    const link = linkStage(this.link.silentMs());
    if (link !== this.v.link) this.set({ link }); // asked first: set() allocates, and this runs on every tick
    if (this.link.up() && this.toldPowerSave !== this.powerSave && this.trySend(this.codec.status(this.powerSave))) {
      this.toldPowerSave = this.powerSave;
    }
  }

  private updateMatch(tick: number): void {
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
    // If the friend is missing, our next hello does.
    this.powerSave = on;
  }

  /**
   * In the lobby. The match starts by itself once both have chosen the same game;
   * until then either may choose another one. False if the friend could not be
   * told; the choice then stays as it was.
   */
  chooseGame(gameId: number): boolean {
    if (!this.canChoose() || !this.gameOf(gameId)) return false;
    return this.pickAnew({ ...this.v.pick, mine: gameId });
  }

  /** Host, in the lobby: the length of the next series. False as for `chooseGame`. */
  setRounds(bestOf: BestOf): boolean {
    if (this.me !== 0 || !this.canChoose()) return false;
    return this.pickAnew({ ...this.v.pick, bestOf });
  }

  private pickAnew(pick: Pick): boolean {
    if (same(pick, this.v.pick)) return true;
    if (!this.trySend(this.pickMessage(pick))) return false;
    this.set({ pick });
    this.publish();
    return true;
  }

  /** Skips our intermission. The round begins when the friend's is over too. */
  nextRound(): boolean {
    return this.v.stage === 'match' && this.port !== null && this.current!.ctl.requestRematch();
  }

  /** After a decided series: play another with the same settings, if both want to. */
  rematchSeries(): boolean {
    if (this.v.stage !== 'series_over' || this.v.rematch.local || !this.settled() || !this.roundOver()) return false;
    if (!this.trySend(this.codec.seriesRematch(this.matchNo))) return false;
    this.set({ rematch: { local: true, peer: this.v.rematch.peer } });
    this.rematchIfBoth();
    this.publish();
    return true;
  }

  /** Leave the match but keep the friend. The stage changes once the friend has been told. */
  backToLobby(): void {
    if ((this.v.stage !== 'match' && this.v.stage !== 'series_over') || !this.settled()) return;
    if (this.opening === null && this.port !== null) {
      this.current!.ctl.leave();
      return;
    }
    // No match of ours can say it. Either the next one is only announced: the
    // friend enters it before it hears this, so the BYE is meant for that one.
    // Or we came back to a decided series, and neither phone has a match.
    this.toLobby(null);
    this.sendOrHangUp(new MessageCodec().bye(ByeReason.LEAVE));
    this.publish();
  }

  /** Does nothing while the friend is there. If it is missing: dial now, and give it another 25 s before giving up. */
  retryNow(): void {
    if (this.v.stage === 'ended' || this.v.stage === 'connecting') return;
    this.link.retry();
    this.set({ link: linkStage(this.link.silentMs()) });
    this.publish();
  }

  /** Leave the friend, also a missing one. Keep ticking until `session()` is null, so that the goodbye goes out. */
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
    this.link.dispose();
  }

  // --- reading -------------------------------------------------------------------

  /** The same object until something in it changes. */
  view(): RoomView {
    return this.v;
  }

  /**
   * Every news, once and in order, for whoever does not look at `view()` on each
   * tick. The app does look (ShellHost), so today only the tests use this: they
   * would not see what changes and changes back between two looks.
   */
  onChange(cb: (v: RoomView) => void): Unsubscribe {
    const l: Listener = { tell: cb };
    this.listeners.push(l);
    return () => {
      const i = this.listeners.indexOf(l);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /**
   * The match on screen. While the link is down it is the dead one, which can
   * only be looked at. Null in the lobby, once the room has ended, and in
   * `series_over` if the phones have lost each other since.
   */
  match(): RoomMatch | null {
    return this.current;
  }

  /** Null between two dials, and once the last goodbye is out. */
  session(): ProtocolSession | null {
    return this.link.session();
  }

  // --- the link --------------------------------------------------------------------

  /** The one place that decides what a lost session means. */
  private sessionGone(failure: SessionFailure): void {
    const { stage } = this.v;
    if (stage === 'ended') return;
    if (stage === 'connecting') {
      // Whoever called the host, it was not the friend yet: it listens again. A
      // version mismatch is the exception, because the player can fix it.
      if (this.me === 1 || failure.kind === 'version_mismatch') this.finish({ kind: 'session', failure }, false);
      return;
    }
    this.suspendMatch();
    // The host goes on listening whatever happens: only strangers can fail in
    // other ways, since the friend has got in before.
    if (this.me === 1 && !TRY_AGAIN.has(failure.kind)) this.finish({ kind: 'session', failure }, false);
  }

  /** The match has died with its session. Its controller stays on screen until `land()` leads to another one. */
  private suspendMatch(): void {
    if (this.port === null) return;
    const p = this.current!.ctl.snapshot().phase;
    if (p.kind === 'ended') this.matchEnded(p.reason);
    this.port?.dispose();
    this.port = null;
    this.current?.ctl.dispose();
  }

  /**
   * Give up on this session: a message the friend needs cannot be sent, or no
   * hello came. Closing the link is the only thing the other side will notice.
   */
  private hangUp(): void {
    this.sessionGone(this.link.hangUp());
  }

  /** End the room. `bye`: the friend does not know yet. */
  private finish(end: RoomEnd, bye: boolean): void {
    if (this.v.stage === 'ended') return;
    this.opening = null;
    this.dropMatch();
    this.set({ stage: 'ended', end });
    this.link.end(bye ? this.codec.bye() : null);
  }

  // --- messages ----------------------------------------------------------------------

  private trySend(bytes: Uint8Array): boolean {
    return this.link.session()?.sendReliable(bytes).ok === true;
  }

  /** For a message the friend waits for: without it, only a closed link can help. */
  private sendOrHangUp(bytes: Uint8Array): boolean {
    if (this.trySend(bytes)) return true;
    this.hangUp();
    return false;
  }

  /** What the friend has to know of our side of `pick`. A guest has nothing to say before it has chosen. */
  private pickMessage({ mine, bestOf }: Pick): Uint8Array {
    return this.me === 0 ? this.codec.gamePick(mine, bestOf) : this.codec.gameChoice(mine!);
  }

  private sendHello(): boolean {
    const { code, clientId, nickname } = this.cfg;
    this.toldPowerSave = this.powerSave;
    return this.sendOrHangUp(this.codec.hello(code, clientId, this.powerSave, nickname));
  }

  private onReliable(bytes: Uint8Array, offset: number, length: number): void {
    // Messages that waited for a lost one arrive together with it, also behind
    // the one that made us hang up.
    if (this.v.stage === 'ended' || this.link.hangingUp() || this.link.session()?.state() !== 'established') return;
    if (length > 0 && !isRoomMessage(bytes[offset]!)) {
      if (this.port !== null) this.port.deliver(bytes, offset, length);
      // A decided series without a match: the friend goes back to the lobby. If
      // we have announced a rematch, it will find that and answer it instead.
      else if (bytes[offset] === MsgType.BYE && this.link.up() && this.v.stage === 'series_over' && this.opening === null) {
        this.toLobby(PEER_LEFT_MATCH);
      }
      // Anything else is the rest of a match we have already left.
      return;
    }
    const m = this.codec.decode(bytes, offset, length);
    const bad = m === null || !this.fromRightRole(m);
    if (this.me === 0 && !this.link.up() && (bad || m.type === RoomMsgType.ROOM_BYE)) {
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
      case RoomMsgType.GAME_CHOICE:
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
    if (m.type === RoomMsgType.ROOM_REFUSE && m.reason !== RefuseReason.GAME_MISMATCH) {
      return this.finish({ kind: 'refused', reason: m.reason === RefuseReason.BUSY ? 'busy' : 'wrong_code' }, false);
    }
    const { stage, peer, rematch, pick } = this.v;
    if (!this.link.up() || peer === null) return; // nobody has said hello

    switch (m.type) {
      case RoomMsgType.ROOM_STATUS:
        this.set({ peer: { nickname: peer.nickname, powerSave: m.powerSave } });
        return;

      case RoomMsgType.GAME_PICK:
        // The first word after a reconnect, so the host is in the lobby.
        if (!this.landed && stage !== 'lobby') this.toLobby(PEER_LEFT_MATCH);
        this.set({ pick: { ...pick, theirs: m.gameId, bestOf: m.bestOf } });
        // On a new session the host does not know our choice any more.
        if (!this.landed && pick.mine !== null) this.sendOrHangUp(this.pickMessage(pick));
        this.landed = true;
        return;

      case RoomMsgType.GAME_CHOICE:
        // In any stage: right behind the BYE of a guest who has left the match, it
        // comes before we are in the lobby ourselves.
        this.set({ pick: { ...pick, theirs: m.gameId } });
        return;

      case RoomMsgType.ROOM_REFUSE:
        if (!this.answerDue) return;
        this.answerDue = false;
        if (this.opening === null) return this.forgetTheirs();
        this.forgetPicks();
        this.toLobby(GAME_MISMATCH);
        return;

      case RoomMsgType.MATCH_OPEN: {
        this.landed = true;
        // The host forgets them too, whatever we make of this match. The rounds may
        // have been lost with the old session.
        this.set({ pick: { mine: null, theirs: null, bestOf: m.bestOf } });
        const series = newSeries(m.bestOf, [m.winsHost, m.winsGuest]);
        if (series.winner !== null) {
          this.matchNo = m.matchNo;
          this.showResult(series);
          return;
        }
        // Accepted in any stage. If it crossed our "back to lobby", the host
        // waits for an answer all the same.
        const game = this.gameOf(m.gameId);
        if (!game || game.version !== m.gameVersion) {
          if (this.sendOrHangUp(this.codec.refuse(RefuseReason.GAME_MISMATCH))) this.toLobby(GAME_MISMATCH);
          return;
        }
        this.matchNo = m.matchNo;
        this.beginMatch({ game, series });
        // Only now: MATCH_START may follow at once, and must find the match.
        this.sendOrHangUp(this.codec.matchReady(m.matchNo));
        return;
      }

      case RoomMsgType.MATCH_READY:
        if (m.matchNo !== this.matchNo) return;
        this.answerDue = false;
        // Null: we have gone to the lobby since we announced it.
        if (this.opening === null) this.forgetTheirs();
        else this.beginMatch(this.opening);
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
    if (this.link.up()) return;
    const { stage } = this.v;
    if (m.code !== this.cfg.code) {
      if (this.me === 1) this.finish({ kind: 'wrong_host' }, true);
      else this.turnAway(RefuseReason.WRONG_CODE);
      return;
    }
    if (this.me === 0 && stage !== 'connecting' && m.clientId !== this.friendId) return this.turnAway(RefuseReason.BUSY);

    this.link.accept();
    this.landed = false;
    this.set({ stage: stage === 'connecting' ? 'lobby' : stage, peer: { nickname: m.nickname, powerSave: m.powerSave } });
    if (this.me === 1) return;
    this.friendId = m.clientId;
    this.answerDue = false;
    // It says its choice again. The one we know may have changed since.
    this.forgetTheirs();
    if (this.sendHello()) this.land();
  }

  /** Not our friend. Say so, hang up, and wait for the next caller. */
  private turnAway(reason: RefuseReasonId): void {
    if (this.trySend(this.codec.refuse(reason))) this.link.hangUpWhenHeard();
    else this.hangUp();
  }

  /**
   * Host, right after its hello: say where both phones are, in one message. The
   * last session may have died before the friend heard of a pick, a match, a
   * result or a goodbye, so only what we know counts.
   */
  private land(): void {
    this.landed = true;
    const { stage, pick, series } = this.v;
    if (stage === 'lobby' && this.opening === null) this.sendOrHangUp(this.pickMessage(pick));
    else if (!this.openMatch(this.opening ?? { game: this.game!, series })) this.hangUp();
  }

  // --- matches -------------------------------------------------------------------------

  /**
   * Host: both want the same game. Asked on every tick, so a full channel only
   * delays the match, and a listener of the last choice cannot get in its way.
   * Not before the last announcement is answered: until then the guest's choice
   * may be one that it has forgotten.
   */
  private startIfAgreed(): void {
    const { mine, theirs, bestOf } = this.v.pick;
    if (mine === null || mine !== theirs || this.me !== 0 || this.answerDue || !this.canChoose()) return;
    this.openMatch({ game: this.gameOf(mine)!, series: newSeries(bestOf) });
  }

  /**
   * A choice is good for one match, or the next one would start by itself as soon
   * as both are back in the lobby. The guest forgets when MATCH_OPEN arrives and the
   * host when the answer does, so both drop the same choices: all that were made
   * before the guest heard of the match.
   */
  private forgetPicks(): void {
    this.set({ pick: { mine: null, theirs: null, bestOf: this.v.pick.bestOf } });
  }

  private forgetTheirs(): void {
    this.set({ pick: { ...this.v.pick, theirs: null } });
  }

  /**
   * Host: announce the next match. The stage stays as it is until the guest
   * answers. A decided series is only shown, so there is no answer to wait for.
   */
  private openMatch(o: Opening): boolean {
    const no = (this.matchNo + 1) & 0xff;
    const { bestOf, wins } = o.series;
    if (!this.trySend(this.codec.matchOpen(no, o.game.id, o.game.version, bestOf, wins[0], wins[1]))) return false;
    this.matchNo = no;
    if (o.series.winner === null) {
      this.opening = o;
      this.answerDue = true;
    } else this.showResult(o.series);
    return true;
  }

  /** The end of a series whose match is gone. */
  private showResult(series: Series): void {
    this.dropMatch();
    this.set({ stage: 'series_over', series, rematch: NO_REMATCH, notice: null });
  }

  private beginMatch(o: Opening): void {
    // The old port must be closed before the new match can send anything.
    this.dropMatch();
    this.opening = null;
    this.forgetPicks();
    const port = new MatchPort(this.link.session()!, this.matchNo);
    const { game } = o;
    this.game = game;
    const match: RoomMatch = game.realtime
      ? { kind: 'realtime', game, ctl: new RealtimeController(port, game, this.cfg.clock, { mode: 'rollback' }) }
      : { kind: 'turns', game, ctl: new MatchController(port, game, this.cfg.entropy) };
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
    const told = this.port.byePassed();
    this.matchEnded(p.reason);
    if (!told && this.v.stage !== 'ended') this.hangUp();
  }

  private matchEnded(reason: EndReason): void {
    switch (reason.kind) {
      case 'session':
      case 'send_failed':
        return; // the link's fault: the series goes on when the friend is back
      case 'bad_message':
        return this.finish({ kind: 'bad_message' }, true);
      case 'left':
        return this.toLobby(null);
      case 'peer_left':
        return this.toLobby(PEER_LEFT_MATCH);
      case 'game_mismatch':
        return this.toLobby(GAME_MISMATCH);
      default:
        return this.toLobby({ kind: 'match_failed', reason });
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
    this.port?.close();
    if (!this.openMatch({ game: this.game!, series: newSeries(series.bestOf) })) this.hangUp();
  }

  // --- small helpers ---------------------------------------------------------------------

  /** In the lobby with the friend, and no match announced. */
  private canChoose(): boolean {
    return this.v.stage === 'lobby' && this.opening === null && this.settled();
  }

  /** The friend is there, and both know where they are. */
  private settled(): boolean {
    return this.link.up() && this.landed;
  }

  /** In `series_over`: the match is alive and between rounds, or long gone. */
  private roundOver(): boolean {
    return this.port === null || this.current?.ctl.snapshot().phase.kind === 'round_over';
  }

  private gameOf(id: number): AnyGameModule | undefined {
    return this.cfg.games.find((g) => g.id === id);
  }

  /** Values that did not change keep their old object, so `view()` is new only if something in it is. */
  private set(patch: Partial<RoomView>): void {
    const news = Object.entries(patch).filter(([k, value]) => !same(value, this.v[k as keyof RoomView]));
    if (news.length > 0) this.v = { ...this.v, ...Object.fromEntries(news) };
  }

  /**
   * Tell the listeners, if there is news: in the view, or another match. Only
   * called where nothing is half done: they may give commands. If one does, the
   * nested call has told everybody the newest view, so the outer one stops.
   */
  private publish(): void {
    // Here, because it changes with the socket, with landing and with the end.
    const reachable = this.v.stage !== 'ended' && this.settled();
    if (reachable !== this.v.reachable) this.set({ reachable }); // asked first: set() allocates, and this runs on every tick
    if (this.current !== this.shownMatch) {
      // A new match can look like the old one, score included.
      if (this.v === this.shown) this.v = { ...this.v };
    } else if (this.v === this.shown) {
      return; // most ticks. Asked before same(), which allocates.
    } else if (same(this.v, this.shown)) {
      this.v = this.shown; // changed and changed back since the last time
      return;
    }
    const v = this.v;
    this.shown = v;
    this.shownMatch = this.current;
    const errors: unknown[] = [];
    for (const l of this.listeners.slice()) {
      if (this.shown !== v) break;
      if (!this.listeners.includes(l)) continue; // removed by an earlier one
      try {
        l.tell(v);
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length > 0) throw errors[0];
  }
}

/** Equal in content. For the plain values a view is made of. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && same(x[k], y[k]));
}
