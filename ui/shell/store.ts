import { Linking, Platform } from 'react-native';

import { playCue, prepareSound } from '../feedback/play';
import { checkPermissions, requestPermissions } from '../permissions/request';
import { mmkvStorage } from '../settings/mmkvStorage';
import { startShell } from '../worker/shellClient';
import { createShellStore } from './createShellStore';
import { SIMULATED } from './world';

export { BACK_AGAIN_MS, canRetry, screenFor, whatIsShown, type Primer, type Route, type Screen } from './createShellStore';

/**
 * The app's one shell. It starts when this file is loaded, and is never disposed.
 * `shellClient` has what must not go through React: the frames and the finger.
 */
export const { useShell, client: shellClient } = createShellStore({
  start: startShell,
  now: () => performance.now(),
  storage: mmkvStorage(),
  simulated: SIMULATED,
  apiLevel: Number(Platform.Version),
  checkPermissions,
  requestPermissions,
  openSettings: () => {
    Linking.openSettings().catch(() => {}); // the primer stays, and says where to look
  },
  playCue,
  prepareSound,
});
