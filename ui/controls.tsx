import { StyleSheet, Switch, Text, View } from 'react-native';

import { Tap } from './Tap';

export const INK = '#1b1f24';
export const MUTED = '#5c6670';
export const LINE = '#cfd5dc';
/** The viewer's own colour, and the other player's. */
export const MINE = '#2563eb';
export const THEIRS = '#db2777';
export const SURFACE = '#f6f7f9';

/** The smallest height a finger hits reliably. */
const TOUCH = 48;

export function Button({ label, onPress, disabled, subtle }: { label: string; onPress: () => void; disabled?: boolean; subtle?: boolean }) {
  return (
    <Tap
      onPress={onPress}
      disabled={disabled}
      style={[styles.button, subtle && styles.buttonSubtle, disabled && styles.buttonDisabled]}
      accessibilityRole="button">
      <Text style={[styles.buttonText, subtle && styles.buttonTextSubtle]}>{label}</Text>
    </Tap>
  );
}

/** One of a group of choices. */
export function Chip({ label, selected, onPress, big }: { label: string; selected: boolean; onPress: () => void; big?: boolean }) {
  return (
    <Tap
      onPress={onPress}
      style={[styles.chip, big && styles.chipBig, selected && styles.chipOn]}
      accessibilityRole="button"
      accessibilityState={{ selected }}>
      <Text style={[styles.chipText, big && styles.chipTextBig, selected && styles.chipTextOn]}>{label}</Text>
    </Tap>
  );
}

/**
 * The big buttons of the shell's screens. `solid` is the one main action, `soft`
 * the other way to go, `white` the main action on a coloured screen, and `quiet`
 * the way out.
 */
export function Action({ label, onPress, color, look, disabled, tight }: {
  label: string;
  onPress: () => void;
  /** Of the button, or of the text where the button itself is light. */
  color: string;
  look: 'solid' | 'soft' | 'white' | 'quiet';
  disabled?: boolean;
  /** For three in a row, or a name in the label: stays on one line, in smaller letters if it must. */
  tight?: boolean;
}) {
  const background = { solid: color, soft: '#fff', white: '#fff', quiet: 'transparent' }[look];
  return (
    <Tap
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: background },
        look === 'soft' && { borderWidth: 3, borderColor: color },
        look === 'quiet' && styles.actionQuiet,
        tight && styles.actionTight,
        pressed && styles.pressed,
        disabled && styles.actionDisabled,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true }}>
      <Text
        numberOfLines={tight ? 1 : undefined}
        adjustsFontSizeToFit={tight}
        style={[styles.actionText, look === 'quiet' && styles.actionTextQuiet, { color: look === 'solid' ? '#fff' : color }]}>
        {label}
      </Text>
    </Tap>
  );
}

export function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  // The whole row is the button; the switch only shows the state.
  return (
    <Tap
      onPress={() => onChange(!on)}
      style={styles.toggle}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}>
      <Text style={styles.toggleText}>{label}</Text>
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <Switch value={on} trackColor={{ true: MINE, false: LINE }} thumbColor="#fff" />
      </View>
    </Tap>
  );
}

const styles = StyleSheet.create({
  // Tight padding: three link chips must fit in one row on a 360 dp wide phone.
  chip: { paddingHorizontal: 7, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: LINE, backgroundColor: '#fff' },
  chipBig: { paddingHorizontal: 16, minHeight: TOUCH, minWidth: TOUCH, borderRadius: TOUCH / 2, justifyContent: 'center' },
  chipOn: { backgroundColor: INK, borderColor: INK },
  chipText: { fontSize: 12, color: INK },
  chipTextBig: { fontSize: 16, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  button: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: MINE, marginTop: 8 },
  buttonSubtle: { backgroundColor: 'transparent', borderWidth: 1, borderColor: LINE },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontWeight: '600' },
  buttonTextSubtle: { color: INK },
  action: { minHeight: 68, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 14, alignItems: 'center', justifyContent: 'center' },
  actionQuiet: { minHeight: TOUCH, paddingVertical: 10 },
  actionTight: { paddingHorizontal: 8 },
  actionDisabled: { opacity: 0.4 },
  actionText: { fontSize: 22, fontWeight: '800', textAlign: 'center' },
  actionTextQuiet: { fontSize: 18, fontWeight: '700' },
  pressed: { opacity: 0.75, transform: [{ scale: 0.98 }] },
  toggle: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 8 },
  toggleText: { fontSize: 17, color: INK },
});
