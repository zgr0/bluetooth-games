import { useFrameCallback, useSharedValue } from 'react-native-reanimated';
import type { FixedSynchronizable } from 'react-native-worklets';

import { NO_FRAME, UNITS_H, UNITS_PADDLE_HALF, UNITS_W, unpackFrame } from '../pong/field';

/**
 * Copies the newest frame into shared values once per displayed frame, on the
 * UI thread. The JS thread is not involved, so it cannot hold a frame up.
 * Paddles come back as their left edge.
 */
export function usePongFrame(frame: FixedSynchronizable<number>) {
  const ballX = useSharedValue(UNITS_W / 2);
  const ballY = useSharedValue(UNITS_H / 2);
  const mine = useSharedValue(UNITS_W / 2 - UNITS_PADDLE_HALF);
  const theirs = useSharedValue(UNITS_W / 2 - UNITS_PADDLE_HALF);
  useFrameCallback(() => {
    'worklet';
    const code = frame.getDirty();
    if (code === NO_FRAME) return;
    const f = { ballX: 0, ballY: 0, mine: 0, theirs: 0 };
    unpackFrame(code, f);
    ballX.value = f.ballX;
    ballY.value = f.ballY;
    mine.value = f.mine - UNITS_PADDLE_HALF;
    theirs.value = f.theirs - UNITS_PADDLE_HALF;
  });
  return { ballX, ballY, mine, theirs };
}
