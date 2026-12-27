import { Canvas, Path } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';

import { INK } from './controls';
import { qrPath } from './qrPath';

/** A QR code on its own white card, about `width` wide, whatever colour is around it. */
export function QrCode({ text, width, label }: { text: string; width: number; label: string }) {
  const { d, size } = useMemo(() => qrPath(text), [text]);
  // Whole pixels per module, or some would be drawn wider than others.
  const cell = PixelRatio.roundToNearestPixel(Math.floor(PixelRatio.getPixelSizeForLayoutSize(width - 2 * EDGE) / size) / PixelRatio.get());
  const side = cell * size;
  return (
    <View style={styles.card} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Canvas style={{ width: side, height: side }}>
        <Path path={d} color={INK} antiAlias={false} transform={[{ scale: cell }]} />
      </Canvas>
    </View>
  );
}

/** Around the quiet zone, so that the round corners cut nothing off it. */
const EDGE = 8;

const styles = StyleSheet.create({
  card: { padding: EDGE, borderRadius: 24, backgroundColor: '#fff', alignSelf: 'center' },
});
