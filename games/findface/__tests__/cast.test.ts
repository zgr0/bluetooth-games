import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fnv1a32 } from '../../../framework/sim/hash';
import { candidates, CAST, isYesNo, QUESTIONS, traitAnswer } from '../cast';
import { findface } from '../findface';

// These check the data, so that somebody who edits only cast.json hears about it here.

const { attributes, characters } = CAST;
const ART = resolve(import.meta.dirname, '../../../assets/characters');

const duplicates = (list: readonly string[]) => list.filter((x, i) => list.indexOf(x) !== i);

describe('the cast', () => {
  it('has 24 characters with 8 attributes each', () => {
    expect(characters).toHaveLength(24);
    expect(attributes).toHaveLength(8);
    const ids = attributes.map((a) => a.id).sort();
    for (const c of characters) expect(Object.keys(c.traits).sort(), c.name).toEqual(ids);
  });

  it('uses only values that the schema has', () => {
    for (const c of characters) {
      for (const a of attributes) expect(a.values.map((v) => v.id), `${c.name}: ${a.id}`).toContain(c.traits[a.id]);
    }
  });

  it('has no two characters that all questions together cannot tell apart', () => {
    const answers = characters.map((_, i) => QUESTIONS.map((_q, q) => (traitAnswer(i, q) ? 1 : 0)).join(''));
    characters.forEach((c, i) => expect(characters[answers.indexOf(answers[i]!)]!.name, `the same as ${c.name}`).toBe(c.name));
  });

  it('has no question that leaves a single character, or none, on one side', () => {
    QUESTIONS.forEach(({ attribute, value }, q) => {
      const yes = characters.filter((_, i) => traitAnswer(i, q)).length;
      const name = `${attributes[attribute]!.id}: ${attributes[attribute]!.values[value]!.id}`;
      expect(yes, name).toBeGreaterThanOrEqual(2);
      expect(characters.length - yes, name).toBeGreaterThanOrEqual(2);
    });
  });

  it('asks about every value once, and about yes or no only once', () => {
    attributes.forEach((a, i) => {
      const asked = QUESTIONS.filter((q) => q.attribute === i).map((q) => q.value);
      expect(asked, a.id).toEqual(isYesNo(a) ? [0] : a.values.map((_, v) => v));
      expect(a.values.length, a.id).toBeGreaterThanOrEqual(2);
      expect(duplicates(a.values.map((v) => v.id)), a.id).toEqual([]);
    });
    expect(duplicates(attributes.map((a) => a.id))).toEqual([]);
  });

  it('has a text in both languages for everything a player reads', () => {
    for (const { label } of attributes.flatMap((a) => [a, ...a.values])) {
      expect(label.en.trim()).not.toBe('');
      expect(label.tr.trim()).not.toBe('');
    }
    for (const c of characters) expect(c.name.trim()).not.toBe('');
  });

  it('gives every character a name and a picture of its own', () => {
    expect(duplicates(characters.map((c) => c.name))).toEqual([]);
    expect(duplicates(characters.map((c) => c.art))).toEqual([]);
    for (const c of characters) expect(c.art, c.name).toMatch(/^[a-z0-9_]+\.(png|webp|jpg)$/);
  });

  // A missing picture is fine, the placeholder stands in. One that nobody asks for is a typo.
  it('refers to every picture there is', () => {
    expect(existsSync(ART)).toBe(true);
    const pictures = readdirSync(ART).filter((f) => f !== 'README.md');
    for (const f of pictures) expect(characters.map((c) => c.art), f).toContain(f);
  });

  /**
   * Phones with different traits would take each other's honest answers for lies.
   * They refuse to play only if their versions differ. So when this fails because
   * the cast was changed on purpose: bump `version` in findface.ts, then pin the
   * new hash here. Names, labels, tags and pictures are not in it.
   */
  it('has not changed for the rules without a new version of the game', () => {
    const schema = attributes.map((a) => [a.id, a.values.map((v) => v.id)]);
    const traits = characters.map((c) => attributes.map((a) => c.traits[a.id]));
    const bytes = new TextEncoder().encode(JSON.stringify([schema, traits]));
    expect({ version: findface.version, hash: fnv1a32(bytes, bytes.length) }).toEqual({ version: 1, hash: 3013278871 });
  });
});

describe('candidates', () => {
  it('are those whom every answer fits', () => {
    expect(candidates([])).toHaveLength(24);
    QUESTIONS.forEach((_, question) => {
      const [yes, no] = [true, false].map((y) => candidates([{ question, yes: y }]));
      expect(yes!.length + no!.length).toBe(24);
      for (const c of yes!) expect(traitAnswer(c, question)).toBe(true);
    });
    characters.forEach((_, c) => {
      expect(candidates(QUESTIONS.map((_q, question) => ({ question, yes: traitAnswer(c, question) })))).toEqual([c]);
    });
  });
});
