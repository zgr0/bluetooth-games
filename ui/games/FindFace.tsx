import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import { randomFace } from '../../games/findface/bot';
import { CAST, isYesNo, QUESTIONS, type Asked } from '../../games/findface/cast';
import type { FaceView } from '../../games/findface/findface';
import { Action, Chip, INK, LINE, MINE, MUTED, THEIRS } from '../controls';
import { useLang, useStrings } from '../i18n/useStrings';
import type { ShellView } from '../shell/shellTypes';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { FaceGrid } from './FaceGrid';
import { questionText, traitLines } from './faceText';
import { flip, isDown, NO_FLIPS, undo } from './flips';

type Secret = NonNullable<ShellView['game']>['secret'];

const TITLE_H = 44;
const HINT_H = 44;
const BUTTONS_H = 84;
const YOU_H = 26;

const nameOf = (character: number) => CAST.characters[character]?.name ?? '';

/** Find the Face, from picking a character to the friend's at the end. */
export function FindFace({ view, secret }: { view: FaceView | null; secret: Secret }) {
  const [height, setHeight] = useState(0);
  const { width } = useWindowDimensions();
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  /** Whose traits are on screen, or -1. */
  const [held, setHeld] = useState(-1);
  const grid = { width: width - 12, height: height - TITLE_H - HINT_H - YOU_H - BUTTONS_H, onHold: setHeld };
  return (
    <View style={styles.page} onLayout={onLayout}>
      {/* Not before onLayout has told how large it can be. */}
      {height === 0 ? null : secret?.stage !== 'commit' ? (
        // Mounted anew for every round, and so with everybody standing again.
        <Playing view={view} secret={secret} grid={grid} />
      ) : (
        <Picking own={secret.ready ? (view?.own ?? -1) : -1} ready={secret.ready} friendReady={secret.friendReady} grid={grid} />
      )}
      {held >= 0 ? <Details character={held} onClose={() => setHeld(-1)} /> : null}
    </View>
  );
}

type Grid = { readonly width: number; readonly height: number; readonly onHold: (character: number) => void };

function Title({ text, color = INK }: { text: string; color?: string }) {
  return (
    <Text style={[styles.title, { color }]} maxFontSizeMultiplier={1.3} numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

function Hint({ text }: { text: string }) {
  return (
    <Text style={styles.hint} maxFontSizeMultiplier={1.2} numberOfLines={2} adjustsFontSizeToFit>
      {text}
    </Text>
  );
}

function You({ character }: { character: number }) {
  const s = useStrings();
  return (
    <Text style={styles.you} maxFontSizeMultiplier={1.2} numberOfLines={1}>
      {character < 0 ? '' : s.face.you(nameOf(character))}
    </Text>
  );
}

/** Before the round, and the wait for the friend after it. */
function Picking({ own, ready, friendReady, grid }: { own: number; ready: boolean; friendReady: boolean; grid: Grid }) {
  const s = useStrings();
  const { send } = useShell.getState();
  const [picked, setPicked] = useState(-1);
  const shown = ready ? own : picked;
  return (
    <>
      <Title text={ready ? s.waitingForFriend : s.face.pick} color={ready ? THEIRS : INK} />
      <Hint text={ready ? '' : `${friendReady ? `${s.face.friendReady}.` : s.face.pickHint} ${s.face.holdHint}`} />
      <View pointerEvents={ready ? 'none' : 'auto'}>
        <FaceGrid {...grid} marked={shown} color={MINE} onPress={setPicked} />
      </View>
      <You character={shown} />
      {ready ? null : (
        <View style={styles.buttons}>
          <View style={[styles.button, styles.wide]}>
            {/* No simulation: any seed will do, and the friend never gets to know it. */}
            <Action label={s.face.random} look="soft" color={MINE} onPress={() => setPicked(randomFace(Math.floor(Math.random() * 0x100000000)))} />
          </View>
          <View style={styles.button}>
            <Action label={s.face.ready} look="solid" color={MINE} disabled={picked < 0} onPress={() => send({ type: 'commit', secret: picked })} />
          </View>
        </View>
      )}
    </>
  );
}

function Playing({ view, secret, grid }: { view: FaceView | null; secret: Secret; grid: Grid }) {
  const s = useStrings();
  const result = useShell((x) => x.result);
  const { send } = useShell.getState();
  const [flips, setFlips] = useState(NO_FLIPS);
  const [mode, setMode] = useState<'board' | 'ask' | 'guess'>('board');
  /** The question or the character that is chosen but not sent yet, or -1. */
  const [chosen, setChosen] = useState(-1);
  const onFlip = useCallback((c: number) => setFlips((f) => flip(f, c)), []);

  const mine = view?.isMyTurn === true;
  const canPlay = result === null && secret?.stage === 'play' && mine && !view.open;
  // What was open when the round ended has nothing to say any more.
  const now = canPlay ? mode : 'board';
  const open = (m: typeof mode) => {
    setMode(m);
    setChosen(-1);
  };
  const play = (intent: object) => {
    send({ type: 'move', intent });
    open('board');
  };

  // What a cheat reveals may be anything.
  const theirs = result !== null && result.kind !== 'cheated' && typeof secret?.theirs === 'number' ? secret.theirs : -1;
  const over = result !== null || view === null;
  const title =
    theirs >= 0 ? s.face.friendWas(nameOf(theirs)) : over ? '' : secret?.stage === 'reveal' ? s.face.checking : mine ? s.yourTurn : s.friendsTurn;
  const color = theirs >= 0 ? THEIRS : secret?.stage === 'reveal' ? INK : mine ? MINE : THEIRS;
  const down = useCallback((c: number) => isDown(flips, c), [flips]);

  if (now === 'ask') {
    return (
      <>
        <Title text={s.face.askWhat} color={MINE} />
        <Questions asked={view!.asked} chosen={chosen} onChoose={setChosen} />
        <View style={styles.buttons}>
          <View style={styles.button}>
            <Action label={s.cancel} look="soft" color={MUTED} onPress={() => open('board')} />
          </View>
          <View style={[styles.button, styles.wide]}>
            <Action label={s.face.ask} look="solid" color={MINE} disabled={chosen < 0} onPress={() => play({ kind: 'ask', question: chosen })} />
          </View>
        </View>
      </>
    );
  }
  const guessing = now === 'guess';
  return (
    <>
      <Title text={guessing ? s.face.guessWho : title} color={guessing ? MINE : color} />
      {guessing ? <Hint text={s.face.guessHint} /> : <LastAnswers view={view} />}
      <FaceGrid
        {...grid}
        down={down}
        marked={guessing ? chosen : theirs}
        color={guessing ? MINE : THEIRS}
        onPress={guessing ? setChosen : onFlip}
      />
      <You character={view?.own ?? -1} />
      {guessing ? (
        <View style={styles.buttons}>
          <View style={styles.button}>
            <Action label={s.cancel} look="soft" color={MUTED} onPress={() => open('board')} />
          </View>
          <View style={[styles.button, styles.wide]}>
            <Action
              tight
              label={chosen < 0 ? s.face.guess : s.face.guessName(nameOf(chosen))}
              look="solid"
              color={MINE}
              disabled={chosen < 0}
              onPress={() => play({ kind: 'guess', character: chosen })}
            />
          </View>
        </View>
      ) : (
        // Undo is in the middle: the second tap of a double tap on Cancel must not take a flip back.
        <View style={styles.buttons}>
          <View style={styles.button}>
            <Action tight label={s.face.guess} look="soft" color={MINE} disabled={!canPlay} onPress={() => open('guess')} />
          </View>
          <View style={styles.button}>
            <Action tight label={s.face.undo} look="soft" color={INK} disabled={flips.length === 0} onPress={() => setFlips(undo)} />
          </View>
          <View style={styles.button}>
            <Action tight label={s.face.ask} look="solid" color={MINE} disabled={!canPlay} onPress={() => open('ask')} />
          </View>
        </View>
      )}
    </>
  );
}

/** The last question of each player, with its answer. */
function LastAnswers({ view }: { view: FaceView | null }) {
  const s = useStrings();
  const lang = useLang();
  const line = (who: string, a: Asked | undefined, color: string) =>
    a === undefined ? null : (
      <Text style={styles.answer} maxFontSizeMultiplier={1.2} numberOfLines={1} adjustsFontSizeToFit>
        <Text style={{ color, fontWeight: '800' }}>{who}: </Text>
        {questionText(a.question, lang)} <Text style={styles.strong}>{a.yes ? s.face.yes : s.face.no}</Text>
      </Text>
    );
  const [mine, theirs] = [view?.asked.at(-1), view?.friendAsked.at(-1)];
  if (mine === undefined && theirs === undefined) return <Hint text={s.face.howTo} />;
  return (
    <View style={styles.answers} accessible accessibilityLiveRegion="polite">
      {line(s.face.youAsked, mine, MINE)}
      {line(s.face.friendAsked, theirs, THEIRS)}
    </View>
  );
}

/** Everything one can ask, by attribute. What has been asked shows its answer instead. */
function Questions({ asked, chosen, onChoose }: { asked: readonly Asked[]; chosen: number; onChoose: (question: number) => void }) {
  const s = useStrings();
  const lang = useLang();
  const chip = (question: number, label: string) => {
    const before = asked.find((a) => a.question === question);
    if (before !== undefined) {
      return (
        <Text key={question} style={styles.asked} maxFontSizeMultiplier={1.2}>
          {label} {before.yes ? s.face.yes : s.face.no}
        </Text>
      );
    }
    return <Chip key={question} big label={label} selected={question === chosen} onPress={() => onChoose(question)} />;
  };
  const of = (attribute: number) => QUESTIONS.flatMap((q, i) => (q.attribute === attribute ? [{ ...q, i }] : []));
  const all = CAST.attributes.map((a, i) => ({ ...a, i }));
  return (
    <ScrollView style={styles.questions} contentContainerStyle={styles.questionsIn}>
      {all
        .filter((a) => !isYesNo(a))
        .map((a) => (
          <View key={a.id}>
            <Text style={styles.attribute} maxFontSizeMultiplier={1.3}>
              {a.label[lang]}
            </Text>
            <View style={styles.chips}>{of(a.i).map((q) => chip(q.i, `${a.values[q.value]!.label[lang]}?`))}</View>
          </View>
        ))}
      <View style={styles.chips}>{all.filter(isYesNo).flatMap((a) => of(a.i).map((q) => chip(q.i, questionText(q.i, lang))))}</View>
    </ScrollView>
  );
}

/** Somebody's traits in words, over the board. Any tap closes it. */
function Details({ character, onClose }: { character: number; onClose: () => void }) {
  const lang = useLang();
  return (
    <Tap onPress={onClose} style={styles.cover} accessibilityRole="button">
      <View style={styles.card}>
        <Text style={styles.cardName}>{nameOf(character)}</Text>
        {traitLines(character, lang).map((t) => (
          <Text key={t} style={styles.trait}>
            {t}
          </Text>
        ))}
      </View>
    </Tap>
  );
}

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center' },
  title: { height: TITLE_H, fontSize: 26, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
  hint: { height: HINT_H, fontSize: 15, color: MUTED, textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16, paddingBottom: 4 },
  you: { height: YOU_H, fontSize: 15, fontWeight: '800', color: MINE, textAlign: 'center', textAlignVertical: 'center' },
  answers: { height: HINT_H, justifyContent: 'center', paddingHorizontal: 16 },
  answer: { fontSize: 15, color: INK, textAlign: 'center' },
  strong: { fontWeight: '900' },
  // Near the thumb, as on every page.
  buttons: { marginTop: 'auto', height: BUTTONS_H, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  button: { flex: 1 },
  wide: { flex: 1.5 },
  questions: { flex: 1, alignSelf: 'stretch' },
  questionsIn: { paddingHorizontal: 16, paddingBottom: 12, gap: 14 },
  attribute: { fontSize: 15, fontWeight: '800', color: MUTED, marginBottom: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  asked: { minHeight: 48, paddingHorizontal: 12, fontSize: 16, color: MUTED, textAlignVertical: 'center', borderRadius: 24, borderWidth: 1, borderColor: LINE, borderStyle: 'dashed' },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: '#0006', alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: '#fff', borderRadius: 22, paddingHorizontal: 28, paddingVertical: 18, gap: 4 },
  cardName: { fontSize: 24, fontWeight: '900', color: INK, marginBottom: 6 },
  trait: { fontSize: 17, color: INK },
});
