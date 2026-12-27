import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import {
  ADVERT_BYTES,
  CODE_ALPHABET,
  decodeAdvert,
  encodeAdvert,
  formatQr,
  hashName,
  newJoinCode,
  parseQr,
  utf8Decode,
  utf8Encode,
} from '../joinTicket';

const t = { code: 'K7QM', nameHash: 0x0a0b0c0d };

describe('join code', () => {
  it('has 32 unambiguous characters', () => {
    expect(CODE_ALPHABET).toHaveLength(32);
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    expect(CODE_ALPHABET).not.toMatch(/[IO01]/);
  });

  it('takes 5 bits per character from one entropy value', () => {
    expect(newJoinCode(() => 0)).toBe('AAAA');
    expect(newJoinCode(() => 0xffffffff)).toBe('9999');
    expect(newJoinCode(() => 1 | (2 << 5) | (3 << 10) | (4 << 15))).toBe('BCDE');
    let calls = 0;
    newJoinCode(() => calls++);
    expect(calls).toBe(1);
  });
});

describe('name hash', () => {
  // The Kotlin side must reproduce these; they are listed in docs/wire-format.md.
  it('is FNV-1a 32 over UTF-8', () => {
    expect(hashName('')).toBe(0x811c9dc5);
    expect(hashName('a')).toBe(0xe40c292c);
    expect(hashName('Işıl Ğ 🎮')).toBe(0xb02362c2);
  });
});

describe('advert', () => {
  it('is [version][code][hash, big-endian]', () => {
    expect([...encodeAdvert(t)]).toEqual([1, 0x4b, 0x37, 0x51, 0x4d, 0x0a, 0x0b, 0x0c, 0x0d]);
    expect(encodeAdvert(t)).toHaveLength(ADVERT_BYTES);
    expect(decodeAdvert(encodeAdvert(t))).toEqual(t);
  });

  it('keeps the hash unsigned and reads from a subarray', () => {
    const high = { code: 'AAAA', nameHash: 0xfffffffe };
    const padded = new Uint8Array(ADVERT_BYTES + 6);
    padded.set(encodeAdvert(high), 3);
    expect(decodeAdvert(padded.subarray(3, 3 + ADVERT_BYTES))).toEqual(high);
  });

  it('refuses anything else', () => {
    expect(decodeAdvert(Uint8Array.of(2, 0x4b, 0x37, 0x51, 0x4d, 0, 0, 0, 0))).toBeNull(); // unknown version
    expect(decodeAdvert(new Uint8Array(8))).toBeNull();
    expect(decodeAdvert(Uint8Array.of(...encodeAdvert(t), 0))).toBeNull();
    expect(decodeAdvert(Uint8Array.of(1, 0x4b, 0x30, 0x51, 0x4d, 0, 0, 0, 0))).toBeNull(); // '0' in code
  });
});

describe('QR text', () => {
  it('round-trips', () => {
    expect(formatQr(t)).toBe('BTGAME1:K7QM:0a0b0c0d');
    expect(parseQr(formatQr(t))).toEqual(t);
    const high = { code: '9999', nameHash: 0xffffffff };
    expect(parseQr(formatQr(high))).toEqual(high);
  });

  it('refuses foreign or malformed text', () => {
    for (const s of [
      '',
      'https://example.com',
      'BTGAME2:K7QM:0a0b0c0d',
      'BTGAME1:K7Q:0a0b0c0d',
      'BTGAME1:K0QM:0a0b0c0d',
      'BTGAME1:K7QM:xyz',
      'BTGAME1:K7QM:0A0B0C0D',
      'BTGAME1:K7QM:0a0b0c0d0',
      ' BTGAME1:K7QM:0a0b0c0d',
      'BTGAME1:K7QM:0a0b0c0d\n',
    ]) {
      expect(parseQr(s)).toBeNull();
    }
  });
});

describe('UTF-8', () => {
  const nodeEncode = (s: string) => [...new TextEncoder().encode(s)];
  const nodeDecode = (b: Uint8Array) => new TextDecoder().decode(b);

  it('agrees with TextEncoder and TextDecoder', () => {
    for (const s of ['', 'Işıl Ğ 🎮', '\u0000\u007f\u0080\u07ff\u0800\uffff\u{10000}\u{10ffff}', 'a\ud800b', '\udc00', '\ud83c']) {
      expect([...utf8Encode(s)]).toEqual(nodeEncode(s));
      expect(utf8Decode(utf8Encode(s))).toBe(nodeDecode(utf8Encode(s)));
    }
  });

  it('replaces invalid bytes the way TextDecoder does', () => {
    const cases = [
      [0x80], // stray continuation
      [0xc0, 0xaf], // overlong
      [0xe0, 0x80, 0x80], // overlong
      [0xed, 0xa0, 0x80], // surrogate
      [0xf0, 0x80, 0x80, 0x80], // overlong
      [0xf4, 0x90, 0x80, 0x80], // above U+10FFFF
      [0xf5, 0xff],
      [0xc4], // cut short at the end
      [0xf0, 0x9f, 0x8e],
      [0xe2, 0x41], // cut short by ASCII, which must survive
      [0xef, 0xbb, 0xbf, 0x41], // leading BOM is dropped
      [0x41, 0xef, 0xbb, 0xbf], // a later one is kept
    ];
    for (const c of cases) {
      const b = Uint8Array.from(c);
      expect(utf8Decode(b), c.join(' ')).toBe(nodeDecode(b));
    }
  });

  it('agrees on random bytes', () => {
    const r = new Xorshift32(7);
    // Weighted towards lead and continuation bytes so long sequences occur.
    const pool = [0x41, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbb, 0xbf, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5];
    for (let n = 0; n < 5000; n++) {
      const b = Uint8Array.from({ length: r.int(12) }, () => pool[r.int(pool.length)]!);
      expect(utf8Decode(b), b.join(' ')).toBe(nodeDecode(b));
    }
  });
});
