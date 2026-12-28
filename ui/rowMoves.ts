import { SETTLE_MS } from './pressGuard';

/*
 * PressGuard for a list that changes by itself, under a finger that is already on
 * its way. It asks row by row: what happens to one row must not hold up another,
 * or a stranger whose games come and go could keep the player from tapping any.
 */

/** One row, and since when it is where it is. Any monotonic ms. */
export type Row = { readonly key: string; readonly since: number };

/** A row that is new counts as moved too: a moment ago something else, or nothing, was in its place. */
export function rowsAfter(rows: readonly Row[], keys: readonly string[], now: number): readonly Row[] {
  return keys.map((key, i) => (rows[i]?.key === key ? rows[i]! : { key, since: now }));
}

/** `down`: when the finger came down. */
export function rowTapCounts(rows: readonly Row[], key: string, down: number): boolean {
  const row = rows.find((r) => r.key === key);
  return row !== undefined && down - row.since >= SETTLE_MS;
}
