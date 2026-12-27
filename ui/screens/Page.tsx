import { StatusBar as StatusBarStyle } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StatusBar, StyleSheet, View } from 'react-native';

import { SURFACE } from '../controls';
import { ProblemCard } from './ProblemCard';

/**
 * Android draws the app under its own bars. There is no way to ask for the
 * lower one's height without another package, so this is its largest usual one.
 */
export const TOP_BAR = StatusBar.currentHeight ?? 24;
export const BOTTOM_BAR = 48;

/** The top right corner in a room, kept free for the badge of a simulated friend. */
export const CORNER_W = 92;

/** Largest text needs no more magnifying, and at twice its size one word would not fit the screen. */
export const DISPLAY_MAX_SCALE = 1.2;

/** Whether there is space for a picture besides what the player needs. */
export function isRoomy({ height, fontScale }: { height: number; fontScale: number }): boolean {
  return height > 740 && fontScale <= 1.3;
}

/**
 * What every screen has in common: clear of Android's bars and of the keyboard,
 * scrolls when it does not fit, actions at the bottom near the thumb, and the
 * reason if something went wrong: at the top, or in place of the actions if there
 * are none.
 */
export function Page({ color = SURFACE, children, actions }: { color?: string; children?: ReactNode; actions: ReactNode | null }) {
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.page, { backgroundColor: color }]}>
      <StatusBarStyle style={color === SURFACE ? 'dark' : 'light'} />
      {/* A padding of its own: KeyboardAvoidingView replaces the one it is given. */}
      <View style={styles.bars}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {actions === null ? null : <ProblemCard />}
          {children}
          <View style={styles.actions}>{actions ?? <ProblemCard />}</View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  bars: { flex: 1, paddingTop: TOP_BAR, paddingBottom: BOTTOM_BAR },
  content: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 20, paddingBottom: 8, gap: 20 },
  actions: { marginTop: 'auto', paddingTop: 8, gap: 12 },
});
