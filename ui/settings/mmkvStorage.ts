import { createMMKV } from 'react-native-mmkv';

import type { KeyValue } from './settings';

/** The phone's storage. Loads native code, so only the UI imports it. */
export function mmkvStorage(): KeyValue {
  const mmkv = createMMKV();
  return {
    get: (key) => mmkv.getString(key),
    set: (key, value) => mmkv.set(key, value),
  };
}
