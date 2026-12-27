import { addLowPowerModeListener, isLowPowerModeEnabledAsync } from 'expo-battery';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * Whether Android's battery saver is on, kept up to date.
 *
 * Not expo-battery's own useLowPowerMode(): its module does not listen while the
 * app is in the background, and that is where the player is when switching the
 * saver on or off in the system settings. So look again on the way back.
 */
export function usePowerSave(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    // Always asks, also when told: answers come in order, so the last one is the newest.
    const look = () => {
      isLowPowerModeEnabledAsync().then(setOn, () => {}); // unknown: stay with what we had
    };
    look();
    const mode = addLowPowerModeListener(look);
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') look();
    });
    return () => {
      mode.remove();
      app.remove();
    };
  }, []);
  return on;
}
