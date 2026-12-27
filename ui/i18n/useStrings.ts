import { useLocales } from 'expo-localization';

import { useShell } from '../shell/store';
import { pickLang, strings, type Lang, type Strings } from './strings';

/** The language on screen: the player's choice, or else the phone's, also when that changes while the app runs. */
export function useLang(): Lang {
  const chosen = useShell((s) => s.settings.lang);
  const locales = useLocales();
  return chosen ?? pickLang(locales.map((l) => l.languageTag));
}

export function useStrings(): Strings {
  return strings(useLang());
}
