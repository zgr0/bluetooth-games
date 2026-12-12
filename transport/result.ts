/**
 * Errors are values in transport/ and protocol/ (CLAUDE.md → Conventions).
 * Nothing below the UI throws on an expected failure: a dropped link or a
 * malformed frame is data the caller must handle, not an exception that
 * unwinds through a tick loop.
 */
export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };
export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/**
 * Shared success value for `Result<void, …>`. Hot-path calls (send, offer)
 * return this instead of allocating a fresh object every tick.
 */
export const OK_VOID: Ok<void> = Object.freeze({ ok: true, value: undefined }) as Ok<void>;
