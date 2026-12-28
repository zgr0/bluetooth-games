import { xorshift32 } from '../../framework/sim/xorshift32';
import type { MemoryView } from './memory';

/** How many cards it keeps in mind, about as many as a person. */
const REMEMBERS = 6;

/**
 * A player that sees only what is on its screen, a function of the seed and of
 * what it has seen. Call `watch` with every view, also on the friend's turn, and
 * `choose` for the next card; -1 if there is none to turn.
 */
export function memoryBot(seed: number) {
  let r = xorshift32(seed);
  /** Cards seen and not taken yet, the latest last. */
  let seen: { readonly cell: number; readonly face: number }[] = [];

  function watch({ faces, owners }: MemoryView): void {
    // Cards that were taken, or that belong to the last round: they lie differently now.
    seen = seen.filter((c) => owners[c.cell] === '' && (faces[c.cell] === -1 || faces[c.cell] === c.face));
    faces.forEach((face, cell) => {
      if (face === -1 || owners[cell] !== '') return;
      if (seen.at(-1)?.cell === cell) return;
      seen = [...seen.filter((c) => c.cell !== cell), { cell, face }].slice(-REMEMBERS);
    });
  }

  function choose({ faces, owners }: MemoryView): number {
    const down = faces.flatMap((face, cell) => (face === -1 ? [cell] : []));
    const open = faces.findIndex((face, cell) => face !== -1 && owners[cell] === '');
    const twinOf = (cell: number, face: number) => seen.find((c) => c.face === face && c.cell !== cell && faces[c.cell] === -1);
    const sure = open >= 0 ? twinOf(open, faces[open]!) : seen.find((c) => faces[c.cell] === -1 && twinOf(c.cell, c.face) !== undefined);
    if (sure !== undefined) return sure.cell;
    r = xorshift32(r);
    const fresh = down.filter((cell) => !seen.some((c) => c.cell === cell));
    const from = fresh.length > 0 ? fresh : down;
    return from.length === 0 ? -1 : from[(r >>> 8) % from.length]!;
  }

  /** For a new round. */
  function forget(): void {
    seen = [];
  }

  return { watch, choose, forget };
}
