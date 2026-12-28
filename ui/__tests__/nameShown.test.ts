import { describe, expect, it } from 'vitest';

import { cutNickname, RoomCodec, RoomMsgType } from '../../framework/room/roomMessages';
import { nameShown } from '../nameShown';

const hex = (s: string) => Array.from(s, (c) => c.codePointAt(0)!.toString(16)).join(' ');

describe('a name as the player sees it', () => {
  it.each([
    'Işıl', 'Ayşe Nur', 'Zoë', 'O’Brien', 'X Æ A-12', '李小龍', 'さくら', '김민준', 'สมชาย', 'Ngọc Ánh',
    'שָׁלוֹם', 'محمد', 'דנה 7',
    'علی\u200cرضا', // Persian writes some names with a zero-width non-joiner
    'श्री', 'क्\u200dष', // and some scripts of India with a joiner
    '葛\u{e0100}城', // one of two ways to write the same sign
    '🎮', '👩\u200d💻', '👨\u200d👩\u200d👧', '❤\ufe0f\u200d🔥', '🏳\ufe0f\u200d🌈', '🧔🏽\u200d♂\ufe0f', '👍🏽', '🇹🇷', '1\ufe0f\u20e3', '☎\ufe0e', 'Ece 👩\u200d🚀!',
  ])('%s stays as it is', (name) => {
    expect(hex(nameShown(name))).toBe(hex(name));
  });

  it.each<[string, string, string]>([
    ['zero-width space', 'E\u200bce', 'Ece'],
    ['override', '\u202eecE\u202c', 'ecE'],
    ['embedding', '\u202aEce\u202b', 'Ece'],
    ['isolates', '\u2066Ece\u2069\u2067\u2068', 'Ece'],
    ['direction marks', '\u200eE\u200fc\u061ce', 'Ece'],
    ['line and paragraph separator', 'Ece\u2028Nur\u2029Su', 'Ece Nur Su'],
    ['next line', 'Ece\u0085Nur', 'Ece Nur'],
    ['line breaks and tabs', 'Ece\r\nNur\tSu', 'Ece Nur Su'],
    ['other controls', 'E\u0007c\u0099e', 'Ece'],
    ['word joiner, byte order mark, soft hyphen', 'E\u2060c\ufeffe\u00ad', 'Ece'],
    ['fillers', '\u3164Ece\uffa0\u115f', 'Ece'],
    ['tags', 'Ece\u{e0041}\u{e0042}\u{e007f}', 'Ece'],
    ['joiners that join nothing', '\u200dE\u200dc\u200ce\u200d', 'Ece'],
    ['a joiner before a space, and two in a row', '👩\u200d 💻 👩\u200d\u200d💻', '👩 💻 👩\u200d💻'],
    ['selectors that select nothing', '\ufe0fEce \ufe0f👍\ufe0f\ufe0f', 'Ece 👍\ufe0f'],
    ['spaces at the ends and in a row', ' \u00a0Ece \u3000 \u2800Nur\u2003', 'Ece Nur'],
  ])('%s', (_, name, shown) => {
    expect(hex(nameShown(name))).toBe(hex(shown));
  });

  it.each(['', ' ', '\u200b', '\u202e\u202c', '\u2066\u2069', '\u2028', '\u0085', '\u200d', '\u200c\u200d', '\ufe0f', '\u{e0100}', '\u2800\u3164', '\u{e0041}'])(
    'nothing to see in %j is no name',
    (name) => {
      expect(nameShown(name)).toBe('');
    }
  );

  it('cleaning twice changes nothing more', () => {
    const parts = ['a', ' ', '\u200b', '\u200c', '\u200d', '\ufe0f', '👩', '❤', 'ع', '\u202e', '\u2028', '\u{e0100}', '\u2800'];
    for (let i = 0; i < parts.length ** 4; i++) {
      const name = [0, 1, 2, 3].map((k) => parts[Math.floor(i / parts.length ** k) % parts.length]).join('');
      const once = nameShown(name);
      expect(hex(nameShown(once)), hex(name)).toBe(hex(once));
      // Whatever is left has something to see in it.
      expect(once === '' || /[a👩❤ع]/u.test(once), hex(name)).toBe(true);
    }
  });

  it('is needed: these names arrive as they were sent', () => {
    for (const name of ['E\u200bce', '\u202eecE', '\u2066Ece', 'Ece\u2028Nur', 'Ece\u0085Nur']) {
      const bytes = new RoomCodec().hello('K7QM', 1, false, name);
      expect(new RoomCodec().decode(bytes, 0, bytes.length)).toMatchObject({ type: RoomMsgType.ROOM_HELLO, nickname: name });
      expect(cutNickname(name)).toBe(name);
      expect(nameShown(name)).not.toBe(name);
    }
  });
});
