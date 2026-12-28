import { Canvas, Circle, Group, Line, Path } from '@shopify/react-native-skia';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { FIXED_ONE } from '../../framework/fixed';
import { landingPoint, SECTORS } from '../../games/darts/board';
import type { DartsView } from '../../games/darts/darts';
import type { DartInFlight } from '../../games/darts/flight';
import { INK, LINE, MINE, MUTED, THEIRS } from '../controls';
import type { Strings } from '../i18n/strings';
import { useStrings } from '../i18n/useStrings';
import { useShell } from '../shell/store';
import { BOARD_MM, BULL_MM, NUMBERS_MM, onBoard, OUTER_BULL_MM, pathOf, PICTURE_MM, wedges } from './dartsPicture';
import { DartsTouch } from './dartsTouch';

const TITLE_H = 44;
const SCORES_H = 74;
const HIT_H = 34;
/** About the height of SeriesPanel. The board stays above it where the screen is tall enough. */
const PANEL_H = 270;

/** For events and frames, never while rendering. */
const clock = () => performance.now();

/** Out of sight. */
const AWAY = -10_000;

const DARK = '#1f2328';
const LIGHT = '#f3e3c3';
const RED = '#d63a2f';
const GREEN = '#1f9254';

/** Darts. Touch anywhere: once to stop the crosshair sideways, once more to throw. */
export function DartBoard({ view, active }: { view: DartsView | null; active: boolean }) {
  const s = useStrings();
  const over = useShell((x) => x.result !== null);
  const { send } = useShell.getState();
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  const [touch] = useState(() => new DartsTouch());

  const texts = TITLE_H + SCORES_H + HIT_H;
  const size = Math.max(0, Math.floor(Math.min(width - 8, height - texts)));
  const below = Math.max(0, Math.min(PANEL_H, height - texts - size));

  const crossX = useSharedValue(0);
  const crossY = useSharedValue(0);
  const mine = useDartValues();
  const theirs = useDartValues();

  useEffect(() => {
    if (view !== null) touch.see(view, active, clock());
  }, [touch, view, active]);

  // On this thread and not on the UI's: worklets cannot reach the game's own
  // functions (babel.config.js), and the matches run on a thread of their own.
  useEffect(() => {
    let id = 0;
    const draw = () => {
      const f = touch.frame(clock());
      crossX.set(f.cross.x / FIXED_ONE);
      crossY.set(f.cross.y / FIXED_ONE);
      mine.show(f.mine);
      theirs.show(f.theirs);
      id = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [touch, crossX, crossY, mine, theirs]);

  // When the finger comes down, not when it lifts: that is the moment the player means.
  const down = () => {
    const landing = touch.touch(clock());
    if (landing !== 0) send({ type: 'move', intent: landingPoint(landing) });
  };

  const isMyTurn = view?.isMyTurn === true;
  // Who throws second needs the hint too, so it goes before the friend's first dart.
  const hint = view !== null && (view.last === '' || (isMyTurn && view.mine === null));
  const latest = view === null || hint || view.last === '' ? null : view[view.last];
  return (
    <View
      style={[styles.page, { paddingBottom: below }]}
      onLayout={onLayout}
      onStartShouldSetResponder={() => true}
      onResponderStart={down}>
      <Text
        style={[styles.title, { color: isMyTurn ? MINE : THEIRS }]}
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
        adjustsFontSizeToFit
        accessibilityLiveRegion="polite">
        {view === null || over ? '' : isMyTurn ? s.yourTurn : s.friendsTurn}
      </Text>
      {view === null ? null : (
        <View style={styles.scores} accessible accessibilityLabel={`${s.darts.left}: ${s.scoreSpoken(view.remaining, view.friendRemaining)}`}>
          <Text style={[styles.score, { color: MINE }]} maxFontSizeMultiplier={1}>
            {view.remaining}
          </Text>
          <Text style={styles.left} maxFontSizeMultiplier={1.1} numberOfLines={1}>
            {s.darts.left}
          </Text>
          <Text style={[styles.score, { color: THEIRS }]} maxFontSizeMultiplier={1}>
            {view.friendRemaining}
          </Text>
        </View>
      )}
      <Text
        style={[styles.hit, hint && styles.hint, { color: latest === null ? MUTED : view!.last === 'mine' ? MINE : THEIRS }]}
        maxFontSizeMultiplier={1.2}
        numberOfLines={1}
        adjustsFontSizeToFit
        accessibilityLiveRegion="polite">
        {hint ? s.darts.howTo : latest === null ? '' : hitText(s, latest.hit, view!.bust)}
      </Text>
      {/* Not before onLayout has told how large it can be. */}
      {size > 0 && view !== null ? (
        <View style={{ width: size, height: size }} accessible accessibilityLabel={s.darts.board} pointerEvents="none">
          <Canvas style={StyleSheet.absoluteFill}>
            <Group transform={[{ scale: size / (2 * PICTURE_MM) }, { translateX: PICTURE_MM }, { translateY: PICTURE_MM }]}>
              <Board />
              <Dart at={theirs} color={THEIRS} />
              <Dart at={mine} color={MINE} />
              {active && !over ? <Crosshair x={crossX} y={crossY} strong={isMyTurn} /> : null}
            </Group>
          </Canvas>
          <Numbers size={size} />
        </View>
      ) : null}
    </View>
  );
}

function hitText(s: Strings, { bed, sector, points }: NonNullable<DartsView['mine']>['hit'], bust: boolean): string {
  const name = bed === 'single' || bed === 'double' || bed === 'treble' ? s.darts[bed](sector) : s.darts[bed];
  if (bust) return `${name}: ${s.darts.bust}`;
  return bed === 'miss' ? name : `${name} · ${points}`;
}

type DartValues = { readonly x: SharedValue<number>; readonly y: SharedValue<number>; readonly size: SharedValue<number>; show(d: DartInFlight | null): void };

/** Drawn from shared values, so a frame never re-renders React. */
function useDartValues(): DartValues {
  const x = useSharedValue(AWAY);
  const y = useSharedValue(AWAY);
  const size = useSharedValue(1);
  return useMemo(
    () => ({
      x,
      y,
      size,
      show: (d) => {
        x.set(d === null ? AWAY : d.x / FIXED_ONE);
        y.set(d === null ? AWAY : d.y / FIXED_ONE);
        size.set(d === null ? 1 : d.size / FIXED_ONE);
      },
    }),
    [x, y, size]
  );
}

const ALL = wedges();
const BEDS = [
  { path: pathOf(ALL.filter((w) => w.bed === 'single' && w.dark)), color: DARK },
  { path: pathOf(ALL.filter((w) => w.bed === 'single' && !w.dark)), color: LIGHT },
  { path: pathOf(ALL.filter((w) => w.bed !== 'single' && w.dark)), color: RED },
  { path: pathOf(ALL.filter((w) => w.bed !== 'single' && !w.dark)), color: GREEN },
];
const WIRES = pathOf(ALL);

const Board = memo(function Board() {
  return (
    <>
      <Circle cx={0} cy={0} r={PICTURE_MM} color="#0d0f12" />
      {BEDS.map(({ path, color }) => (
        <Path key={color} path={path} color={color} />
      ))}
      <Circle cx={0} cy={0} r={OUTER_BULL_MM} color={GREEN} />
      <Circle cx={0} cy={0} r={BULL_MM} color={RED} />
      <Path path={WIRES} style="stroke" strokeWidth={0.8} color="#b9c0c8" />
      <Circle cx={0} cy={0} r={BULL_MM} style="stroke" strokeWidth={0.8} color="#b9c0c8" />
      <Circle cx={0} cy={0} r={BOARD_MM} style="stroke" strokeWidth={0.8} color="#b9c0c8" />
    </>
  );
});

/** As seen from behind: the point is in the middle, under the flights. */
function Dart({ at: { x, y, size }, color }: { at: DartValues; color: string }) {
  const transform = useDerivedValue(() => [{ translateX: x.value }, { translateY: y.value }, { scale: size.value }]);
  return (
    <Group transform={transform}>
      <Circle cx={0} cy={0} r={6.5} color="#ffffff" />
      <Circle cx={0} cy={0} r={5.2} color={color} />
      <Line p1={{ x: -5.2, y: 0 }} p2={{ x: 5.2, y: 0 }} color="#ffffff" strokeWidth={1} />
      <Line p1={{ x: 0, y: -5.2 }} p2={{ x: 0, y: 5.2 }} color="#ffffff" strokeWidth={1} />
      <Circle cx={0} cy={0} r={1.4} color="#ffffff" />
    </Group>
  );
}

/** Dark and light, or it would vanish on half of the beds. */
function Crosshair({ x, y, strong }: { x: SharedValue<number>; y: SharedValue<number>; strong: boolean }) {
  const transform = useDerivedValue(() => [{ translateX: x.value }, { translateY: y.value }]);
  const arms = 'M-22 0H-5M5 0H22M0 -22V-5M0 5V22';
  return (
    <Group transform={transform} opacity={strong ? 1 : 0.45}>
      {[
        { color: '#000000', width: 4.5 },
        { color: '#ffe14d', width: 2.2 },
      ].map(({ color, width }) => (
        <Group key={color} color={color} style="stroke" strokeWidth={width}>
          <Path path={arms} />
          <Circle cx={0} cy={0} r={13} />
        </Group>
      ))}
      <Circle cx={0} cy={0} r={1.6} color="#ffe14d" />
    </Group>
  );
}

const Numbers = memo(function Numbers({ size }: { size: number }) {
  const scale = size / (2 * PICTURE_MM);
  const box = 28 * scale;
  return SECTORS.map((n, i) => {
    const { x, y } = onBoard(NUMBERS_MM, 18 * i);
    return (
      <Text
        key={n}
        allowFontScaling={false}
        style={[styles.number, { width: box, left: (x + PICTURE_MM) * scale - box / 2, top: (y + PICTURE_MM) * scale - 10 * scale, height: 20 * scale, lineHeight: 20 * scale, fontSize: 16 * scale }]}>
        {n}
      </Text>
    );
  });
});

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { height: TITLE_H, fontSize: 28, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
  scores: { height: SCORES_H, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 16 },
  score: { width: 110, fontSize: 52, fontWeight: '900', textAlign: 'center', fontVariant: ['tabular-nums'], borderRadius: 16, borderWidth: 1, borderColor: LINE, backgroundColor: '#fff' },
  left: { flexShrink: 1, fontSize: 15, fontWeight: '700', color: MUTED, textAlign: 'center' },
  hit: { height: HIT_H, fontSize: 20, fontWeight: '800', color: INK, textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
  hint: { fontSize: 16 },
  number: { position: 'absolute', color: '#fff', fontWeight: '800', textAlign: 'center', textAlignVertical: 'center', includeFontPadding: false },
});
