/*
 * A name comes from another phone, and anyone in range can send one. cutNickname()
 * keeps it short. This makes it safe to look at.
 */

/**
 * Not to be seen themselves, but they turn the text around them or make two names
 * look the same: controls, direction marks, zero-width characters, fillers and tags.
 */
const HIDDEN =
  /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e00ff}\u{e01f0}-\u{e0fff}]/u;
/** Line breaks too: a name has one line. U+2800 is an empty braille sign. */
const SPACE = /[\s\u0085\u2800]/u;
/** Zero-width joiner and non-joiner. */
const JOINER = /[\u200c\u200d]/u;
/** Picks one of several forms of the sign before it, for example the coloured one. */
const SELECTOR = /[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
/**
 * What a joiner has a use between: the letters of Arabic, Persian and the scripts of
 * India and South-East Asia, and emoji. By range, not by `\p{...}`: these need no
 * support from the engine.
 */
const JOINS = /[\u0600-\u109f\u1780-\u18af\u2190-\u2bff\u3030\u303d\u3297\u3299\ufb50-\ufdff\ufe0f\ufe70-\ufefc\u{1f000}-\u{1faff}]/u;

/** A name fit to be shown, or '' if there is nothing to see in it. For every name on the screen. */
export function nameShown(name: string): string {
  let out = '';
  let last = '';
  let joiner = '';
  for (const ch of name) {
    if (HIDDEN.test(ch)) continue;
    if (JOINER.test(ch)) {
      joiner ||= ch;
      continue;
    }
    // Neither has a use at the start, after a space, or twice.
    if (SPACE.test(ch) || SELECTOR.test(ch)) {
      const space = SPACE.test(ch);
      if (space) joiner = '';
      if (last === '' || last === ' ' || (!space && (joiner !== '' || SELECTOR.test(last)))) continue;
      last = space ? ' ' : ch;
      out += last;
      continue;
    }
    if (joiner !== '' && JOINS.test(last) && JOINS.test(ch)) out += joiner;
    joiner = '';
    out += ch;
    last = ch;
  }
  return out.trimEnd();
}
