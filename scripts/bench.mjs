#!/usr/bin/env node
/**
 * npm run bench — parse BTGAME_METRIC lines from every attached device.
 *
 *   npm run bench                 dump logcat (BTGAME:V) from each `adb devices` serial
 *   npm run bench -- --file log   parse a saved logcat dump instead (no device needed)
 *
 * Line format (CLAUDE.md → Logging, keep stable):
 *   BTGAME_METRIC rtt_p50=31 rtt_p95=74 rtt_p99=188 jitter=22 queue=0 rollbacks=3 tick=1840
 *
 * Reports percentiles as logged and the worst p99 seen. Never averages RTT —
 * p99 is what ruins a match; a mean hides it.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function parseMetricLine(line) {
  const at = line.indexOf('BTGAME_METRIC');
  if (at < 0) return null;
  const out = {};
  for (const pair of line.slice(at + 'BTGAME_METRIC'.length).trim().split(/\s+/)) {
    const m = /^(\w+)=(-?\d+)$/.exec(pair);
    if (m) out[m[1]] = Number(m[2]);
  }
  return Object.keys(out).length ? out : null;
}

export function summarize(text) {
  const samples = text.split(/\r?\n/).map(parseMetricLine).filter(Boolean);
  if (!samples.length) return null;
  const last = samples[samples.length - 1];
  const max = (k) => Math.max(...samples.map((s) => s[k] ?? -Infinity));
  return {
    samples: samples.length,
    rtt_p50: last.rtt_p50,
    rtt_p95: last.rtt_p95,
    rtt_p99: last.rtt_p99,
    worst_p99: max('rtt_p99'),
    jitter: last.jitter,
    max_queue: max('queue'),
    rollbacks: last.rollbacks,
    tick: last.tick,
  };
}

function findAdb() {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  if (home && existsSync(join(home, 'platform-tools', exe))) return join(home, 'platform-tools', exe);
  try {
    execFileSync('adb', ['version'], { stdio: 'ignore' });
    return 'adb';
  } catch {
    return null;
  }
}

function report(rows) {
  if (!rows.length) {
    console.log('No BTGAME_METRIC lines found.');
    return;
  }
  console.table(Object.fromEntries(rows));
  for (const [name, s] of rows) {
    if (s.max_queue > 1) console.log(`! ${name}: send queue reached ${s.max_queue} — coalescer must hold depth ≤ 1`);
  }
}

function main(argv) {
  const fileIdx = argv.indexOf('--file');
  if (fileIdx >= 0) {
    const path = argv[fileIdx + 1];
    if (!path || !existsSync(path)) {
      console.error(`bench: --file needs an existing path (got ${path ?? 'nothing'})`);
      return 1;
    }
    const s = summarize(readFileSync(path, 'utf8'));
    report(s ? [[path, s]] : []);
    return 0;
  }

  const adb = findAdb();
  if (!adb) {
    console.error('bench: adb not found. Put platform-tools on PATH or set ANDROID_HOME.');
    return 1;
  }
  const serials = execFileSync(adb, ['devices'], { encoding: 'utf8' })
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);

  if (!serials.length) {
    console.error('bench: no devices in `adb devices` state "device".');
    return 1;
  }

  const rows = [];
  for (const serial of serials) {
    const log = execFileSync(adb, ['-s', serial, 'logcat', '-d', '-s', 'BTGAME:V'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const s = summarize(log);
    if (s) rows.push([serial, s]);
    else console.log(`${serial}: no BTGAME_METRIC lines`);
  }
  report(rows);
  return 0;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/bench.mjs')) {
  process.exit(main(process.argv.slice(2)));
}
