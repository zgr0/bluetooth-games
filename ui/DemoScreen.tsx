import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { ProfileName } from '../transport/fake/profiles';
import { Chip } from './controls';
import { PongDemo } from './PongDemo';
import { TicTacToeDemo } from './TicTacToeDemo';

const GAMES = [
  { label: 'Pong', Demo: PongDemo },
  { label: 'Tic-tac-toe', Demo: TicTacToeDemo },
] as const;

const PROFILES: { name: ProfileName; label: string }[] = [
  { name: 'good', label: 'Good · 30 ms' },
  { name: 'typical', label: 'Typical · 40±25' },
  { name: 'bad', label: 'Bad · 150, 2% loss' },
];

/**
 * Pick a game and play it against a bot on a simulated second phone. Temporary:
 * replaced by the real lobby once the native RFCOMM transport exists. Only the
 * radio is fake (ui/demo/localPhones.ts).
 */
export function DemoScreen() {
  const [game, setGame] = useState(0);
  const [profile, setProfile] = useState<ProfileName>('typical');
  const { Demo } = GAMES[game]!;

  return (
    <View style={styles.screen}>
      <View style={styles.row}>
        {GAMES.map((g, i) => (
          <Chip key={g.label} big label={g.label} selected={i === game} onPress={() => setGame(i)} />
        ))}
      </View>
      <View style={styles.row}>
        {PROFILES.map((p) => (
          <Chip key={p.name} label={p.label} selected={p.name === profile} onPress={() => setProfile(p.name)} />
        ))}
      </View>
      <Demo key={profile} profile={profile} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7f9', paddingHorizontal: 20, paddingTop: 48, alignItems: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginVertical: 6 },
});
