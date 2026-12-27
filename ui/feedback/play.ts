import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { ImpactFeedbackStyle, impactAsync, NotificationFeedbackType, notificationAsync } from 'expo-haptics';

import type { Settings } from '../settings/settings';
import type { Cue } from './cues';

/** A game never stops because of a beep. */
const ignore = () => {};

/** Loaded with this file, so that the first sound is not late. Null if that did not work. */
function load(file: number): AudioPlayer | null {
  try {
    return createAudioPlayer(file);
  } catch {
    return null;
  }
}

const PLAYERS: Record<Cue, AudioPlayer | null> = {
  connected: load(require('../../assets/sounds/connected.wav')),
  your_turn: load(require('../../assets/sounds/your_turn.wav')),
  point: load(require('../../assets/sounds/point.wav')),
  win: load(require('../../assets/sounds/win.wav')),
  lose: load(require('../../assets/sounds/lose.wav')),
  link_trouble: load(require('../../assets/sounds/link_trouble.wav')),
  link_back: load(require('../../assets/sounds/link_back.wav')),
};

const light = () => impactAsync(ImpactFeedbackStyle.Light);
const medium = () => impactAsync(ImpactFeedbackStyle.Medium);
const heavy = () => impactAsync(ImpactFeedbackStyle.Heavy);
const clear = () => notificationAsync(NotificationFeedbackType.Success);

const TAPS: Record<Cue, () => Promise<void>> = {
  connected: medium,
  your_turn: light,
  point: light,
  win: clear,
  lose: heavy,
  link_trouble: heavy,
  link_back: clear,
};

/**
 * Without this mode expo-audio takes the audio focus on Android, which pauses
 * the player's music at every beep. So until it is set there is no sound.
 */
let mode: 'not set' | 'asked' | 'mixes' = 'not set';

/**
 * Call this as soon as the settings are known, or the first sound is lost. With
 * sound off it does nothing, because setting the mode also changes the phone's
 * speaker routing.
 */
export function prepareSound(s: Settings): void {
  if (!s.sound || mode !== 'not set') return;
  mode = 'asked';
  setAudioModeAsync({ interruptionMode: 'mixWithOthers' }).then(
    () => {
      mode = 'mixes';
    },
    () => {
      mode = 'not set'; // the next cue tries again
    }
  );
}

export function playCue(c: Cue, s: Settings): void {
  prepareSound(s);
  if (s.haptics) TAPS[c]().catch(ignore);
  if (s.sound && mode === 'mixes') restart(PLAYERS[c]);
}

function restart(player: AudioPlayer | null): void {
  try {
    // A player stays at the end of its sound, or is still in the middle of it.
    player?.seekTo(0).catch(ignore);
    player?.play();
  } catch {
    // The next cue may work again.
  }
}
