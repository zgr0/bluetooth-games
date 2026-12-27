import { Canvas, Circle, Fill, Group, Line, RoundedRect } from '@shopify/react-native-skia';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import type { FixedSynchronizable } from 'react-native-worklets';

import type { PlayerIndex } from '../../framework/gameModule';
import { INK, MINE, THEIRS } from '../controls';
import { fieldSize, fingerToField, UNITS_BALL_R, UNITS_H, UNITS_PADDLE_HALF, UNITS_PADDLE_INSET, UNITS_W } from '../pong/field';
import { usePongFrame } from '../worker/usePongFrame';

const THICK = 14;
const PADDLE_W = 2 * UNITS_PADDLE_HALF;

/**
 * The Pong field, as large as fits into `style`, the viewer at the bottom.
 * `children` lie over it.
 */
export function PongField({ frame, me, active, onFinger, label, style, children }: {
  frame: FixedSynchronizable<number>;
  me: PlayerIndex;
  /** False while no round is running or something lies over the field: the finger then counts as lifted. */
  active: boolean;
  /** Field units (fingerToField), or null. Must stay the same function. */
  onFinger: (x: number | null) => void;
  label: string;
  style: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const [space, setSpace] = useState({ width: 0, height: 0 });
  const { width, height } = fieldSize(space.width, space.height);
  // Drawn from shared values, so a frame never re-renders React.
  const { ballX, ballY, mine, theirs } = usePongFrame(frame);
  /** Where the finger is, in pixels, also while nobody wants to know. */
  const finger = useRef<number | null>(null);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    setSpace({ width: w, height: h });
  }, []);
  const follow = (e: GestureResponderEvent) => {
    finger.current = e.nativeEvent.locationX;
    if (active) onFinger(fingerToField(finger.current, width, me));
  };
  const release = () => {
    finger.current = null;
    onFinger(null);
  };
  // A finger that lies still sends nothing, so one that was there first has to be
  // told when the round begins, and taken back when it ends or the field goes.
  useEffect(() => {
    if (!active) return;
    if (finger.current !== null) onFinger(fingerToField(finger.current, width, me));
    return () => onFinger(null);
  }, [active, width, me, onFinger]);

  return (
    <View style={[style, styles.centre]} onLayout={onLayout}>
      <View
        style={{ width, height }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={follow}
        onResponderMove={follow}
        onResponderRelease={release}
        onResponderTerminate={release}
        accessibilityLabel={label}>
        {/* pointerEvents none: the finger's position must be relative to the field. */}
        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
          <Fill color={INK} />
          <Group transform={[{ scale: width / UNITS_W }]}>
            <Line p1={{ x: 0, y: UNITS_H / 2 }} p2={{ x: UNITS_W, y: UNITS_H / 2 }} color="#3b444e" strokeWidth={3} />
            <RoundedRect x={theirs} y={UNITS_PADDLE_INSET - THICK} width={PADDLE_W} height={THICK} r={6} color={THEIRS} />
            <RoundedRect x={mine} y={UNITS_H - UNITS_PADDLE_INSET} width={PADDLE_W} height={THICK} r={6} color={MINE} />
            <Circle cx={ballX} cy={ballY} r={UNITS_BALL_R} color="#ffffff" />
          </Group>
        </Canvas>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
});
