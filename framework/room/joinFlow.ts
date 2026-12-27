import { hashName, type JoinTicket } from '../../protocol/joinTicket';
import type { Nearby, NearbyErrorKind, PeerConnector } from '../../transport/Nearby';
import type { Unsubscribe } from '../../transport/Transport';
import { TRY_AGAIN, type Room, type RoomEnd } from './room';

/** How often the whole neighbourhood is searched before giving up. */
const SWEEPS = 2;

export type JoinState =
  | { readonly kind: 'searching' }
  | { readonly kind: 'connecting' }
  | { readonly kind: 'joined'; readonly room: Room }
  | { readonly kind: 'failed'; readonly reason: 'not_found' | NearbyErrorKind | RoomEnd };

export type JoinFlowConfig = {
  nearby: Nearby;
  ticket: JoinTicket;
  /** A guest's room with the ticket's code, dialling through `connector`. */
  makeRoom: (connector: PeerConnector) => Room;
  onState: (s: JoinState) => void;
};

/** One run of discovery. Its callbacks only take notes here, so a late one, from a run already stopped, does no harm. */
type Discovery = {
  readonly matches: string[];
  over: boolean;
  error: NearbyErrorKind | null;
  stop: Unsubscribe;
};

/** A phone that was dialled in vain. */
type Tried = {
  readonly address: string;
  /** The last sweep in which it was dialled. */
  readonly sweep: number;
  readonly end: RoomEnd;
  /** It was reached, and is not the friend's. */
  readonly wrong: boolean;
};

const SEARCHING = { kind: 'searching' } as const;
const CONNECTING = { kind: 'connecting' } as const;

/**
 * The guest's way from a ticket to a room with the right host. The ticket has no
 * address, so this runs discovery, dials the phones whose name has the ticket's
 * hash one after the other, and lets the Room check the join code.
 *
 * Call `tick()` 60 times a second. Everything happens in there, starting with
 * the first tick; discovery only leaves notes for the next one. `onState` is
 * the last thing a tick does, so it may throw or call `cancel()`.
 *
 * Who ticks the room: this class, up to and including the tick in which it
 * reports `joined`. The owner of `onState` gives the room every tick after that
 * one, and nothing to `tick()` any more. So on each tick the owner calls one of
 * the two, and must not tick the room from inside `onState`.
 *
 * What a sweep is: discovery has to stop for a dial, because it slows a
 * connection down. That does not end the sweep. Once the phones seen so far
 * have been dialled, discovery starts again, and the sweep is over when one run
 * reaches its end. A sweep dials each address at most once, and an address it
 * has dialled does not stop discovery again. So each run either ends the sweep
 * or finds a phone that is new to it, and the search always comes to an end.
 * This holds only if every discovery and every connect() reports its own end, as
 * transport/Nearby.ts demands. There is no timeout for either in here.
 */
export class JoinFlow {
  private shown: JoinState['kind'] | null = null;
  /** Joined, failed or cancelled. */
  private over = false;
  private sweep = 1;
  /** One run of discovery has reached the end of this sweep. */
  private swept = false;
  private discovery: Discovery | null = null;
  /** Addresses this sweep has still to dial. */
  private readonly waiting: string[] = [];
  /** The latest one last. */
  private tried: readonly Tried[] = [];
  private attempt: { readonly address: string; readonly room: Room } | null = null;

  constructor(private readonly cfg: JoinFlowConfig) {}

  tick(tick: number): void {
    if (this.over) return;
    const s = this.attempt === null ? this.search() : this.follow(tick);
    if (s === null || s.kind === this.shown) return;
    this.shown = s.kind;
    this.cfg.onState(s);
  }

  /**
   * Stop searching and hang up. Does nothing after `joined`: the room is the owner's then.
   *
   * With a session up, the host may already have let us in, and would wait for
   * us to come back if we just vanished. The room is then returned with its
   * goodbye on the way: the caller ticks it until `session()` is null, as after
   * any `leave()`, and disposes of it.
   */
  cancel(): Room | null {
    if (this.over) return null;
    this.over = true;
    this.stopDiscovery();
    const room = this.attempt?.room ?? null;
    this.attempt = null;
    if (room?.session()?.state() === 'established') {
      room.leave();
      return room;
    }
    room?.dispose();
    return null;
  }

  // --- searching -----------------------------------------------------------------

  /** Nothing is being dialled: see what discovery has found, and decide what comes next. */
  private search(): JoinState {
    const d = this.discovery;
    if (d !== null) {
      if (d.error !== null) return this.fail(d.error);
      for (const address of d.matches.splice(0)) if (this.wanted(address)) this.waiting.push(address);
      this.swept = d.over;
    }
    const next = this.waiting.shift();
    if (next !== undefined) {
      this.stopDiscovery();
      this.attempt = { address: next, room: this.cfg.makeRoom(this.cfg.nearby.dial(next)) };
      return CONNECTING;
    }
    if (this.swept) {
      this.stopDiscovery();
      if (this.sweep === SWEEPS) return this.fail(this.unreached() ?? 'not_found');
      this.sweep++;
    }
    if (this.discovery === null) this.discover();
    return SEARCHING;
  }

  private wanted(address: string): boolean {
    return !this.waiting.includes(address) && !this.tried.some((t) => t.address === address && (t.wrong || t.sweep === this.sweep));
  }

  private discover(): void {
    const d: Discovery = { matches: [], over: false, error: null, stop: () => {} };
    this.discovery = d;
    d.stop = this.cfg.nearby.discover(
      ({ name, address }) => {
        if (hashName(name) === this.cfg.ticket.nameHash) d.matches.push(address);
      },
      (e) => {
        d.over = true;
        d.error = e?.kind ?? null;
      }
    );
  }

  private stopDiscovery(): void {
    this.discovery?.stop();
    this.discovery = null;
  }

  // --- dialling --------------------------------------------------------------------

  /** Drive the room that is being dialled until it is clear what became of it. Null if cancelled meanwhile. */
  private follow(tick: number): JoinState | null {
    const { address, room } = this.attempt!;
    room.tick(tick);
    if (this.over) return null; // by somebody who listens to the room
    const { stage, end } = room.view();
    if (stage === 'connecting') return CONNECTING;
    if (end === null) {
      // The lobby, or a match already if the host was that quick.
      this.over = true;
      this.attempt = null;
      return { kind: 'joined', room };
    }
    // Its last word tells the other phone why, for example that it needs an update.
    if (room.session() !== null) return CONNECTING;

    room.dispose();
    this.attempt = null;
    const verdict = judge(end);
    if (verdict === 'final') return this.fail(end);
    const others = this.tried.filter((t) => t.address !== address);
    this.tried = [...others, { address, sweep: this.sweep, end, wrong: verdict === 'wrong_phone' }];
    return this.search();
  }

  /** What went wrong with the last phone that may be the friend's. Null if there is none. */
  private unreached(): RoomEnd | null {
    return this.tried.filter((t) => !t.wrong).at(-1)?.end ?? null;
  }

  private fail(reason: Extract<JoinState, { kind: 'failed' }>['reason']): JoinState {
    this.over = true;
    this.stopDiscovery();
    return { kind: 'failed', reason };
  }
}

/** What the end of a first call says about the phone at the other end. */
function judge(end: RoomEnd): 'unreached' | 'wrong_phone' | 'final' {
  switch (end.kind) {
    case 'wrong_host':
    case 'bad_message':
      return 'wrong_phone';
    case 'refused':
      return end.reason === 'wrong_code' ? 'wrong_phone' : 'final';
    case 'peer_left':
    case 'left':
      return 'final';
    case 'session':
      if (end.failure.kind === 'version_mismatch') return 'final'; // only our app gets that far, and the player can fix it
      // TRY_AGAIN includes protocol_error: a friend whose bytes got garbled once
      // must not be shut out, and a phone that is not ours costs one more dial.
      return TRY_AGAIN.has(end.failure.kind) ? 'unreached' : 'wrong_phone';
  }
}
