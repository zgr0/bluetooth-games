import { Pressable, StyleSheet, Text } from 'react-native';

export const INK = '#1b1f24';
export const MUTED = '#5c6670';
export const LINE = '#cfd5dc';
/** The viewer's own colour, and the other player's. */
export const MINE = '#2563eb';
export const THEIRS = '#db2777';

export function Button({ label, onPress, disabled, subtle }: { label: string; onPress: () => void; disabled?: boolean; subtle?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.button, subtle && styles.buttonSubtle, disabled && styles.buttonDisabled]}
      accessibilityRole="button">
      <Text style={[styles.buttonText, subtle && styles.buttonTextSubtle]}>{label}</Text>
    </Pressable>
  );
}

/** One of a group of choices. */
export function Chip({ label, selected, onPress, big }: { label: string; selected: boolean; onPress: () => void; big?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.chip, big && styles.chipBig, selected && styles.chipOn]}
      accessibilityRole="button"
      accessibilityState={{ selected }}>
      <Text style={[styles.chipText, big && styles.chipTextBig, selected && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Tight padding: three link chips must fit in one row on a 360 dp wide phone.
  chip: { paddingHorizontal: 7, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: LINE, backgroundColor: '#fff' },
  chipBig: { paddingHorizontal: 16 },
  chipOn: { backgroundColor: INK, borderColor: INK },
  chipText: { fontSize: 12, color: INK },
  chipTextBig: { fontSize: 16, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  button: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: MINE, marginTop: 8 },
  buttonSubtle: { backgroundColor: 'transparent', borderWidth: 1, borderColor: LINE },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontWeight: '600' },
  buttonTextSubtle: { color: INK },
});
