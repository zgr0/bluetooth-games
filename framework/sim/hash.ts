import type { AnyGameModule } from '../gameModule';

export const FNV_OFFSET = 0x811c9dc5;
export const FNV_PRIME = 0x01000193;

/** FNV-1a 32-bit over `bytes[0..len)`. Integer-only: Math.imul keeps it exact. */
export function fnv1a32(bytes: Uint8Array, len: number): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < len; i++) h = Math.imul(h ^ bytes[i]!, FNV_PRIME);
  return h >>> 0;
}

/** Scratch buffer big enough for `module.serialize`. Allocate once, reuse per tick. */
export function hashScratch(module: AnyGameModule): Uint8Array {
  return new Uint8Array(module.maxStateBytes);
}

/** Hash of a state's canonical serialization. `scratch` comes from `hashScratch`. */
export function hashState<S>(
  module: { serialize(state: Readonly<S>, out: Uint8Array): number },
  state: Readonly<S>,
  scratch: Uint8Array
): number {
  return fnv1a32(scratch, module.serialize(state, scratch));
}
