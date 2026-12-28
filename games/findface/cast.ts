import data from './cast.json';

/**
 * The characters of Find the Face and what can be asked about them. All of it is
 * in cast.json; this only says how to read it. What the data must fulfil is in
 * __tests__/cast.test.ts, and so is what to do after changing somebody's traits.
 */

export type Label = { readonly en: string; readonly tr: string };

export type TraitValue = {
  readonly id: string;
  readonly label: Label;
  /** For the placeholder, until there is a picture: a colour (#rrggbb), an emoji, or nothing. */
  readonly tag: string;
};

export type Attribute = {
  readonly id: string;
  readonly label: Label;
  /** Where the placeholder shows it. Colours belong at the top or the bottom, emoji in the middle. */
  readonly place: 'top' | 'middle' | 'bottom';
  /** With two of them, only the first is asked about: "no" to it means the other. */
  readonly values: readonly TraitValue[];
};

export type Character = {
  readonly name: string;
  /** A file in assets/characters. */
  readonly art: string;
  /** Attribute id to value id. */
  readonly traits: Readonly<Record<string, string>>;
};

export type Cast = { readonly attributes: readonly Attribute[]; readonly characters: readonly Character[] };

export const CAST = data as Cast;

/** Whether the character has this value. Both are positions in the lists of cast.json. */
export type Question = { readonly attribute: number; readonly value: number };

/** Everything one can ask. The position in this list is what goes over the wire. */
export const QUESTIONS: readonly Question[] = CAST.attributes.flatMap(({ values }, attribute) =>
  (values.length === 2 ? values.slice(0, 1) : values).map((_, value) => ({ attribute, value }))
);

/** An attribute that a character has or has not, like a hat. Its question needs no value: "Hat?" */
export function isYesNo({ values }: Attribute): boolean {
  return values.length === 2 && values[0]!.id === 'yes' && values[1]!.id === 'no';
}

/** The true answer. Both must be positions that exist. */
export function traitAnswer(character: number, question: number): boolean {
  const { attribute, value } = QUESTIONS[question]!;
  const { id, values } = CAST.attributes[attribute]!;
  return CAST.characters[character]!.traits[id] === values[value]!.id;
}

export type Asked = { readonly question: number; readonly yes: boolean };

/** Whom all these answers fit, in the order of the cast. Nobody, if they cannot all be true. */
export function candidates(asked: readonly Asked[]): readonly number[] {
  return CAST.characters.flatMap((_, c) => (asked.every((a) => traitAnswer(c, a.question) === a.yes) ? [c] : []));
}
