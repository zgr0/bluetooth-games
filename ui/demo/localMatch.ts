import { MatchController } from '../../framework/match/matchController';
import { MetricsReporter } from '../../framework/metrics';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { tictactoe, type TttIntent, type TttState, type TttView } from '../../games/tictactoe/tictactoe';
import type { ProtocolSession } from '../../protocol/session';
import { deriveSeed } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { createLocalPhones } from './localPhones';

/** On-device demo: tic-tac-toe against a bot on a simulated second phone (localPhones.ts). */

export type TttController = MatchController<TttState, TttView, TttIntent>;

export type LocalMatchOptions = {
  profile: ProfileName;
  seed: number;
  /** How long the simulated player "thinks" before a move or a rematch. */
  botThinkMs?: number;
  /** Gets the player's BTGAME_METRIC line once per second. */
  onMetric?: (line: string) => void;
};

export type LocalMatch = {
  /** The player's side. */
  readonly host: TttController;
  /** The simulated phone. */
  readonly guest: TttController;
  readonly hostSession: ProtocolSession;
  readonly guestSession: ProtocolSession;
  readonly profile: ProfileName;
  /** The player's side, for the HUD. Turn-based games never roll back. */
  matchStats(): { readonly rollbacks: number; readonly tick: number };
  /** Advance virtual time to follow the wall clock (any monotonic ms). */
  pace(realMs: number): void;
  /** Virtual ms since the match was created. */
  now(): number;
  /** Stop both phones' loops and hang up. Idempotent. */
  dispose(): void;
};

export function createLocalMatch(o: LocalMatchOptions): LocalMatch {
  const phones = createLocalPhones(o.profile, o.seed);
  const { hostSession, guestSession } = phones;
  const host = new MatchController(hostSession, tictactoe);
  const guest = new MatchController(guestSession, tictactoe);
  const bot = tttBot(guest, o.seed, Math.max(1, Math.round(((o.botThinkMs ?? 700) * 60) / 1000)));
  const matchStats = () => ({ rollbacks: 0, tick: phones.hostTick() });
  const reporter = new MetricsReporter(hostSession, { stats: matchStats }, o.onMetric ?? (() => {}));

  phones.start(
    (t) => {
      host.update(t);
      reporter.update(t);
    },
    (t) => {
      bot(t);
      guest.update(t);
    }
  );

  return {
    host,
    guest,
    hostSession,
    guestSession,
    profile: o.profile,
    matchStats,
    pace: phones.pace,
    now: phones.now,
    dispose: () =>
      phones.dispose(() => {
        host.dispose();
        guest.dispose();
      }),
  };
}

/** The simulated player, in either role: picks a random free cell on its turn, always wants a rematch. Call it once per tick. */
export function tttBot(player: TttController, seed: number, thinkTicks: number): (tick: number) => void {
  let rng = deriveSeed(seed, 20) || 1;
  let readyAt = -1;
  return (tick) => {
    const s = player.snapshot();
    const p = s.phase;
    const wantsToAct =
      (p.kind === 'playing' && s.view !== null && s.view.isMyTurn && !s.awaitingHost) || (p.kind === 'round_over' && !p.localRematch);
    if (!wantsToAct) {
      readyAt = -1;
      return;
    }
    if (readyAt < 0) readyAt = tick + thinkTicks;
    if (tick < readyAt) return;
    readyAt = -1;
    if (p.kind === 'round_over') {
      player.requestRematch();
      return;
    }
    const free: number[] = [];
    s.view!.cells.forEach((c, i) => {
      if (c === '') free.push(i);
    });
    rng = xorshift32(rng);
    player.submit({ cell: free[rng % free.length]! });
  };
}
