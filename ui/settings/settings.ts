/** What the app remembers. The storage is passed in, so that tests can load this. */

import { cutNickname } from '../../framework/room/roomMessages';
import type { Lang } from '../i18n/strings';

export type Settings = {
  nickname: string;
  /** Null follows the phone's language. */
  lang: Lang | null;
  sound: boolean;
  haptics: boolean;
};

export interface KeyValue {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

const SETTINGS_KEY = 'settings';
const CLIENT_ID_KEY = 'clientId';
const VISIBLE_ONCE_KEY = 'visibleOnce';
const U32_MAX = 0xffffffff;

/** A full disk must not crash the app; the value is then only lost on restart. */
function store(kv: KeyValue, key: string, value: string): void {
  try {
    kv.set(key, value);
  } catch {
    // Nothing the player could do about it here.
  }
}

function parseObject(raw: string | undefined): Partial<Record<keyof Settings, unknown>> {
  try {
    const value: unknown = JSON.parse(raw ?? '');
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** Each field falls back on its own, so one bad field does not lose the rest. */
export function loadSettings(kv: KeyValue): Settings {
  const { nickname, lang, sound, haptics } = parseObject(kv.get(SETTINGS_KEY));
  return {
    nickname: typeof nickname === 'string' ? cutNickname(nickname) : '',
    lang: lang === 'en' || lang === 'tr' ? lang : null,
    sound: typeof sound === 'boolean' ? sound : true,
    haptics: typeof haptics === 'boolean' ? haptics : true,
  };
}

export function saveSettings(kv: KeyValue, s: Settings): void {
  store(kv, SETTINGS_KEY, JSON.stringify({ ...s, nickname: cutNickname(s.nickname) }));
}

/** Whether the player has ever let this phone be found. From then on it needs no explaining. */
export function loadVisibleOnce(kv: KeyValue): boolean {
  return kv.get(VISIBLE_ONCE_KEY) === '1';
}

export function saveVisibleOnce(kv: KeyValue): void {
  store(kv, VISIBLE_ONCE_KEY, '1');
}

/**
 * A u32 that stays the same across restarts, so that the host recognises a
 * friend whose app restarted. Never 0. `random` is in [0, 1).
 */
export function loadClientId(kv: KeyValue, random: () => number): number {
  const stored = kv.get(CLIENT_ID_KEY) ?? '';
  if (/^[1-9]\d*$/.test(stored) && Number(stored) <= U32_MAX) return Number(stored);
  const id = 1 + Math.floor(random() * U32_MAX);
  store(kv, CLIENT_ID_KEY, String(id));
  return id;
}
