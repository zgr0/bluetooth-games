import { CameraView } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Action, INK } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { useShell } from '../shell/store';
import { BOTTOM_BAR, TOP_BAR } from './Page';
import { ProblemCard } from './ProblemCard';

/** The camera is on only while this is on screen. */
export function QrScanScreen() {
  const s = useStrings();
  const { back, scanned } = useShell.getState();
  const [says, setSays] = useState<'scanHint' | 'unrelatedQr' | 'cameraFailed'>('scanHint');
  /** The camera reports the same code again with every frame. */
  const last = useRef<string | null>(null);
  const onCode = (text: string) => {
    if (text === last.current) return;
    last.current = text;
    if (!scanned(text)) setSays('unrelatedQr');
  };
  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <CameraView
        style={StyleSheet.absoluteFill}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(r) => onCode(r.data)}
        onMountError={() => setSays('cameraFailed')}
      />
      <View style={styles.space} pointerEvents="none">
        <View style={styles.frame} />
      </View>
      <View style={styles.panel}>
        <ScrollView contentContainerStyle={styles.content}>
          <ProblemCard />
          <Text style={styles.text} accessibilityLiveRegion="polite">
            {s[says]}
          </Text>
          <Action label={s.back} look="quiet" color={INK} onPress={back} />
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000', paddingTop: TOP_BAR },
  space: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  frame: { width: 270, height: 270, maxHeight: '100%', borderRadius: 28, borderWidth: 5, borderColor: '#fff' },
  panel: { maxHeight: '65%', backgroundColor: '#fff', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: BOTTOM_BAR },
  content: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 8, gap: 16 },
  text: { fontSize: 20, lineHeight: 27, fontWeight: '700', color: INK, textAlign: 'center' },
});
