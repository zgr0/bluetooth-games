import type { Phase } from '../../framework/match/lobbyFsm';
import type { SecretStage } from '../../framework/match/secretRound';
import type { RoomEnd, RoomView } from '../../framework/room/room';
import type { BestOf } from '../../framework/room/series';
import type { TickTimer } from '../../framework/tickLoop';
import type { JoinTicket } from '../../protocol/joinTicket';
import type { Nearby, NearbyErrorKind } from '../../transport/Nearby';

/** What the screens can ask for. Plain data: it crosses threads. A command that makes no sense right now is ignored. */
export type ShellCommand =
  | { readonly type: 'host' | 'make_visible' | 'scan' | 'stop' | 'next_round' | 'rematch' | 'to_lobby' | 'retry' | 'leave' }
  | { readonly type: 'join'; readonly ticket: JoinTicket }
  /** In the lobby. The match starts once both players have chosen the same game. */
  | { readonly type: 'choose'; readonly gameId: number }
  /** Host, in the lobby. */
  | { readonly type: 'rounds'; readonly bestOf: BestOf }
  /** A turn-based move, as the game's own intent. Realtime games read the finger instead. */
  | { readonly type: 'move'; readonly intent: unknown }
  /** What the player hides in this round, as the game's own secret. Only the first one counts. */
  | { readonly type: 'commit'; readonly secret: unknown }
  | { readonly type: 'profile'; readonly nickname: string; readonly powerSave: boolean }
  | { readonly type: 'debug_link'; readonly cut: boolean };

/** Everything the screens draw, apart from the moving parts of a realtime game. Plain data: it crosses threads. */
export type ShellView = {
  readonly mode: 'idle' | 'hosting' | 'scanning' | 'joining' | 'room';
  /** Our own game's, while hosting and in the room that comes of it. */
  readonly ticket: JoinTicket | null;
  /** Hosting: can a friend find this phone right now? 'asking' while the system dialog is up. */
  readonly visible: 'no' | 'asking' | 'yes';
  /** Scanning: the games in range, in the order they were first seen. */
  readonly hosts: readonly { readonly ticket: JoinTicket; readonly nickname: string }[];
  /** Why the player is back at `idle` without having asked for it. */
  readonly problem: NearbyErrorKind | 'not_found' | RoomEnd | null;
  /** Null until the friend is there. */
  readonly room: RoomView | null;
  /** The match on screen. While the friend is missing it is the interrupted one: go by `room.reachable` and `room.link`, not by `phase`. */
  readonly game: {
    readonly gameId: number;
    readonly phase: Phase;
    /** The turn-based game's own view, null for realtime games. */
    readonly board: unknown;
    /** Realtime games: this round's points, by PlayerIndex. */
    readonly points: readonly [number, number];
    /** Games with a clock for each player: whole seconds left, by PlayerIndex. Otherwise null. */
    readonly clock: readonly [number, number] | null;
    /** During a round of a game with secrets, and until the next one. Otherwise null. */
    readonly secret: {
      readonly stage: SecretStage;
      /** We have committed to ours, and the friend to theirs. */
      readonly ready: boolean;
      readonly friendReady: boolean;
      /** What the friend had hidden, null until the reveal. Not to be trusted if the round ended as `cheated`. */
      readonly theirs: unknown;
    } | null;
  } | null;
  readonly simulated: boolean;
};

/** ShellHost's only contact with the outside, so it does not know which thread it is on. */
export type ShellPorts = {
  /** Where the finger is, in field units (fingerToField), or NO_FINGER. */
  readFinger(): number;
  /** A new frame (packFrame), or NO_FRAME when a match has left the screen. */
  showFrame(code: number): void;
  onView(v: ShellView): void;
  /** A line for logcat, tag BTGAME. */
  onLog(line: string): void;
};

/** The phone and its surroundings, real or simulated. */
export type ShellWorld = {
  readonly nearby: Nearby;
  readonly timer: TickTimer;
  /** Returns a u32. */
  readonly entropy: () => number;
  /** Stays the same across restarts of the app, so that the friend's phone knows us again. */
  readonly clientId: number;
  readonly simulated: boolean;
  /** Simulated: advance the world's time to follow the wall clock. A real world has nothing to do here. */
  pace(realMs: number): void;
  /** Simulated: take the radio link to the friend away, or give it back. */
  cut?(on: boolean): void;
};
