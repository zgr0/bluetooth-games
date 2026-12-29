/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import { parseFen } from './fen';
import { divide, perft, PERFT, perftKinds } from './perft';

const FULL = import.meta.env.MODE === 'full';
const TIMEOUT_MS = 15 * 60_000;

/**
 * Depth 5 and more, only in `npm run test:determinism:full`. The large positions
 * have a test file each, because vitest runs files side by side but the tests of
 * one file in a row.
 */
export function describeFullPerft(names: readonly string[]): void {
  describe.skipIf(!FULL)('perft, depth 5 and more', () => {
    for (const name of names) {
      const c = PERFT.find((k) => k.name === name)!;
      const { position } = parseFen(c.fen);
      for (let depth = 5; depth <= c.nodes.length; depth++) {
        it(`${name}, depth ${depth}: ${c.nodes[depth - 1]}`, () => {
          const nodes = perft(position, depth);
          if (nodes !== c.nodes[depth - 1]) console.error(`${name}, depth ${depth}\n${divide(position, depth)}`);
          expect(nodes).toBe(c.nodes[depth - 1]);
        }, TIMEOUT_MS);
      }
    }
  });
}

/** What the last moves are at depth 4, where the source says it. */
export function describeFullKinds(): void {
  describe.skipIf(!FULL)('perft, kinds of moves at depth 4', () => {
    for (const c of PERFT) {
      const kinds = c.kinds?.[4];
      if (kinds) it(c.name, () => expect(perftKinds(parseFen(c.fen).position, 4)).toEqual(kinds), TIMEOUT_MS);
    }
  });
}
