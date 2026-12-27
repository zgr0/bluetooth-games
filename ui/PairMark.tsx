import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { INK, MINE, THEIRS } from './controls';

/** How far the ball goes to either side. */
const TRAVEL = 22;
const HEIGHT = 76;

/**
 * The two phones, blue for the player and pink for the friend, with the ball
 * between them. While the friend is still missing its phone is an outline, and
 * the ball goes back and forth. Decoration: the text beside it says the same.
 */
export function PairMark({ friend, onColor, size = 1 }: { friend: 'here' | 'missing'; onColor?: boolean; size?: number }) {
  const x = useSharedValue(0);
  const moves = !useReducedMotion() && friend === 'missing';
  useEffect(() => {
    if (moves) {
      x.value = -TRAVEL;
      x.value = withRepeat(withTiming(TRAVEL, { duration: 700, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else {
      x.value = 0;
    }
    return () => cancelAnimation(x);
  }, [moves, x]);
  const ball = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const line = onColor ? '#fff' : 'transparent';
  return (
    <View
      style={[styles.row, { transform: [{ scale: size }], marginVertical: ((size - 1) * HEIGHT) / 2 }]}
      importantForAccessibility="no-hide-descendants">
      <View style={[styles.phone, styles.left, { backgroundColor: MINE, borderColor: line }]} />
      <Animated.View style={[styles.ball, { backgroundColor: onColor ? '#fff' : INK }, ball]} />
      <View
        style={[
          styles.phone,
          styles.right,
          friend === 'here' ? { backgroundColor: THEIRS, borderColor: line } : [styles.missing, { borderColor: onColor ? '#fff' : THEIRS }],
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 26, height: HEIGHT },
  phone: { width: 36, height: 62, borderRadius: 9, borderWidth: 3 },
  left: { transform: [{ rotate: '-8deg' }] },
  right: { transform: [{ rotate: '8deg' }] },
  missing: { borderStyle: 'dashed' },
  ball: { width: 12, height: 12, borderRadius: 6 },
});
