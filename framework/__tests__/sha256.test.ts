import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { sha256 } from '../sha256';
import { xorshift32 } from '../sim/xorshift32';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const reference = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('sha256', () => {
  // FIPS 180-4 example vectors.
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ])('%j', (text, digest) => {
    expect(hex(sha256(ascii(text)))).toBe(digest);
  });

  it('agrees with node:crypto at every length around the padding boundaries', () => {
    let r = 1;
    for (let len = 0; len <= 200; len++) {
      const b = Uint8Array.from({ length: len }, () => (r = xorshift32(r)) & 0xff);
      expect(hex(sha256(b)), `length ${len}`).toBe(reference(b));
    }
  });

  it('leaves its input alone and returns a new array every time', () => {
    const b = ascii('abc');
    const one = sha256(b);
    const two = sha256(ascii('abd'));
    expect(Array.from(b)).toEqual([97, 98, 99]);
    expect(hex(one)).toBe(reference(b));
    expect(hex(two)).not.toBe(hex(one));
  });
});
