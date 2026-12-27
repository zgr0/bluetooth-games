import { RealtimeController } from '../../framework/match/realtimeController';
import { MetricsReporter } from '../../framework/metrics';
import { pongBot } from '../../games/pong/bot';
import { pong, type PongIntent, type PongState } from '../../games/pong/pong';
import type { ProtocolSession } from '../../protocol/session';
import { deriveSeed } from '../../transport/fake/prng';
import type { ProfileName } from '../../transport/fake/profiles';
import { createLocalPhones } from './localPhones';

export type LocalPongOptions = {
  profile: ProfileName;
  seed: number;
  /** Gets the player's BTGAME_METRIC line once per second. */
  onMetric?: (line: string) => void;
  /** Once per tick of the player's phone, after its update. */
  onTick?: () => void;
};

export type LocalPong = {
  /** The player's side: the host, so the bottom of the field. */
  readonly player: RealtimeController<PongState, PongIntent>;
  readonly session: ProtocolSession;
  /** Advance virtual time to follow the wall clock (any monotonic ms). */
  pace(realMs: number): void;
  /** Stop both phones and hang up. Idempotent. */
  dispose(): void;
};

/** How long the bot waits before it accepts a rematch. */
const REMATCH_TICKS = 40;

/** On-device demo: Pong with rollback against a bot on a simulated second phone (localPhones.ts). */
export function createLocalPong(o: LocalPongOptions): LocalPong {
  const phones = createLocalPhones(o.profile, o.seed);
  const player = new RealtimeController(phones.hostSession, pong, phones.clock, { mode: 'rollback' });
  const opponent = new RealtimeController(phones.guestSession, pong, phones.clock, { mode: 'rollback' });
  const reporter = new MetricsReporter(phones.hostSession, player, o.onMetric ?? (() => {}));
  const bot = pongBot(deriveSeed(o.seed, 20), 1);

  let waited = 0;
  phones.start(
    (t) => {
      player.update(t);
      o.onTick?.();
      reporter.update(t);
    },
    (t) => {
      // The bot sees only what its own phone shows, guesses included.
      opponent.setInput(bot(opponent.view()));
      const p = opponent.snapshot().phase;
      if (p.kind === 'round_over' && !p.localRematch) {
        if (++waited >= REMATCH_TICKS) opponent.requestRematch();
      } else {
        waited = 0;
      }
      opponent.update(t);
    }
  );

  return {
    player,
    session: phones.hostSession,
    pace: phones.pace,
    dispose: () =>
      phones.dispose(() => {
        player.dispose();
        opponent.dispose();
      }),
  };
}
