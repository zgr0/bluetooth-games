#!/usr/bin/env node
/**
 * npm run tap — play one round of the demo on every attached device, at the same time.
 *
 *   npm run tap                    Pong, on all devices in `adb devices`
 *   npm run tap -- --game ttt      tic-tac-toe instead
 *   npm run tap -- --thread js     Pong on the JS thread instead of the worker
 *   npm run tap -- --load          Pong with the JS thread kept busy
 *   npm run tap -- --serial XYZ    one device
 *   npm run tap -- --install       install the debug APK first
 *
 * Needs Metro running (`npm start`). Positions are read from the screen
 * (accessibility labels), so it works on any screen size. Every touch is printed
 * as an adb command, ready to copy.
 *
 * The phone takes a touch only while the app is in front. If it is not, the
 * script stops: blind touches would land in whatever has taken the app's place.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const APP = 'com.btgames.app';
const APK = 'android/app/build/outputs/apk/debug/app-debug.apk';
const URL = 'exp+bluetooth-games://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081&disableOnboarding=1';
/** `appTitle` in ui/i18n/strings.ts, in both languages. A long press on it opens the demo. */
export const HOME_TITLES = ['Bluetooth Games', 'Bluetooth Oyunları'];
/** React Native calls it a long press after 500 ms. */
const LONG_PRESS_MS = 1000;
/** The bot thinks for 0.7 s, plus the link and adb's own delay. */
const TURN_MS = 1200;
/** One slide of the finger across the Pong field. */
const SLIDE_MS = 900;
/** Bot rounds last up to about 3 minutes; a blind player loses sooner. */
const PONG_TIMEOUT_MS = 240_000;
const LOAD_TIMEOUT_MS = 60_000;
/** Height above the bottom edge that hits the HUD both open and collapsed (ui/hud/DebugHud.tsx). */
const HUD_DP = 40;

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk');
const bundled = join(home, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const ADB = existsSync(bundled) ? bundled : 'adb';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};

export function serialsIn(devices) {
  return devices
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter(([s, state]) => s && state === 'device')
    .map(([s]) => s);
}

/** Labelled elements in a uiautomator dump: label → [left, top, right, bottom]. */
export function labelsIn(xml) {
  const found = new Map();
  for (const node of xml.match(/<node [^>]*>/g) ?? []) {
    const label = /content-desc="([^"]+)"/.exec(node)?.[1] ?? /text="([^"]+)"/.exec(node)?.[1];
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
    if (label && b) found.set(label, b.slice(1).map(Number));
  }
  return found;
}

const REFUSED = 'NOT_IN_FRONT';

/**
 * A shell command that runs `input` only if the app is in front, and says so if
 * it is not. One command, so there is hardly any time between the look and the
 * touch. Android 9 and older only know the second name.
 */
export function guarded(input) {
  const look = (name) => `dumpsys activity activities | grep ${name}`;
  return `f=$(${look('topResumedActivity')} || ${look('mResumedActivity')}); case "$f" in *" ${APP}/"*) ${input};; *) echo "${REFUSED} $f";; esac`;
}

/** What a guarded command says if it did not touch the screen, in words. Null if it did. */
export function refusalIn(output) {
  if (!output.includes(REFUSED)) return null;
  const front = / u\d+ ([^\s}]+)/.exec(output)?.[1] ?? 'something else';
  return `stopped: the app is not in front, ${front} is. This touch was not sent`;
}

const game = arg('--game') ?? 'pong';
const thread = arg('--thread') ?? 'worker';

async function play(serial) {
  const say = (m) => console.log(`[${serial}] ${m}`);
  const adb = async (...a) => (await run(ADB, ['-s', serial, ...a], { maxBuffer: 16 * 1024 * 1024 })).stdout;

  /** The last number in e.g. "Physical density: 420\nOverride density: 480": the one in force. */
  const lastInt = (s) => Number(s.match(/\d+/g)?.at(-1));
  const metricLines = async () =>
    (await adb('logcat', '-d', '-s', 'BTGAME:V')).split(/\r?\n/).filter((l) => l.includes('BTGAME_METRIC'));

  /** uiautomator refuses to read a screen that keeps changing, so collapse the HUD first. */
  const readScreen = async () => labelsIn(await adb('exec-out', 'uiautomator', 'dump', '/dev/tty').catch(() => ''));
  /** The only way to touch the screen. */
  const touch = async (input, what) => {
    const refusal = refusalIn(await adb('shell', guarded(`input ${input}`)));
    if (refusal) throw new Error(refusal);
    say(`adb -s ${serial} shell input ${input}   # ${what}`);
  };
  const tap = ([x, y], what) => touch(`tap ${x} ${y}`, what);
  const toggleHud = () => tap(hud, 'HUD');
  const collapseHud = async () => {
    // Up to three taps: the HUD may already be collapsed, or the screen still settling.
    for (let i = 0; i < 3; i++) {
      await toggleHud();
      await sleep(700);
      const screen = await readScreen();
      if (screen.has('Show debug HUD')) return screen;
    }
    throw new Error('could not read the screen');
  };
  const find = (all, start) => [...all].find(([label]) => label.startsWith(start))?.[1];
  const centre = ([l, t, r, b]) => [(l + r) >> 1, (t + b) >> 1];
  const outcomeOn = (screen) => ['You won!', 'You lost', 'Draw!'].find((t) => screen.has(t));

  if (process.argv.includes('--install')) {
    say('installing');
    await adb('install', '-r', APK);
  }
  await adb('reverse', 'tcp:8081', 'tcp:8081');
  await adb('shell', 'am', 'force-stop', APP);
  await adb('logcat', '-c');
  await adb('shell', `am start -a android.intent.action.VIEW -d '${URL}' ${APP}`);

  say('waiting for the home screen');
  let title;
  for (const end = Date.now() + LOAD_TIMEOUT_MS; !title; ) {
    if (Date.now() > end) throw new Error('no home screen. Is Metro running (`npm start`), and the APK current (--install)?');
    await sleep(500);
    const screen = await readScreen();
    title = HOME_TITLES.map((t) => screen.get(t)).find(Boolean);
  }
  const [x, y] = centre(title);
  await touch(`swipe ${x} ${y} ${x} ${y} ${LONG_PRESS_MS}`, 'long press on the title');

  say('waiting for the match to start');
  for (const end = Date.now() + LOAD_TIMEOUT_MS; (await metricLines()).length < 3; await sleep(500)) {
    if (Date.now() > end) throw new Error('no BTGAME_METRIC line. Did the long press open the demo?');
  }
  const [width, height] = (await adb('shell', 'wm', 'size')).match(/(\d+)x(\d+)/g).at(-1).split('x').map(Number);
  const density = lastInt(await adb('shell', 'wm', 'density'));
  const hud = [width >> 1, height - Math.round((HUD_DP * density) / 160)];

  const playTicTacToe = async () => {
    const tab = find(await collapseHud(), 'Tic-tac-toe');
    if (!tab) throw new Error('no Tic-tac-toe tab on screen');
    await tap(centre(tab), 'Tic-tac-toe tab');
    await sleep(2500);
    const cells = Array.from({ length: 9 }, () => undefined);
    const screen = await collapseHud();
    for (let i = 0; i < 9; i++) cells[i] = find(screen, `Cell ${i + 1},`);
    if (cells.includes(undefined)) throw new Error('could not read the board from the screen');
    // A tap on a taken cell, or out of turn, does nothing, so blind passes are safe.
    for (let pass = 0; pass < 2; pass++) {
      for (const i of [4, 0, 8, 2, 6, 1, 7, 3, 5]) {
        await tap(centre(cells[i]), `cell ${i + 1}`);
        await sleep(TURN_MS);
      }
      const outcome = outcomeOn(await readScreen());
      if (outcome) return outcome;
    }
    return undefined;
  };

  const playPong = async () => {
    let screen = await collapseHud();
    for (const [wanted, chip] of [[thread === 'js', 'JS thread'], [process.argv.includes('--load'), 'JS load']]) {
      if (!wanted) continue;
      const at = find(screen, chip);
      if (!at) throw new Error(`no "${chip}" chip on screen`);
      await tap(centre(at), chip);
    }
    await sleep(500);
    // The match may have been replaced: read the field again.
    screen = await readScreen();
    const field = find(screen, 'Pong field');
    if (!field) throw new Error('no Pong field on screen');
    const [left, top, right, bottom] = field;
    const edge = Math.round((right - left) / 10);
    const y = bottom - Math.round((bottom - top) / 8);
    let [from, to] = [left + edge, right - edge];
    // The script cannot see the ball: it slides the paddle to and fro and
    // usually loses. That still plays real points and ends the round.
    for (const end = Date.now() + PONG_TIMEOUT_MS; Date.now() < end; ) {
      for (let i = 0; i < 6; i++) {
        await touch(`swipe ${from} ${y} ${to} ${y} ${SLIDE_MS}`, 'paddle');
        [from, to] = [to, from];
      }
      const outcome = outcomeOn(await readScreen());
      if (outcome) return outcome;
    }
    return undefined;
  };

  const outcome = await (game === 'pong' ? playPong() : playTicTacToe());
  await toggleHud();
  const lines = await metricLines();
  say(`${outcome ?? 'round not finished'}; ${lines.length} metric lines`);
  if (lines.length > 0) say(lines.at(-1).slice(lines.at(-1).indexOf('BTGAME_METRIC')));
  const sim = (await adb('logcat', '-d', '-s', 'BTGAME:V')).split(/\r?\n/).filter((l) => l.includes('BTGAME_SIM')).at(-1);
  if (sim) say(sim.slice(sim.indexOf('BTGAME_SIM')));
  if (!outcome || lines.length === 0) throw new Error('expected a finished round and at least one metric line');
}

async function main() {
  if (game !== 'pong' && game !== 'ttt') {
    console.error(`tap: unknown --game "${game}". Use pong or ttt.`);
    process.exit(1);
  }
  if (thread !== 'worker' && thread !== 'js') {
    console.error(`tap: unknown --thread "${thread}". Use worker or js.`);
    process.exit(1);
  }
  const only = arg('--serial');
  const targets = only ? [only] : serialsIn((await run(ADB, ['devices'])).stdout);
  if (targets.length === 0) {
    console.error('tap: no devices in `adb devices` state "device".');
    process.exit(1);
  }
  const results = await Promise.allSettled(targets.map(play));
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.error(`[${targets[i]}] FAILED: ${r.reason.message}`);
  });
  process.exit(results.some((r) => r.status === 'rejected') ? 1 : 0);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/tap-match.mjs')) await main();
