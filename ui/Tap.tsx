import { useRef } from 'react';
import { Pressable, type PressableProps } from 'react-native';

import { pressGuard } from './pressGuard';

type Props = Omit<PressableProps, 'onPress' | 'onPressIn' | 'onPressOut' | 'onLongPress'> & { onPress: () => void };

/** A Pressable that ignores a tap meant for the screen before. For everything one can tap in the shell. */
export function Tap({ onPress, ...rest }: Props) {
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
      onPress={() => {
        if (pressGuard.allows(down.current ?? performance.now())) onPress();
      }}
    />
  );
}
