/**
 * How a guest recognises the right host: a short join code plus a hash of the
 * host's Bluetooth name, carried in a BLE advert or a QR code. Format only, no
 * radio. Kotlin reads the same bytes (docs/wire-format.md).
 */

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32: no I, O, 0, 1
export const ADVERT_BYTES = 9;

const CODE_LENGTH = 4;
const ADVERT_VERSION = 1;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const QR_PATTERN = new RegExp(`^BTGAME1:([${CODE_ALPHABET}]{${CODE_LENGTH}}):([0-9a-f]{8})$`);

export type JoinTicket = { readonly code: string; readonly nameHash: number };

/** `entropy` returns a u32; each character takes 5 of its bits. */
export function newJoinCode(entropy: () => number): string {
  const bits = entropy();
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET.charAt((bits >>> (5 * i)) & 31);
  return code;
}

/** FNV-1a 32 over UTF-8. Its own copy: protocol/ cannot import framework/. */
export function hashName(name: string): number {
  let h = 0x811c9dc5;
  for (const byte of utf8Encode(name)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h;
}

/** [version][code: 4 ASCII][nameHash u32 BE] */
export function encodeAdvert(t: JoinTicket): Uint8Array {
  const b = new Uint8Array(ADVERT_BYTES);
  b[0] = ADVERT_VERSION;
  for (let i = 0; i < CODE_LENGTH; i++) b[1 + i] = t.code.charCodeAt(i);
  new DataView(b.buffer).setUint32(1 + CODE_LENGTH, t.nameHash);
  return b;
}

export function decodeAdvert(b: Uint8Array): JoinTicket | null {
  if (b.length !== ADVERT_BYTES || b[0] !== ADVERT_VERSION) return null;
  const code = String.fromCharCode(...b.subarray(1, 1 + CODE_LENGTH));
  if (!CODE_PATTERN.test(code)) return null;
  const nameHash = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(1 + CODE_LENGTH);
  return { code, nameHash };
}

export function formatQr(t: JoinTicket): string {
  return `BTGAME1:${t.code}:${t.nameHash.toString(16).padStart(8, '0')}`;
}

export function parseQr(s: string): JoinTicket | null {
  const m = QR_PATTERN.exec(s);
  return m ? { code: m[1]!, nameHash: parseInt(m[2]!, 16) } : null;
}

// TextEncoder/TextDecoder may be missing on the worker, hence by hand.

/** Lone surrogates become U+FFFD, as with TextEncoder. */
export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return Uint8Array.from(out);
}

/**
 * Never throws. Bad input becomes U+FFFD and a leading BOM is dropped, both
 * exactly as TextDecoder does by default (WHATWG UTF-8 decoder).
 */
export function utf8Decode(b: Uint8Array): string {
  let out = '';
  let code = 0;
  let needed = 0;
  // Allowed range of the next continuation byte. Narrower right after some lead
  // bytes, which is what rejects overlong forms, surrogates and > U+10FFFF.
  let lower = 0x80;
  let upper = 0xbf;
  const start = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
  for (let i = start; i < b.length; i++) {
    const byte = b[i]!;
    if (needed === 0) {
      if (byte < 0x80) out += String.fromCharCode(byte);
      else if (byte >= 0xc2 && byte <= 0xdf) {
        needed = 1;
        code = byte & 0x1f;
      } else if (byte >= 0xe0 && byte <= 0xef) {
        needed = 2;
        code = byte & 0x0f;
        if (byte === 0xe0) lower = 0xa0;
        if (byte === 0xed) upper = 0x9f;
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        needed = 3;
        code = byte & 0x07;
        if (byte === 0xf0) lower = 0x90;
        if (byte === 0xf4) upper = 0x8f;
      } else out += '\ufffd';
      continue;
    }
    if (byte < lower || byte > upper) {
      out += '\ufffd';
      needed = 0;
      i--; // the byte that broke the sequence may start the next one
    } else {
      code = (code << 6) | (byte & 0x3f);
      if (--needed === 0) out += String.fromCodePoint(code);
    }
    lower = 0x80;
    upper = 0xbf;
  }
  return needed === 0 ? out : out + '\ufffd';
}
