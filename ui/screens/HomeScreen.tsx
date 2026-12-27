import { StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { cutNickname } from '../../framework/room/roomMessages';
import { Action, Chip, INK, MINE, MUTED, THEIRS, Toggle } from '../controls';
import { strings, type Lang } from '../i18n/strings';
import { useLang } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { useShell } from '../shell/store';
import { DISPLAY_MAX_SCALE, isRoomy, Page } from './Page';

const LANGS: readonly Lang[] = ['en', 'tr'];

export function HomeScreen() {
  const lang = useLang();
  const s = strings(lang);
  const { nickname, sound, haptics } = useShell((x) => x.settings);
  const problem = useShell((x) => x.view.problem);
  // The drawing makes room for what the player needs to read and to tap.
  const roomy = isRoomy(useWindowDimensions()) && problem === null;
  const { canJoin, change, host, join, openDemo } = useShell.getState();
  return (
    <Page
      actions={
        <>
          <Action label={s.host} look="solid" color={MINE} onPress={host} />
          <Action label={s.join} look="soft" color={THEIRS} onPress={join} disabled={!canJoin} />
          {canJoin ? null : <Text style={styles.note}>{s.hostOnly}</Text>}
        </>
      }>
      {/* The long press opens the debug screen. Nothing a player needs to know. */}
      <Text style={styles.title} maxFontSizeMultiplier={DISPLAY_MAX_SCALE} accessibilityRole="header" onLongPress={openDemo}>
        {s.appTitle}
      </Text>

      <View>
        <Text style={styles.label}>{s.nickname}</Text>
        <TextInput
          style={styles.name}
          value={nickname}
          onChangeText={(text) => change({ nickname: text })}
          // Not while typing: it would take away the space before the next word.
          onBlur={() => change({ nickname: cutNickname(nickname) })}
          placeholder={s.noName}
          placeholderTextColor="#8a939c"
          maxLength={24}
          autoCorrect={false}
          returnKeyType="done"
          accessibilityLabel={s.nickname}
        />
      </View>

      <View style={styles.settings}>
        <View style={styles.row} accessibilityLabel={s.language}>
          {LANGS.map((l) => (
            <Chip key={l} big label={strings(l).languageName} selected={l === lang} onPress={() => change({ lang: l })} />
          ))}
        </View>
        <View style={styles.row}>
          <Toggle label={s.sound} on={sound} onChange={(on) => change({ sound: on })} />
          <Toggle label={s.vibration} on={haptics} onChange={(on) => change({ haptics: on })} />
        </View>
      </View>

      <View style={styles.middle}>{roomy ? <PairMark friend="here" size={2} /> : null}</View>
    </Page>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 40, lineHeight: 44, fontWeight: '900', letterSpacing: -1, color: INK },
  label: { fontSize: 16, color: MUTED },
  name: { minHeight: 56, fontSize: 28, fontWeight: '700', color: MINE, paddingHorizontal: 0, paddingVertical: 6, borderBottomWidth: 3, borderColor: MINE },
  settings: { gap: 8 },
  middle: { flexGrow: 1, justifyContent: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 8 },
  note: { fontSize: 16, lineHeight: 22, color: MUTED, textAlign: 'center' },
});
