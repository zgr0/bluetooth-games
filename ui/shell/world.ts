import type { ShellWorld } from './shellTypes';
import { createSimulatedWorld } from './simulatedFriend';

/**
 * The one place that decides whether the friend is real. To be replaced, both
 * together, when the native Bluetooth module exists. The screens need to know
 * before the first view arrives: the app does not declare the Bluetooth
 * permissions yet, and Android refuses an undeclared one for good.
 */
export const SIMULATED = true;

/** Runs on the worker, so it must not load React Native or Expo. */
export function createWorld(seed: number): ShellWorld {
  return createSimulatedWorld(seed, 'typical');
}
