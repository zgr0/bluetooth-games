#!/usr/bin/env node
/**
 * node scripts/make-sounds.mjs — write assets/sounds/*.wav, one per cue.
 *
 * The sounds are made here, so there is no licence to track. The same bytes
 * come out on every run, and a test compares them with the committed files: run
 * this again after changing a sound.
 *
 * They have to be told apart without looking. Slides are about the link: down
 * when it is lost, up when it is back. Separate notes are about the game.
 */

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RATE = 22_050;
/** Every tone starts and ends at silence, or the speaker clicks. */
const FADE_IN_MS = 5;
const FADE_OUT_MS = 30;

/** A sine from `from` Hz to `to` Hz. `level` is the peak, of 1. */
const slide = (from, to, ms, level = 0.45) => ({ from, to, ms, level });
const note = (hz, ms, level) => slide(hz, hz, ms, level);

/** Tones one after the other, at most 400 ms together. */
const SOUNDS = {
  connected: [note(523, 120), note(784, 200)],
  your_turn: [note(659, 90)],
  point: [note(1319, 70)],
  win: [note(523, 75), note(659, 75), note(784, 75), note(1047, 165)],
  lose: [note(440, 170, 0.3), note(330, 220, 0.3)],
  link_trouble: [slide(880, 294, 380)],
  link_back: [slide(392, 1175, 300)],
};

const samplesIn = (ms) => Math.round((ms * RATE) / 1000);

/** 0 to 1 over the fade, with no corner at either end. */
const fade = (at, length) => (at >= length ? 1 : (1 - Math.cos((Math.PI * at) / length)) / 2);

function render(tones) {
  const samples = [];
  for (const { from, to, ms, level } of tones) {
    const n = samplesIn(ms);
    for (let i = 0; i < n; i++) {
      const turns = (from * i + ((to - from) * i * i) / (2 * n)) / RATE;
      const loudness = level * fade(i, samplesIn(FADE_IN_MS)) * fade(n - 1 - i, samplesIn(FADE_OUT_MS));
      samples.push(Math.round(32_767 * loudness * Math.sin(2 * Math.PI * turns)));
    }
  }
  return wav(samples);
}

/** 16-bit mono PCM. */
function wav(samples) {
  const size = samples.length * 2;
  const b = Buffer.alloc(44 + size);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + size, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // channels
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(size, 40);
  samples.forEach((s, i) => b.writeInt16LE(s, 44 + 2 * i));
  return b;
}

/** The bytes of each file, by cue. */
export function renderSounds() {
  return Object.fromEntries(Object.entries(SOUNDS).map(([cue, tones]) => [cue, render(tones)]));
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/make-sounds.mjs')) {
  const dir = join(import.meta.dirname, '../assets/sounds');
  mkdirSync(dir, { recursive: true });
  for (const [cue, bytes] of Object.entries(renderSounds())) writeFileSync(join(dir, `${cue}.wav`), bytes);
}
