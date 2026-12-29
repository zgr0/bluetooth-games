import { describe, expect, it } from 'vitest';

import { parseFen } from './fen';
import { divide, perft, PERFT, perftKinds } from './perft';

// Depths 1 to 4. Not named "determinism", so that the hook after every edit does
// not wait for it. Depth 5 and more: perft.determinism.test.ts.

describe('perft', () => {
  for (const c of PERFT) {
    const { position } = parseFen(c.fen);

    it.each([1, 2, 3, 4])(`${c.name}, depth %i`, (depth) => {
      const nodes = perft(position, depth);
      if (nodes !== c.nodes[depth - 1]) console.error(`${c.name}, depth ${depth}\n${divide(position, depth)}`);
      expect(nodes).toBe(c.nodes[depth - 1]);
    }, 60_000);

    for (const depth of [1, 2, 3]) {
      const kinds = c.kinds?.[depth];
      if (kinds) it(`${c.name}, depth ${depth}: captures, en passant, castles, promotions, checks, mates`, () => expect(perftKinds(position, depth)).toEqual(kinds), 60_000);
    }
  }
});
