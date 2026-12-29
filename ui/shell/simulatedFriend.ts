import { JoinFlow, type JoinState } from '../../framework/room/joinFlow';
import { Room, type RoomMatch } from '../../framework/room/room';
import { TICK_HZ, TickLoop } from '../../framework/tickLoop';
import { CHESS_10_ID, CHESS_ID } from '../../games/chess/chess';
import { DARTS_ID } from '../../games/darts/darts';
import { FINDFACE_ID } from '../../games/findface/findface';
import { MEMORY_4X4_ID, MEMORY_6X6_ID } from '../../games/memory/memory';
import { pongBot } from '../../games/pong/bot';
import { GAMES } from '../../games/registry';
import { SEABATTLE_ID } from '../../games/seabattle/seabattle';
import { decodeAdvert, encodeAdvert, hashName, newJoinCode, type JoinTicket } from '../../protocol/joinTicket';
import { createFakeWorld, type FakePhone } from '../../transport/fake/FakeNearby';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { Nearby, PeerConnector } from '../../transport/Nearby';
import { tttBot } from '../demo/localMatch';
import { createPacer } from '../demo/localPhones';
import { chessPlayer } from './chessPlayer';
import { dartsPlayer } from './dartsPlayer';
import { facePlayer } from './facePlayer';
import { memoryPlayer } from './memoryPlayer';
import { seaPlayer } from './seaPlayer';
import type { ShellWorld } from './shellTypes';

/** Not a person's name, and the same word in both languages. */
export const FRIEND_NICKNAME = 'Robot';

const PLAYER_ADDRESS = '00:01';
const FRIEND_ADDRESS = '00:02';
const FRIEND_NAME = 'Simulated friend';

const JOIN_AFTER = 2 * TICK_HZ;
const HOST_AFTER = TICK_HZ;
/** With the player's phone silent for this long, the friend puts its own away. */
const PATIENCE = TICK_HZ;
/** Before a move in a turn-based game. */
const THINK = Math.round(0.7 * TICK_HZ);
/** To place its ships, or to pick a character. */
const PLACE = 2 * TICK_HZ;

/** What the friend taps next, and how long it takes to. */
const TAP_AFTER = { suggest: 4 * TICK_HZ, agree: 1.5 * TICK_HZ, next_round: TICK_HZ, rematch: TICK_HZ } as const;
type Tap = keyof typeof TAP_AFTER;

export type SimulatedWorld = ShellWorld & {
  /** The player's phone, with the switches for errors and refusals. */
  readonly nearby: FakePhone;
  readonly timer: VirtualScheduler;
  cut(on: boolean): void;
};

/**
 * The player's phone and a friend's in one fake radio neighbourhood, until the
 * native Bluetooth module exists. Only the radio, the clock and the person are
 * simulated. Everything that happens is a function of `seed` and of what the
 * player does.
 */
export function createSimulatedWorld(seed: number, profile: ProfileName): SimulatedWorld {
  const sched = new VirtualScheduler();
  const world = createFakeWorld({ scheduler: sched, seed, options: profile });
  const entropy = (stream: number) => {
    const rng = new Xorshift32(deriveSeed(seed, stream));
    return () => rng.nextU32();
  };
  const phone = world.phone('This phone', PLAYER_ADDRESS);
  const friend = new SimulatedFriend(world.phone(FRIEND_NAME, FRIEND_ADDRESS), sched, entropy(11), deriveSeed(seed, 12));
  return {
    nearby: { ...watched(phone, friend), refuseVisible: phone.refuseVisible, fail: phone.fail },
    timer: sched,
    entropy: entropy(10),
    clientId: 1,
    simulated: true,
    // After a pause this simulates at most MAX_CATCH_UP_MS and skips the rest,
    // for both phones alike: neither misses the other.
    pace: createPacer(sched),
    cut: (on) => {
      const link = world.link(PLAYER_ADDRESS, FRIEND_ADDRESS);
      if (on) link.cut();
      else link.restore();
    },
  };
}

/** What a person in the same room would notice of the player. */
type Watcher = {
  hosts(ticket: JoinTicket): void;
  scans(): void;
  becameVisible(): void;
  /** How many things the player's radio is doing right now. */
  busy: number;
};

/** The player's phone, with the friend looking on. The friend's own phone still has to find it by radio. */
function watched(phone: Nearby, friend: Watcher): Nearby {
  /** Counts as busy until the returned function is called, once or more often. */
  const busy = (): (() => void) => {
    let over = false;
    friend.busy++;
    return () => {
      if (!over) friend.busy--;
      over = true;
    };
  };
  const connector = (c: PeerConnector): PeerConnector => {
    const done = busy();
    return {
      open: () => c.open(),
      dispose: () => {
        c.dispose();
        done();
      },
    };
  };
  let adDone = () => {};
  return {
    localName: () => phone.localName(),
    advertise: (ad) => {
      const r = phone.advertise(ad);
      const ticket = decodeAdvert(ad.advert);
      if (r.ok && ticket !== null) {
        adDone();
        adDone = busy();
        friend.hosts(ticket);
      }
      return r;
    },
    stopAdvertising: () => {
      phone.stopAdvertising();
      adDone();
    },
    scan: (onAd, onError) => {
      const done = busy();
      friend.scans();
      const stop = phone.scan(onAd, (e) => {
        done();
        onError(e);
      });
      return () => {
        stop();
        done();
      };
    },
    discover: (onDevice, onDone) => {
      const done = busy();
      const stop = phone.discover(onDevice, (e) => {
        done();
        onDone(e);
      });
      return () => {
        stop();
        done();
      };
    },
    listen: () => connector(phone.listen()),
    dial: (address) => connector(phone.dial(address)),
    makeVisible: (onResult) =>
      phone.makeVisible((ms) => {
        if (ms > 0) friend.becameVisible();
        onResult(ms);
      }),
  };
}

/**
 * The computer in the friend's place. It has a whole phone of its own: its own
 * radio, JoinFlow or Room, and tick loop. It touches the player's side only
 * through the radio, and it plays through the same Room calls as a person.
 *
 * It answers what the player does: joins a hosted game, hosts when the player
 * looks for one, always wants the next round and a rematch. If the player takes
 * long to choose a game it chooses one itself, but it gives in to the player's. Once the player's
 * phone has gone silent it drops everything, so its loop does not run for nobody.
 */
class SimulatedFriend implements Watcher {
  busy = 0;
  private readonly loop: TickLoop;
  private flow: JoinFlow | null = null;
  private room: Room | null = null;
  /** The game it is in, or on its way to. */
  private ticket: JoinTicket | null = null;
  private plan: { readonly at: number; readonly run: () => void } | null = null;
  /** The last tick in which the player's radio did something. */
  private busyAt = 0;
  /** As the host. */
  private visibleUntil = 0;
  /** What it is about to tap, and since when. */
  private tap: Tap | null = null;
  private tapFrom = 0;
  private match: RoomMatch | null = null;
  private play: (tick: number) => void = () => {};
  /** Matches played, so that each gets its own luck. */
  private matches = 0;
  /** Games it was the first to choose: they take turns. */
  private suggested = 0;

  constructor(
    private readonly phone: FakePhone,
    private readonly timer: VirtualScheduler,
    private readonly entropy: () => number,
    private readonly seed: number
  ) {
    this.loop = new TickLoop({ timer, onTick: (t) => this.tick(t) });
  }

  // --- what it notices of the player ---------------------------------------------

  hosts(ticket: JoinTicket): void {
    // The same game again: the player's phone lost us and calls. Our room dials already.
    if (this.ticket?.code === ticket.code) return;
    this.drop();
    this.ticket = ticket;
    this.later(JOIN_AFTER, () => this.join());
  }

  scans(): void {
    this.drop();
    this.later(HOST_AFTER, () => this.host());
  }

  /** A search that began while the player could not be found would take long to look again. */
  becameVisible(): void {
    if (this.flow !== null) this.join();
  }

  // --- what it does ----------------------------------------------------------------

  private later(ticks: number, run: () => void): void {
    this.loop.start();
    this.busyAt = this.loop.tick();
    this.plan = { at: this.loop.tick() + ticks, run };
  }

  private join(): void {
    this.flow?.cancel()?.dispose();
    this.flow = new JoinFlow({
      nearby: this.phone,
      ticket: this.ticket!,
      makeRoom: (connector) => this.newRoom('guest', connector),
      onState: (s) => this.onJoin(s),
    });
  }

  private onJoin(s: JoinState): void {
    if (s.kind === 'joined') this.room = s.room;
    if (s.kind === 'joined' || s.kind === 'failed') this.flow = null;
    if (s.kind === 'failed') this.later(JOIN_AFTER, () => this.join());
  }

  private host(): void {
    this.ticket = { code: newJoinCode(this.entropy), nameHash: hashName(FRIEND_NAME) };
    this.phone.advertise({ advert: encodeAdvert(this.ticket), nickname: FRIEND_NICKNAME });
    this.showUp();
    this.room = this.newRoom('host', this.phone.listen());
  }

  private showUp(): void {
    this.visibleUntil = Infinity; // until the answer
    this.phone.makeVisible((ms) => {
      this.visibleUntil = this.timer.now() + ms;
    });
  }

  private newRoom(role: 'host' | 'guest', connector: PeerConnector): Room {
    return new Room({
      role,
      code: this.ticket!.code,
      clientId: 2,
      nickname: FRIEND_NICKNAME,
      powerSave: false,
      connector,
      clock: this.timer,
      entropy: this.entropy,
      games: GAMES,
    });
  }

  private drop(): void {
    this.phone.stopAdvertising();
    this.flow?.cancel()?.dispose();
    this.room?.dispose();
    this.flow = null;
    this.room = null;
    this.ticket = null;
    this.plan = null;
    this.tap = null;
    this.match = null;
  }

  private tick(t: number): void {
    if (this.busy > 0) this.busyAt = t;
    else if (t - this.busyAt >= PATIENCE) {
      this.drop();
      this.loop.stop();
      return;
    }
    if (this.plan !== null && t >= this.plan.at) {
      const { run } = this.plan;
      this.plan = null;
      run();
    }
    // One or the other: the flow has ticked the room in the tick that hands it over.
    if (this.flow !== null) return this.flow.tick(t);
    const { room } = this;
    if (room === null) return;
    try {
      this.act(room, t);
    } finally {
      room.tick(t);
    }
    if (room.view().stage === 'ended' && room.session() === null) this.drop();
  }

  private act(room: Room, t: number): void {
    const { stage } = room.view();
    if (stage !== 'connecting') this.phone.stopAdvertising();
    // The player may take longer to pick the game from the list than one request lasts.
    else if (this.timer.now() >= this.visibleUntil) this.showUp();

    const m = room.match();
    if (m !== this.match) {
      this.match = m;
      if (m !== null) this.play = this.newBot(m, room.view().me);
    }
    if (stage === 'match' && m?.ctl.snapshot().phase.kind === 'playing') this.play(t);

    const tap = nextTap(room);
    if (tap !== this.tap) {
      this.tap = tap;
      this.tapFrom = t;
    }
    // What does not work now, with the channel full for example, is tried again.
    if (tap === null || t - this.tapFrom < TAP_AFTER[tap]) return;
    if (tap === 'next_round') room.nextRound();
    else if (tap === 'rematch') room.rematchSeries();
    else if (tap === 'agree') room.chooseGame(room.view().pick.theirs!);
    else if (room.chooseGame(GAMES[this.suggested % GAMES.length]!.id)) this.suggested++;
  }

  private newBot(m: RoomMatch, me: 0 | 1): (tick: number) => void {
    const seed = deriveSeed(this.seed, this.matches++) || 1;
    if (m.game.id === SEABATTLE_ID && m.kind === 'turns') return seaPlayer(m.ctl, seed, PLACE, THINK);
    if ((m.game.id === MEMORY_4X4_ID || m.game.id === MEMORY_6X6_ID) && m.kind === 'turns') return memoryPlayer(m.ctl, seed, THINK);
    if (m.game.id === DARTS_ID && m.kind === 'turns') return dartsPlayer(m.ctl, seed, THINK);
    if (m.game.id === FINDFACE_ID && m.kind === 'turns') return facePlayer(m.ctl, seed, PLACE, 2 * THINK);
    if ((m.game.id === CHESS_ID || m.game.id === CHESS_10_ID) && m.kind === 'turns') return chessPlayer(m.ctl, m.game.id, seed, THINK);
    if (m.kind === 'turns') return tttBot(m.ctl, seed, THINK);
    const bot = pongBot(seed, me);
    // It sees only what its own phone shows, guesses included.
    return () => m.ctl.setInput(bot(m.ctl.view()));
  }
}

function nextTap(room: Room): Tap | null {
  const { stage, link, pick, rematch } = room.view();
  if (link !== 'ok') return null;
  if (stage === 'lobby') {
    if (pick.theirs === null) return pick.mine === null ? 'suggest' : null;
    return pick.mine === pick.theirs ? null : 'agree';
  }
  if (stage === 'series_over') return rematch.local ? null : 'rematch';
  const p = room.match()?.ctl.snapshot().phase;
  return stage === 'match' && p?.kind === 'round_over' && !p.localRematch ? 'next_round' : null;
}
