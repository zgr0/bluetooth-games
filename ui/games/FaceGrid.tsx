import { memo } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { CAST } from '../../games/findface/cast';
import { INK, LINE } from '../controls';
import { useLang, useStrings } from '../i18n/useStrings';
import { Tap } from '../Tap';
import { faceArt } from './faceArt';
import { tagsOf, traitLines } from './faceText';

const COLUMNS = 4;
const ROWS = Math.ceil(CAST.characters.length / COLUMNS);

/** The whole cast, always in the same places. */
export function FaceGrid({ width, height, down, marked, color, onPress, onHold }: {
  width: number;
  height: number;
  /** Whether this one is flipped down. */
  down?: (character: number) => boolean;
  /** Gets a frame in `color`, or -1. */
  marked: number;
  color: string;
  /** Both must stay the same functions, or every tap draws all faces again. */
  onPress: (character: number) => void;
  onHold: (character: number) => void;
}) {
  const w = Math.floor(width / COLUMNS);
  const h = Math.floor(height / ROWS);
  return (
    <View style={[styles.grid, { width: w * COLUMNS }]}>
      {CAST.characters.map((_, c) => (
        <Face
          key={c}
          character={c}
          width={w}
          height={h}
          down={down?.(c) === true}
          frame={c === marked ? color : null}
          onPress={onPress}
          onHold={onHold}
        />
      ))}
    </View>
  );
}

const Face = memo(function Face({ character, width, height, down, frame, onPress, onHold }: {
  character: number;
  width: number;
  height: number;
  down: boolean;
  frame: string | null;
  onPress: (character: number) => void;
  onHold: (character: number) => void;
}) {
  const s = useStrings();
  const lang = useLang();
  const { name, art } = CAST.characters[character]!;
  return (
    <Tap
      onPress={() => onPress(character)}
      onHold={() => onHold(character)}
      style={{ width, height, padding: 2 }}
      accessibilityRole="button"
      accessibilityState={{ selected: frame !== null }}
      accessibilityLabel={[name, ...(down ? [s.face.down] : []), ...traitLines(character, lang)].join(', ')}>
      <View style={[styles.tile, down && styles.down, frame !== null && { borderColor: frame, borderWidth: 4 }]}>
        {down ? null : <Portrait character={character} art={art} width={width} height={height} />}
        {/* Fills its tile already, whatever the player's text size. */}
        <Text allowFontScaling={false} numberOfLines={1} style={[styles.name, down && styles.nameDown]}>
          {name}
        </Text>
      </View>
    </Tap>
  );
});

/** The picture, or what stands in for it. */
function Portrait({ character, art, width, height }: { character: number; art: string; width: number; height: number }) {
  const picture = faceArt(art);
  if (picture !== null) return <Image source={picture} style={styles.picture} resizeMode="cover" />;
  const band = Math.round(height * 0.14);
  // Somebody who has everything needs two lines between the bands, or on a small phone all of them in one.
  const space = height - 2 * band - NAME_H - 7;
  const oneLine = Math.min(space / 1.25, (width - 10) / 6.5);
  const size = Math.floor(Math.min(18, Math.max(space / 2.5, oneLine)));
  return (
    <>
      <View style={[styles.band, { height: band, backgroundColor: tagsOf(character, 'top')[0], top: 0 }]} />
      <Text allowFontScaling={false} style={[styles.tags, { top: band, bottom: band + NAME_H, fontSize: size, lineHeight: Math.floor(size * 1.25) }]}>
        {tagsOf(character, 'middle').join('')}
      </Text>
      <View style={[styles.band, { height: band, backgroundColor: tagsOf(character, 'bottom')[0], bottom: NAME_H }]} />
    </>
  );
}

const NAME_H = 15;

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { flex: 1, borderRadius: 10, borderWidth: 1.5, borderColor: LINE, backgroundColor: '#fff', overflow: 'hidden', justifyContent: 'flex-end' },
  down: { backgroundColor: '#475569', borderColor: '#475569', justifyContent: 'center' },
  // With a size of its own, or it is drawn in the size of the file.
  picture: { position: 'absolute', width: '100%', height: '100%' },
  band: { position: 'absolute', left: 0, right: 0 },
  tags: { position: 'absolute', left: 0, right: 0, textAlign: 'center', textAlignVertical: 'center', includeFontPadding: false },
  name: { fontSize: 12, height: NAME_H, lineHeight: NAME_H, fontWeight: '800', color: INK, textAlign: 'center', backgroundColor: '#ffffffd9' },
  nameDown: { color: '#94a3b8', backgroundColor: 'transparent', fontWeight: '600' },
});
