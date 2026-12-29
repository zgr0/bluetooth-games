import { MetricsReporter } from '../../framework/metrics';
import { JoinFlow, type JoinState } from '../../framework/room/joinFlow';
import { Room, same, type RoomMatch } from '../../framework/room/room';
import { cutNickname } from '../../framework/room/roomMessages';
import { TickLoop } from '../../framework/tickLoop';
import { CHESS_SECONDS } from '../../games/chess/chess';
import { PONG_ID } from '../../games/pong/pong';
import { GAMES } from '../../games/registry';
import { decodeAdvert, encodeAdvert, hashName, newJoinCode, type JoinTicket } from '../../protocol/joinTicket';
import type { ProtocolSession } from '../../protocol/session';
import type { PeerConnector, RawAd } from '../../transport/Nearby';
import type { Unsubscribe } from '../../transport/Transport';
import { NO_FINGER, NO_FRAME } from '../pong/field';
import { confirmedPoints, FrameSource, type PongPlayer } from '../pong/frameSource';
import { ChessClock } from './chessClock';
import type { ShellCommand, ShellPorts, ShellView, ShellWorld } from './shellTypes';

/** A host that has not been heard for this long leaves the list. */
export const HOST_GONE_MS = 5000;
/**
 * Most games on the list. Anyone in range can send adverts, also with a new code
 * each time. The games on the list stay, or a flood would push the friend's off it.
 */
export const MAX_HOSTS = 20;
/** Most errors logged per game. Each is logged once, but one whose text changes must not flood the log either. */
const MAX_ERRORS = 20;

const NO_POINTS: readonly [number, number] = [0, 0];
const NO_HOSTS: ShellView['hosts'] = [];

type Host = { readonly ticket: JoinTicket; nickname: string; seenAt: number };
type Scan = { readonly found: Host[]; stop: Unsubscribe };

/**
 * Everything behind the screens: finding the friend, the room, the matches.
 * React sends commands and draws the views and frames that come back, so this
 * can run on any thread, and must not import React Native or Expo.
 *
 * One TickLoop drives the JoinFlow or the Room, and nothing else does. It runs
 * from the first of them until the last goodbye is out. `pace()` only moves a
 * simulated world, reads the finger and publishes frames: with a real radio the
 * keepalives go on without it.
 *
 * At most one of `scan`, `flow` and `room` is set: a command that starts one of
 * them first ends what is running. Only a room whose goodbye is still going out
 * (`leaving`) lives on beside the next one.
 */
export class ShellHost {
  private readonly loop: TickLoop;
  private disposed = false;
  private nickname = '';
  private powerSave = false;
  private mode: ShellView['mode'] = 'idle';
  private problem: ShellView['problem'] = null;

  // --- looking for a friend's game ---
  private scan: Scan | null = null;
  private hosts = NO_HOSTS;
  /** Runs out when the host that has been silent longest leaves the list. -1: not set. */
  private goneTimer = -1;
  private flow: JoinFlow | null = null;

  // --- the room ---
  /** While hosting, the one that waits for the friend. */
  private room: Room | null = null;
  private leaving: Room | null = null;
  /** What we tell the neighbourhood as a host. Null as a guest. */
  private ad: RawAd | null = null;
  private ticket: JoinTicket | null = null;
  /** Switched on, or tried to: a failure is not tried again on every tick. */
  private advertising = false;
  private visible: ShellView['visible'] = 'no';
  private visibleUntil = 0;
  /** Number of the latest request to be visible. The answer to an older one is ignored. */
  private asked = 0;

  // --- the match on screen ---
  private match: RoomMatch | null = null;
  private frames: FrameSource | null = null;
  private points = NO_POINTS;
  /** In a match of chess with a clock. */
  private chessClock: ChessClock | null = null;
  /** The controller's snapshot that `game` was made from. */
  private snap: unknown = null;
  private game: ShellView['game'] = null;
  /** Reused: a new one per frame would feed the GC. */
  private readonly intent: { x: number | null } = { x: null };

  // --- the log ---
  private session: ProtocolSession | null = null;
  private metrics: MetricsReporter | null = null;
  private metricsFrom = 0;
  private readonly errors = new Set<string>();

  /** The view the screens know. */
  private shown: ShellView;

  constructor(
    private readonly world: ShellWorld,
    private readonly ports: ShellPorts
  ) {
    this.loop = new TickLoop({ timer: world.timer, onTick: (t) => this.tick(t) });
    this.shown = this.view();
    // Until they have heard once, the screens have nothing to draw from.
    ports.onView(this.shown);
  }

  // --- the player's side -------------------------------------------------------------

  send(c: ShellCommand): void {
    if (this.disposed) return;
    try {
      this.obey(c);
    } catch (e) {
      this.report(e);
    }
    this.settle();
  }

  private obey(c: ShellCommand): void {
    const room = this.mode === 'room' ? this.room : null;
    switch (c.type) {
      case 'host':
        this.end();
        return this.host();
      case 'scan':
        this.end();
        return this.startScan();
      case 'join':
        this.end();
        return this.join(c.ticket);
      case 'stop':
        if (room === null) this.end();
        return;
      case 'leave':
        if (room !== null) this.end();
        return;
      case 'make_visible':
        // Also while the friend is missing: if its app restarted, it has to find us again.
        if (this.advertising && this.visible !== 'asking') this.askVisible();
        return;
      case 'profile':
        this.nickname = c.nickname;
        this.powerSave = c.powerSave;
        this.room?.setPowerSave(c.powerSave);
        return;
      case 'debug_link':
        this.world.cut?.(c.cut);
        return;
      case 'choose':
        room?.chooseGame(c.gameId);
        return;
      case 'rounds':
        room?.setRounds(c.bestOf);
        return;
      case 'move': {
        const m = room?.match();
        if (m?.kind === 'turns') m.ctl.submit(c.intent);
        return;
      }
      case 'commit': {
        const m = room?.match();
        if (m?.kind === 'turns') m.ctl.commitSecret(c.secret as object);
        return;
      }
      case 'next_round':
        room?.nextRound();
        return;
      case 'rematch':
        room?.rematchSeries();
        return;
      case 'to_lobby':
        room?.backToLobby();
        return;
      case 'retry':
        room?.retryNow();
        return;
    }
  }

  /** Bring a simulated world up to `realMs` (any monotonic ms), and publish a frame if there is one to draw. */
  pace(realMs: number): void {
    if (this.disposed) return;
    try {
      const pong = this.pong();
      if (pong !== null) {
        // Before the world moves on, so that these ticks already use it.
        const x = this.ports.readFinger();
        this.intent.x = x === NO_FINGER ? null : x;
        pong.setInput(this.intent);
      }
      this.world.pace(realMs);
      if (this.disposed) return; // by a screen, from inside onView
      const frame = this.frames?.next() ?? null;
      if (frame !== null) this.ports.showFrame(frame);
    } catch (e) {
      this.report(e);
    }
  }

  /** Drop everything now, without a goodbye. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    this.stopScan();
    this.flow?.cancel()?.dispose();
    this.setAdvertising(false);
    this.room?.dispose();
    this.leaving?.dispose();
  }

  // --- hosting -------------------------------------------------------------------------

  private host(): void {
    const { nearby, entropy } = this.world;
    const name = nearby.localName();
    // Bluetooth has to be on for the phone to know its name.
    if (name === null) return this.fail('bluetooth_off');
    const ticket = { code: newJoinCode(entropy), nameHash: hashName(name) };
    const ad = { advert: encodeAdvert(ticket), nickname: cutNickname(this.nickname) };
    const r = nearby.advertise(ad);
    if (!r.ok) return this.fail(r.error.kind);
    this.advertising = true;
    this.ad = ad;
    this.ticket = ticket;
    this.room = this.newRoom('host', ticket.code, nearby.listen());
    this.mode = 'hosting';
    this.errors.clear();
    this.askVisible();
  }

  private askVisible(): void {
    const no = ++this.asked;
    this.visible = 'asking';
    this.world.nearby.makeVisible((ms) => {
      if (this.disposed || no !== this.asked) return;
      const now = this.world.timer.now();
      // A refusal does not take back what was granted before.
      this.visibleUntil = Math.max(this.visibleUntil, now + ms);
      this.visible = now < this.visibleUntil ? 'yes' : 'no'; // the next tick tells the screens
    });
  }

  private newRoom(role: 'host' | 'guest', code: string, connector: PeerConnector): Room {
    const { clientId, timer, entropy } = this.world;
    const { nickname, powerSave } = this;
    return new Room({ role, code, clientId, nickname, powerSave, connector, clock: timer, entropy, games: GAMES });
  }

  // --- joining -------------------------------------------------------------------------

  private join(ticket: JoinTicket): void {
    this.flow = new JoinFlow({
      nearby: this.world.nearby,
      ticket,
      makeRoom: (connector) => this.newRoom('guest', ticket.code, connector),
      onState: (s) => this.onJoin(s),
    });
    this.mode = 'joining';
    this.errors.clear();
  }

  private onJoin(s: JoinState): void {
    if (s.kind === 'joined') {
      this.flow = null;
      this.room = s.room;
      this.room.setPowerSave(this.powerSave); // it may have changed since the dial
      this.mode = 'room';
    } else if (s.kind === 'failed') {
      this.flow = null;
      this.fail(s.reason);
    }
  }

  private startScan(): void {
    const scan: Scan = { found: [], stop: () => {} };
    this.scan = scan;
    this.mode = 'scanning';
    const stop = this.world.nearby.scan(
      (ad) => {
        if (this.scan === scan) this.onAdvert(scan, ad);
      },
      (e) => {
        if (this.scan !== scan) return;
        this.stopScan();
        this.fail(e.kind);
        this.settle();
      }
    );
    // An advert may come in before scan() returns, and a screen may answer it with a command.
    if (this.scan === scan) scan.stop = stop;
    else stop();
  }

  private onAdvert(scan: Scan, ad: RawAd): void {
    const ticket = decodeAdvert(ad.advert);
    if (ticket === null) return;
    const nickname = cutNickname(ad.nickname); // anyone in range can send one
    const seenAt = this.world.timer.now();
    const known = scan.found.find((h) => same(h.ticket, ticket));
    if (known === undefined) {
      // Adverts repeat, so it gets in with a later one, once there is room.
      if (scan.found.length >= MAX_HOSTS) return;
      scan.found.push({ ticket, nickname, seenAt });
    } else {
      known.seenAt = seenAt;
      if (known.nickname === nickname) return;
      known.nickname = nickname;
    }
    this.listHosts(scan);
  }

  private listHosts(scan: Scan): void {
    this.hosts = scan.found.map(({ ticket, nickname }) => ({ ticket, nickname }));
    this.waitForSilence(scan);
    // Nothing ticks while scanning, so the screens have to be told right here.
    this.settle();
  }

  private waitForSilence(scan: Scan): void {
    if (this.goneTimer >= 0 || scan.found.length === 0) return;
    const { timer } = this.world;
    const oldest = Math.min(...scan.found.map((h) => h.seenAt));
    this.goneTimer = timer.after(Math.max(0, oldest + HOST_GONE_MS - timer.now()), () => {
      this.goneTimer = -1;
      const here = scan.found.filter((h) => timer.now() - h.seenAt < HOST_GONE_MS);
      if (here.length === scan.found.length) return this.waitForSilence(scan);
      scan.found.splice(0, scan.found.length, ...here);
      this.listHosts(scan);
    });
  }

  private stopScan(): void {
    this.scan?.stop();
    this.scan = null;
    this.hosts = NO_HOSTS;
    if (this.goneTimer >= 0) this.world.timer.cancel(this.goneTimer);
    this.goneTimer = -1;
  }

  // --- ending --------------------------------------------------------------------------

  /**
   * End whatever is running. A friend who is there is told. Every command that
   * gets the player away from a problem comes through here, and no other: one
   * that is ignored must not take the reason off the screen.
   */
  private end(): void {
    this.problem = null;
    this.stopScan();
    const halfOpen = this.flow?.cancel() ?? null;
    this.flow = null;
    if (halfOpen !== null) this.sayGoodbye(halfOpen);
    this.closeRoom();
    this.mode = 'idle';
  }

  private fail(problem: ShellView['problem']): void {
    this.problem = problem;
    this.mode = 'idle';
  }

  private closeRoom(): void {
    const { room } = this;
    this.room = null;
    this.setAdvertising(false);
    this.ad = null;
    this.ticket = null;
    this.asked++;
    this.visible = 'no';
    this.visibleUntil = 0;
    if (room === null) return;
    const hadFriend = room.view().peer !== null;
    room.leave();
    // The session alone does not tell: a slow radio takes a while to let go of a
    // link that nobody was at the other end of. That must not cost an older room
    // its goodbye.
    if (room.session() === null || (!hadFriend && this.leaving !== null)) return room.dispose();
    this.sayGoodbye(room);
  }

  /** Tick a room we have left until its goodbye is out. There is one at a time, and the latest counts. */
  private sayGoodbye(room: Room): void {
    this.leaving?.dispose();
    this.leaving = room;
  }

  private tickLeaving(t: number): void {
    if (this.leaving === null) return;
    this.leaving.tick(t);
    if (this.leaving.session() !== null) return;
    this.leaving.dispose();
    this.leaving = null;
  }

  // --- each tick -------------------------------------------------------------------------

  /** Guarded one by one: an error in one part must not cost another its keepalive. */
  private tick(t: number): void {
    try {
      this.tickLeaving(t);
    } catch (e) {
      this.report(e);
    }
    try {
      // Either or: in the tick that hands the room over, the flow has ticked it.
      if (this.flow !== null) this.flow.tick(t);
      else this.room?.tick(t);
    } catch (e) {
      this.report(e);
    }
    this.frames?.tick();
    this.settle(true);
    try {
      this.measure(t);
    } catch (e) {
      this.report(e);
    }
  }

  /** After anything that may have changed something: draw the consequences, then tell the screens once. */
  private settle(ticked = false): void {
    if (this.disposed) return;
    try {
      this.followRoom();
      this.followMatch(ticked);
    } catch (e) {
      this.report(e);
    }
    if (this.flow !== null || this.room !== null || this.leaving !== null) this.loop.start();
    else this.loop.stop();
    try {
      this.publish();
    } catch (e) {
      this.report(e);
    }
  }

  private followRoom(): void {
    const { room } = this;
    if (room === null) return;
    const { stage, link, end } = room.view();
    if (stage === 'ended') {
      this.closeRoom();
      return this.fail(end); // never `left`: whoever leaves here has let go of the room already
    }
    if (stage !== 'connecting') this.mode = 'room';
    if (this.ad === null) return;
    // Also while the friend is missing: if its app restarted, it no longer knows our address.
    this.setAdvertising(stage === 'connecting' || link === 'reconnecting' || link === 'gave_up');
    if (this.visible === 'yes' && this.world.timer.now() >= this.visibleUntil) this.visible = 'no';
  }

  private setAdvertising(on: boolean): void {
    if (on === this.advertising) return;
    this.advertising = on;
    // An error does not matter here: a friend who still has its room dials without the advert.
    if (on) this.world.nearby.advertise(this.ad!);
    else this.world.nearby.stopAdvertising();
  }

  /**
   * Points come from ticks only. A packet can bring the last point before the
   * tick that ends the round: a command in between would show a decided round
   * still being played.
   */
  private followMatch(ticked: boolean): void {
    const m = this.mode === 'room' ? this.room!.match() : null;
    if (m !== this.match) {
      // The last frame of this match must not be the first of the next one.
      if (this.frames !== null) this.ports.showFrame(NO_FRAME);
      this.match = m;
      this.snap = null;
      this.points = NO_POINTS;
      const pong = this.pong();
      this.frames = pong === null ? null : new FrameSource(pong);
      this.chessClock = m?.kind === 'turns' && (CHESS_SECONDS[m.game.id] ?? 0) > 0 ? new ChessClock(m.ctl) : null;
    }
    if (m === null) {
      this.game = null;
      return;
    }
    const pong = this.pong();
    const points = pong === null || !ticked ? this.points : confirmedPoints(pong, this.points);
    // First, because it may end the round.
    if (ticked) this.chessClock?.tick();
    const clock = this.chessClock?.seconds ?? null;
    const snap = m.ctl.snapshot();
    // The controller keeps its snapshot until something in it changes, so most ticks end here.
    if (snap === this.snap && points === this.points && clock === (this.game?.clock ?? null)) return;
    this.snap = snap;
    this.points = points;
    const turns = m.kind === 'turns' ? m.ctl.snapshot() : null;
    const s = turns?.secret ?? null;
    const secret = s && { stage: s.stage, ready: s.mine !== null, friendReady: s.peerCommitted, theirs: s.theirs };
    this.game = { gameId: m.game.id, phase: snap.phase, board: turns?.view ?? null, points, clock, secret };
  }

  /** The match on screen if it is Pong, the one game drawn from frames. */
  private pong(): PongPlayer | null {
    const m = this.match;
    return m !== null && m.kind === 'realtime' && m.game.id === PONG_ID ? m.ctl : null;
  }

  // --- telling -----------------------------------------------------------------------------

  private view(): ShellView {
    return {
      mode: this.mode,
      ticket: this.ticket,
      visible: this.visible,
      hosts: this.hosts,
      problem: this.problem,
      room: this.roomView(),
      game: this.game,
      simulated: this.world.simulated,
    };
  }

  /** Before the friend is there, `mode` says it all. */
  private roomView(): ShellView['room'] {
    return this.mode === 'room' ? this.room!.view() : null;
  }

  private publish(): void {
    const s = this.shown;
    if (
      s.mode === this.mode &&
      s.ticket === this.ticket &&
      s.visible === this.visible &&
      s.hosts === this.hosts &&
      s.problem === this.problem &&
      s.room === this.roomView() &&
      s.game === this.game
    ) {
      return; // most ticks, and without allocating
    }
    this.shown = this.view();
    if (!same(this.shown, s)) this.ports.onView(this.shown);
  }

  /** One BTGAME_METRIC line per second while a session is up, the first one a second after it came up. */
  private measure(t: number): void {
    const s = this.mode === 'room' ? this.room!.session() : null;
    const up = s?.state() === 'established' ? s : null;
    if (up !== this.session) this.measureNow(up, t);
    this.metrics?.update(t - this.metricsFrom);
  }

  /** Not inside measure(): a method with closures in it allocates on every call, whether or not it gets to them. */
  private measureNow(session: ProtocolSession | null, t: number): void {
    this.session = session;
    this.metricsFrom = t;
    this.metrics = session && new MetricsReporter(session, { stats: () => this.matchStats() }, (line) => this.ports.onLog(line));
  }

  /** Turn-based games never roll back, and count no ticks of their own. */
  private matchStats(): { readonly rollbacks: number; readonly tick: number } {
    return this.match?.kind === 'realtime' ? this.match.ctl.stats() : { rollbacks: 0, tick: this.loop.tick() };
  }

  /** Once per error: the kind that comes back on every tick must not fill the log. */
  private report(e: unknown): void {
    const text = String(e).replace(/\s+/g, ' ');
    if (this.errors.has(text) || this.errors.size >= MAX_ERRORS) return;
    this.errors.add(text);
    this.ports.onLog(`BTGAME_ERROR ${text}`);
  }
}
