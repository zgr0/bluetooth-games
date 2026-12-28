import { describe, expect, it } from 'vitest';

import { matchPair } from '../../framework/__tests__/matchHarness';
import { compareReplays, replay } from '../../framework/sim/replay';
import { landingPoint } from '../../games/darts/board';
import { dartsBot } from '../../games/darts/bot';
import { darts, type DartsView } from '../../games/darts/darts';
import { FLIGHT_TICKS, flightAt } from '../../games/darts/flight';
import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];

/** The whole flight of the latest dart on this screen. */
function flightSeen(v: DartsView) {
  const { landing } = (v.last === 'mine' ? v.mine : v.theirs)!;
  return Array.from({ length: FLIGHT_TICKS + 1 }, (_, k) => flightAt(landing, k));
}

describe('darts over a link', () => {
  it.each(LINKS)('%s: both phones see every dart fly the same way and agree on every score, and the recorded log replays to the same state', (_, options) => {
    for (const seed of [1, 2]) {
      const m = matchPair({ host: darts, options, seed });
      const both = [m.host, m.guest] as const;
      const bots = [dartsBot(seed), dartsBot(seed + 100)];
      const all = (kind: string) => () => both.every((c) => c.snapshot().phase.kind === kind);
      expect(m.runUntil(all('playing'), 5000)).toBe(true);

      for (let round = 0; round < 2; round++) {
        /** By the number of the dart: what each phone has shown for it. */
        const flights: [string[], string[]] = [[], []];
        const shown = [0, 0];
        const look = () =>
          both.forEach((c, i) => {
            const v = c.snapshot().view;
            if (v === null || v.thrown === shown[i]) return;
            // One dart at a time, or the friend would miss one.
            expect(v.thrown).toBe(shown[i]! + 1);
            shown[i] = v.thrown;
            flights[i]!.push(JSON.stringify([flightSeen(v), v.last === 'mine' ? i : 1 - i, v.bust]));
          });
        const play = () => {
          look(); // the friend's dart may be answered in the tick it comes in
          both.forEach((c, i) => {
            const { phase, view, awaitingHost } = c.snapshot();
            if (phase.kind !== 'playing' || view === null || !view.isMyTurn) return;
            expect(awaitingHost).toBe(false);
            expect(c.submit(bots[i]!(view))).toBe(true);
            // Whatever the link is like, the thrower's own dart is there at once, and the turn has passed.
            expect(c.snapshot().view).toMatchObject({ thrown: view.thrown + 1, last: 'mine', isMyTurn: false });
          });
          look();
          const [h, g] = [m.host.current()!, m.guest.current()!];
          if (h.thrown === g.thrown && m.host.stateHash() !== m.guest.stateHash()) expect(g).toEqual(h);
        };
        expect(m.runUntil(all('round_over'), 600_000, play), `seed ${seed} round ${round}`).toBe(true);
        look();

        const log = m.host.commitLog();
        expect(m.guest.commitLog()).toEqual(log);
        expect(log.length).toBeGreaterThan(18); // nine darts each, at the very least
        expect(m.guest.stateHash()).toBe(m.host.stateHash());
        expect(m.guest.snapshot().phase).toMatchObject({ result: darts.result(m.host.current()!) });
        const ticks = log.at(-1)!.tick + 1;
        expect(compareReplays(darts, m.host.roundSeed(), log, ticks).divergedAt).toBeNull();
        expect(replay(darts, m.host.roundSeed(), log, ticks)).toBe(m.host.stateHash());

        expect(flights[0]).toHaveLength(log.length);
        expect(flights[1]).toEqual(flights[0]);
        // And every one of them ended where the wire said.
        const ends = flights[0].map((f) => (JSON.parse(f) as [{ x: number; y: number }[]])[0].at(-1));
        expect(ends).toMatchObject(log.map((e) => landingPoint(e.input)));

        for (const c of both) c.requestRematch();
        expect(m.runUntil(all('playing'), 5000)).toBe(true);
      }
      expect(m.hostSession.failure()).toBeNull();
      expect(m.guestSession.failure()).toBeNull();
    }
  });
});
