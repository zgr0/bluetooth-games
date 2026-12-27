import { addLowPowerModeListener, isLowPowerModeEnabledAsync } from 'expo-battery';
import { useEffect } from 'react';
import { AppState } from 'react-native';

/**
 * Reports whether Android's battery saver is on: once it is known, and again
 * after everything that may have changed it. Nothing before that, because a guess
 * would reach the friend's screen.
 *
 * Not expo-battery's own useLowPowerMode(): its module does not listen while the
 * app is in the background, and that is where the player is when switching the
 * saver on or off in the system settings. So look again on the way back.
 */
export function usePowerSave(report: (on: boolean) => void): void {
  useEffect(() => {
    // Always asks, also when told: answers come in order, so the last one is the newest.
    const look = () => {
      isLowPowerModeEnabledAsync().then(report, () => {}); // unknown: stay with what we had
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
  }, [report]);
}
