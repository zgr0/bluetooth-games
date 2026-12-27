import { StatusBar } from 'expo-status-bar';
import { useEffect, useLayoutEffect } from 'react';
import { AppState, BackHandler } from 'react-native';

import { DemoScreen } from './DemoScreen';
import { pressGuard } from './pressGuard';
import { HomeScreen } from './screens/HomeScreen';
import { HostScreen } from './screens/HostScreen';
import { JoinScreen } from './screens/JoinScreen';
import { PrimerScreen } from './screens/PrimerScreen';
import { QrScanScreen } from './screens/QrScanScreen';
import { RoomPlaceholder } from './screens/RoomPlaceholder';
import { screenFor, useShell, whatIsShown } from './shell/store';
import { usePowerSave } from './shell/usePowerSave';

export function App() {
  usePhone();
  const route = useShell((s) => s.route);
  const screen = useShell((s) => screenFor(s.route, s.view));
  const shown = useShell((s) => whatIsShown(s.route, s.view, s.attempt));
  // Once it is there, not when it was decided: drawing it can take a while.
  useLayoutEffect(() => pressGuard.show(shown, performance.now()), [shown]);
  switch (screen) {
    case 'home':
      return <HomeScreen />;
    case 'primer':
      return typeof route === 'string' ? null : <PrimerScreen primer={route} />;
    case 'host':
      return <HostScreen />;
    case 'join':
      return <JoinScreen />;
    case 'qr':
      return <QrScanScreen />;
    case 'lobby':
    case 'match':
      return <RoomPlaceholder />;
    case 'demo':
      return (
        <>
          <DemoScreen />
          <StatusBar style="dark" />
        </>
      );
  }
}

/** What the phone tells us, whatever is on screen. */
function usePhone(): void {
  const powerSave = usePowerSave();
  const { back, resumed, setPowerSave } = useShell.getState();
  useEffect(() => setPowerSave(powerSave), [powerSave, setPowerSave]);
  useEffect(() => {
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') resumed();
    });
    // A new function each time, never `back` itself. When Android rebuilds the
    // activity, as after a change of font size, the new App mounts before the old
    // one goes, and React Native tells handlers apart by identity: the old App
    // would take the new one's away, and back would leave the app from any screen.
    const button = BackHandler.addEventListener('hardwareBackPress', () => back());
    return () => {
      app.remove();
      button.remove();
    };
  }, [back, resumed]);
}
