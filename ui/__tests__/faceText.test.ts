import { expect, it } from 'vitest';

import { CAST, QUESTIONS } from '../../games/findface/cast';
import { questionText, tagsOf, traitLines } from '../games/faceText';

it('every question reads differently, in both languages', () => {
  for (const lang of ['en', 'tr'] as const) {
    const texts = QUESTIONS.map((_, q) => questionText(q, lang));
    expect(new Set(texts).size).toBe(QUESTIONS.length);
  }
  expect(QUESTIONS.map((_, q) => questionText(q, 'en'))).toEqual(expect.arrayContaining(['Hat?', 'Hair: red?']));
  expect(QUESTIONS.map((_, q) => questionText(q, 'tr'))).toEqual(expect.arrayContaining(['Şapka?', 'Saç: kızıl?']));
});

it('says every trait of a character', () => {
  const ada = CAST.characters.findIndex((c) => c.name === 'Ada');
  expect(traitLines(ada, 'en')).toEqual([
    'Hair: grey', 'Hairstyle: curly', 'Clothes: pink', 'Hat: yes', 'Glasses: no', 'Beard: no', 'Earrings: yes', 'Scarf: yes',
  ]);
});

// Until the pictures are there, the players have nothing else to go by.
it('no two placeholders look the same, and each has its two colours', () => {
  const looks = CAST.characters.map((_, c) => {
    for (const place of ['top', 'bottom'] as const) {
      expect(tagsOf(c, place)).toHaveLength(1);
      expect(tagsOf(c, place)[0]).toMatch(/^#[0-9a-f]{6}$/);
    }
    return [tagsOf(c, 'top'), tagsOf(c, 'middle'), tagsOf(c, 'bottom')].join('|');
  });
  expect(new Set(looks).size).toBe(CAST.characters.length);
});
