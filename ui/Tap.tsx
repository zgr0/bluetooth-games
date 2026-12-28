import { useRef } from 'react';
import { Pressable, type PressableProps } from 'react-native';

import { pressGuard } from './pressGuard';

type Props = Omit<PressableProps, 'onPress' | 'onPressIn' | 'onPressOut' | 'onLongPress'> & {
  onPress: () => void;
  /** Pressed and held. Without it, a long press is a tap like any other. */
  onHold?: () => void;
  /** One more reason to ignore a tap. `down`: when the finger came down, on the clock of performance.now(). */
  counts?: (down: number) => boolean;
};

/** A Pressable that ignores a tap meant for the screen before. For everything one can tap in the shell. */
export function Tap({ onPress, onHold, counts, ...rest }: Props) {
  /** Null without a finger: a screen reader presses without touching. */
  const down = useRef<number | null>(null);
  return (
    <Pressable
      {...rest}
      onPressIn={() => {
        down.current = performance.now();
      }}
      onPressOut={() => {
        // Not right now: React Native often calls onPress just after this one.
        queueMicrotask(() => {
          down.current = null;
        });
      }}
      onLongPress={
        onHold === undefined
          ? undefined
          : () => {
              if (pressGuard.allows(down.current ?? performance.now())) onHold();
            }
      }
      onPress={() => {
        const at = down.current ?? performance.now();
        if (pressGuard.allows(at) && (counts?.(at) ?? true)) onPress();
      }}
    />
  );
}
