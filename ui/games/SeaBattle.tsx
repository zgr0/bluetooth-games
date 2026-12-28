import { useCallback, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import { cellsOf, conflicts, randomFleet, shipAt, SHIPS, tapFleet, type Fleet, type Placing } from '../../games/seabattle/fleet';
import type { SeaView } from '../../games/seabattle/seabattle';
import { Action, INK, MINE, MUTED, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import type { ShellView } from '../shell/shellTypes';
import { useShell } from '../shell/store';
import { SeaGrid, squareName } from './SeaGrid';

type Secret = NonNullable<ShellView['game']>['secret'];

const TITLE_H = 48;
const HINT_H = 48;
const BUTTONS_H = 84;
/** Least space for the player's own ships below the friend's waters. */
const STRIP_H = 116;
const LABEL_H = 20;

/** No simulation: any seed will do, and the friend never gets to know it. */
const newFleet = (): Placing => ({ fleet: randomFleet(Math.floor(Math.random() * 0x100000000)), picked: -1 });

/** Sea Battle, from placing the ships to the friend's fleet at the end. */
export function SeaBattle({ view, secret }: { view: SeaView | null; secret: Secret }) {
  const [height, setHeight] = useState(0);
  const { width } = useWindowDimensions();
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  const space = { width: width - 12, height };
  return (
    <View style={styles.page} onLayout={onLayout}>
      {/* Not before onLayout has told how large it can be. */}
      {height === 0 ? null : secret?.stage !== 'commit' ? (
        <Shooting view={view} secret={secret} {...space} />
      ) : secret.ready ? (
        <Waiting fleet={view?.fleet ?? null} {...space} />
      ) : (
        // Mounted anew for every round, and so with a new fleet: the friend may know a part of the last one.
        <PlacingShips friendReady={secret.friendReady} {...space} />
      )}
    </View>
  );
}

type Space = { width: number; height: number };
const placingSize = ({ width, height }: Space) => Math.min(width, height - TITLE_H - HINT_H - BUTTONS_H);

function Title({ text, color = INK }: { text: string; color?: string }) {
  return (
    <Text style={[styles.title, { color }]} maxFontSizeMultiplier={1.3} numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

function Hint({ text, alarm = false }: { text: string; alarm?: boolean }) {
  return (
    <Text style={[styles.hint, alarm && styles.alarm]} maxFontSizeMultiplier={1.2} numberOfLines={3} adjustsFontSizeToFit accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

function PlacingShips({ friendReady, ...space }: Space & { friendReady: boolean }) {
  const s = useStrings();
  const { send } = useShell.getState();
  const [placing, setPlacing] = useState(newFleet);
  const onPress = useCallback((cell: number) => setPlacing((p) => tapFleet(p, cell)), [setPlacing]);
  const { fleet, picked } = placing;
  const bad = conflicts(fleet);
  const illegal = bad.includes(true);
  return (
    <>
      <Title text={s.sea.place} />
      <Hint text={illegal ? s.sea.tooClose : friendReady ? `${s.sea.friendReady}. ${s.sea.placeHint}` : s.sea.placeHint} alarm={illegal} />
      <SeaGrid
        size={placingSize(space)}
        marks={null}
        fleet={fleet}
        color={MINE}
        bad={bad}
        picked={picked}
        onPress={onPress}
        label={(cell) => {
          const i = shipAt(fleet, cell);
          return `${squareName(cell)}, ${i < 0 ? s.sea.nothing : s.sea.ship(SHIPS[i]!)}`;
        }}
      />
      <View style={styles.buttons}>
        <View style={[styles.button, styles.wide]}>
          <Action label={s.sea.random} look="soft" color={MINE} onPress={() => setPlacing(newFleet())} />
        </View>
        <View style={styles.button}>
          <Action label={s.sea.ready} look="solid" color={MINE} disabled={illegal} onPress={() => send({ type: 'commit', secret: fleet })} />
        </View>
      </View>
    </>
  );
}

function Waiting({ fleet, ...space }: Space & { fleet: Fleet | null }) {
  const s = useStrings();
  return (
    <>
      <Title text={s.waitingForFriend} color={THEIRS} />
      <Hint text="" />
      <SeaGrid size={placingSize(space)} marks={null} fleet={fleet} color={MINE} label={s.sea.yourShips} />
      <View style={styles.buttons} />
    </>
  );
}

function Shooting({ view, secret, width, height }: Space & { view: SeaView | null; secret: Secret }) {
  const s = useStrings();
  const result = useShell((x) => x.result);
  const { send } = useShell.getState();
  // Whether it counts, the rules decide when it gets there: a quick shot often
  // begins just before the friend's miss is on screen.
  const shoot = useCallback((cell: number) => send({ type: 'move', intent: { cell } }), [send]);
  const size = Math.min(width, height - TITLE_H - STRIP_H);
  const mine = view?.isMyTurn === true;
  const last = view?.last ?? null;
  // What a cheat reveals may be anything.
  const theirs = result !== null && result.kind !== 'cheated' ? ((secret?.theirs ?? null) as Fleet | null) : null;
  const title = result !== null || view === null ? '' : secret?.stage === 'reveal' ? s.sea.checking : mine ? s.yourTurn : s.friendsTurn;
  const small = Math.min(height - TITLE_H - size - LABEL_H - 8, 170);
  return (
    <>
      <Title text={title} color={secret?.stage === 'reveal' ? INK : mine ? MINE : THEIRS} />
      <SeaGrid
        size={size}
        marks={view?.target ?? null}
        fleet={theirs}
        color={THEIRS}
        around={view !== null && view.open >= 0 ? view.open : last?.mine ? last.cell : -1}
        dim={result === null && !mine}
        onPress={shoot}
        label={(cell) => `${squareName(cell)}, ${s.sea.marks[view?.target[cell] ?? '']}`}
      />
      <View style={styles.strip}>
        <View>
          <Text style={styles.label} maxFontSizeMultiplier={1}>
            {s.sea.yourShips}
          </Text>
          <SeaGrid
            size={small}
            marks={view?.own ?? null}
            fleet={view?.fleet ?? null}
            color={MINE}
            around={last !== null && !last.mine ? last.cell : -1}
            label={ownSpoken(view, s.sea)}
          />
        </View>
        <View style={styles.afloat} accessible accessibilityLabel={`${s.sea.afloat}: ${(view?.afloat ?? SHIPS).map(s.sea.ship).join(', ')}`}>
          <Text style={styles.label} maxFontSizeMultiplier={1}>
            {s.sea.afloat}
          </Text>
          {(view?.afloat ?? SHIPS).map((length, i) => (
            <View key={i} style={styles.shape}>
              {Array.from({ length }, (_, n) => (
                <View key={n} style={styles.part} />
              ))}
            </View>
          ))}
        </View>
      </View>
    </>
  );
}

/** What the small grid shows: how it stands with each of the player's ships. */
function ownSpoken(view: SeaView | null, t: ReturnType<typeof useStrings>['sea']): string {
  const { fleet, own } = view ?? {};
  if (!fleet || !own) return t.yourShips;
  const ships = fleet.map((_, i) => {
    const marks = cellsOf(fleet, i).map((c) => own[c]!);
    const state = marks.includes('sunk') ? `, ${t.marks.sunk}` : marks.includes('hit') ? `, ${t.marks.hit}` : '';
    return `${t.ship(SHIPS[i]!)}${state}`;
  });
  return `${t.yourShips}: ${ships.join('; ')}`;
}

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center' },
  title: { height: TITLE_H, fontSize: 28, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
  hint: { height: HINT_H, fontSize: 15, color: MUTED, textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16, paddingBottom: 6 },
  alarm: { color: '#b91c1c', fontWeight: '700' },
  // Near the thumb, as on every page.
  buttons: { marginTop: 'auto', height: BUTTONS_H, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  button: { flex: 1 },
  /** Its text has to fit on one line, also on a phone 360 dp wide. */
  wide: { flex: 1.3 },
  strip: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'center', gap: 28, paddingTop: 6 },
  label: { height: LABEL_H, fontSize: 13, fontWeight: '700', color: MUTED },
  afloat: { gap: 5 },
  shape: { flexDirection: 'row', gap: 2 },
  part: { width: 13, height: 13, borderRadius: 4, backgroundColor: THEIRS },
});
