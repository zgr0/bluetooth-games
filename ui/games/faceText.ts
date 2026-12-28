import { CAST, isYesNo, QUESTIONS } from '../../games/findface/cast';
import type { Lang } from '../i18n/strings';

/** "Hat?" or "Hair: red?" */
export function questionText(question: number, lang: Lang): string {
  const { attribute, value } = QUESTIONS[question]!;
  const a = CAST.attributes[attribute]!;
  return isYesNo(a) ? `${a.label[lang]}?` : `${a.label[lang]}: ${a.values[value]!.label[lang]}?`;
}

/** All that can be asked about somebody, one line each: "Hair: red", "Hat: no". */
export function traitLines(character: number, lang: Lang): readonly string[] {
  const { traits } = CAST.characters[character]!;
  return CAST.attributes.map((a) => `${a.label[lang]}: ${a.values.find((v) => v.id === traits[a.id])!.label[lang]}`);
}

/** The placeholder for a picture: what each trait looks like, by its place. */
export function tagsOf(character: number, place: 'top' | 'middle' | 'bottom'): readonly string[] {
  const { traits } = CAST.characters[character]!;
  return CAST.attributes.flatMap((a) => {
    const tag = a.place === place ? a.values.find((v) => v.id === traits[a.id])!.tag : '';
    return tag === '' ? [] : [tag];
  });
}
