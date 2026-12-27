/** Which runtime permission is needed when. Plain data, so that tests can load it. */

export type Need = 'host' | 'join' | 'camera';

/** Android 12, where Bluetooth got its own runtime permissions. */
const NEARBY_API = 31;

const PREFIX = 'android.permission.';
const SCAN = `${PREFIX}BLUETOOTH_SCAN`;
const ADVERTISE = `${PREFIX}BLUETOOTH_ADVERTISE`;
const CONNECT = `${PREFIX}BLUETOOTH_CONNECT`;
const CAMERA = `${PREFIX}CAMERA`;

export function permissionsFor(
  need: Need,
  apiLevel: number
): { readonly supported: boolean; readonly permissions: readonly string[] } {
  if (need === 'camera') return { supported: true, permissions: [CAMERA] };
  if (apiLevel >= NEARBY_API) {
    return { supported: true, permissions: [need === 'host' ? ADVERTISE : SCAN, CONNECT] };
  }
  // Scanning on older phones needs location, which this app never asks for.
  return { supported: need === 'host', permissions: [] };
}

export type Answer = 'granted' | 'denied' | 'never_ask_again';
export type PrimerStep = 'explain' | 'go' | 'denied' | 'open_settings';

/** Which screen to show. `answers` is null until the system dialog has been shown. */
export function primerStep(alreadyGranted: boolean, answers: readonly Answer[] | null): PrimerStep {
  if (alreadyGranted) return 'go';
  if (answers === null) return 'explain';
  // Asking again does nothing once one of them is refused for good.
  if (answers.includes('never_ask_again')) return 'open_settings';
  return answers.includes('denied') ? 'denied' : 'go';
}
