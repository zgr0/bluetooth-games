import { describe, expect, it } from 'vitest';

import { cutNickname } from '../../framework/room/roomMessages';
import { loadClientId, loadSettings, saveSettings, type KeyValue, type Settings } from '../settings/settings';

const DEFAULTS: Settings = { nickname: '', lang: null, sound: true, haptics: true };

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: (key: string) => data.get(key),
    set: (key: string, value: string) => void data.set(key, value),
  };
}

const readOnly: KeyValue = {
  get: () => undefined,
  set: () => {
    throw new Error('disk full');
  },
};

/** What loadSettings makes of this stored text. */
const load = (raw: string) => loadSettings(memory({ settings: raw }));

describe('settings', () => {
  it('has defaults on a first start', () => {
    expect(loadSettings(memory())).toEqual(DEFAULTS);
  });

  it.each(['', '{', 'null', '7', '"tr"', '[]'])('has defaults for the broken value %j', (raw) => {
    expect(load(raw)).toEqual(DEFAULTS);
  });

  it('comes back as it was saved', () => {
    const kv = memory();
    const s: Settings = { nickname: 'Gülşen', lang: 'tr', sound: false, haptics: false };
    saveSettings(kv, s);
    expect(loadSettings(kv)).toEqual(s);
    saveSettings(kv, { ...s, lang: null });
    expect(loadSettings(kv).lang).toBeNull();
  });

  it('keeps the good fields beside a bad one', () => {
    const good = { nickname: 'Ece', lang: 'en', sound: false, haptics: false };
    const bad = { nickname: 5, lang: 'de', sound: 'yes', haptics: 0 };
    for (const key of ['nickname', 'lang', 'sound', 'haptics'] as const) {
      expect(load(JSON.stringify({ ...good, [key]: bad[key] })), key).toEqual({ ...good, [key]: DEFAULTS[key] });
    }
    expect(load('{"sound":false,"extra":1}')).toEqual({ ...DEFAULTS, sound: false });
  });

  it('cuts the nickname the way the lobby does, when saving and when loading', () => {
    const long = '  Şükrü Çağlayanoğulları  ';
    expect(cutNickname(long)).not.toBe(long);
    expect(load(JSON.stringify({ nickname: long })).nickname).toBe(cutNickname(long));

    const kv = memory();
    saveSettings(kv, { ...DEFAULTS, nickname: long });
    expect(JSON.parse(kv.data.get('settings')!).nickname).toBe(cutNickname(long));
  });

  it('survives a write that fails', () => {
    expect(() => saveSettings(readOnly, DEFAULTS)).not.toThrow();
  });
});

describe('loadClientId', () => {
  const never = () => {
    throw new Error('a new id was made');
  };

  it('makes an id once and keeps it', () => {
    const kv = memory();
    const id = loadClientId(kv, () => 0.5);
    expect(id).toBe(0x80000000);
    expect(loadClientId(kv, never)).toBe(id);
  });

  it('covers every u32 but 0', () => {
    expect(loadClientId(memory(), () => 0)).toBe(1);
    expect(loadClientId(memory(), () => 1 - 2 ** -53)).toBe(0xffffffff);
  });

  it.each(['', '0', '-3', '1.5', '1e3', '0x10', ' 7', '4294967296', 'abc'])('replaces the stored value %j', (raw) => {
    const kv = memory({ clientId: raw });
    const id = loadClientId(kv, () => 0);
    expect(id).toBe(1);
    expect(loadClientId(kv, never)).toBe(1);
  });

  it('accepts the largest u32', () => {
    expect(loadClientId(memory({ clientId: '4294967295' }), never)).toBe(0xffffffff);
  });

  it('still gives an id when it cannot be stored', () => {
    expect(loadClientId(readOnly, () => 0)).toBe(1);
  });
});
