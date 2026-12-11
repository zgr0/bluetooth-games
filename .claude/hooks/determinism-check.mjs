#!/usr/bin/env node
/**
 * PostToolUse hook — guards the determinism invariants after every edit.
 *
 * Runs in two stages so it stays cheap enough to fire on every single edit:
 *
 *   Stage 1 (~5ms)  static scan of the edited file only (games/, framework/sim/)
 *   Stage 2 (~2s)   the determinism test suite, only if stage 1 is clean
 *                   (any .ts/.tsx edit under games/ or framework/)
 *
 * Exits 2 on a violation, which feeds stderr back to the agent as feedback it
 * must act on. Anything else exits 0 and stays silent.
 *
 * Keep `npm run test:determinism` under ~2s (short replays, 500 ticks, three
 * latency profiles). The 10,000-tick replay belongs in
 * `test:determinism:full`, run in CI and before a release — not on every edit.
 *
 * Escape hatch: BTGAME_SKIP_HOOK_TESTS=1 skips stage 2 only. Stage 1 always runs.
 *
 * Install: .claude/hooks/determinism-check.mjs  (chmod +x)
 */

import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

// Any edit under games/ or framework/ can change sim behaviour → run the suite.
const SUITE_SCOPE = /(^|\/)(games|framework)\//;
// Floats are only forbidden in sim code (CLAUDE.md → Determinism); the tick
// loop and lobby FSM in framework/ may legitimately use them.
const STATIC_SCOPE = /(^|\/)(games|framework\/sim)\//;

// --- read the hook payload -------------------------------------------------
let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}

const file = input.tool_input?.file_path || '';
// Windows paths arrive with backslashes; the scope regexes assume '/'.
const norm = file.replace(/\\/g, '/');
if (!SUITE_SCOPE.test(norm) || !/\.(ts|tsx)$/.test(norm) || !existsSync(file)) {
  process.exit(0); // out of scope — stay out of the way
}

// --- stage 1: static scan --------------------------------------------------

/** Blank out comments and string literals so we don't flag prose. */
function strip(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m) => ' '.repeat(m.length));
}

const BLOCKING = [
  [/\bMath\.random\s*\(/, 'Math.random() — use the seeded PRNG carried in game state'],
  [/\b(Date\.now|performance\.now)\s*\(/, 'wall clock — simulation advances by tick number only'],
  [/\bnew\s+Date\s*\(/, 'wall clock — simulation advances by tick number only'],
  [/(?<![\w.$])\d+\.\d+/, 'float literal — use Q16.16 integers via framework/fixed.ts'],
  [
    /\bMath\.(sqrt|sin|cos|tan|atan2?|pow|hypot|exp|log|cbrt|sign\s*\(\s*-?\d*\.)/,
    'floating-point Math call — use the fixed-point equivalent',
  ],
  [/\bparseFloat\s*\(|\.toFixed\s*\(|\bNumber\.EPSILON\b/, 'float conversion in sim code'],
  [/\bfor\s*\(\s*(?:const|let|var)\s+\w+\s+in\s/, 'for...in — iteration order is not guaranteed'],
  [
    /\bObject\.(keys|values|entries)\s*\([^)]*\)\s*\.(forEach|map|reduce|filter)/,
    'order-dependent iteration into state — iterate a sorted array instead',
  ],
  [/\.sort\s*\(\s*\)/, '.sort() with no comparator — supply an explicit total order'],
];

const WARNING = [
  [/[^\s/*][ ]\/[ ][^\s/*=]/, 'bare `/` division — confirm this is integer or fixedDiv()'],
  [/\bstructuredClone\s*\(/, 'structuredClone of state — confirm it preserves hash-relevant order'],
  [/\bnew\s+(Set|Map)\s*\(/, 'Set/Map in sim state — confirm iteration order never reaches the hash'],
];

const errors = [];
const warnings = [];

const src = STATIC_SCOPE.test(norm) ? readFileSync(file, 'utf8') : '';
const lines = strip(src).split('\n');
const raw = src.split('\n');

lines.forEach((line, i) => {
  if (/determinism-ok/.test(raw[i])) return; // suppressed, with justification in the comment
  for (const [re, msg] of BLOCKING) if (re.test(line)) errors.push(`${file}:${i + 1} — ${msg}`);
  for (const [re, msg] of WARNING) if (re.test(line)) warnings.push(`${file}:${i + 1} — ${msg}`);
});

if (errors.length) {
  console.error(
    `Determinism violations in ${file}:\n\n` +
      errors.map((e) => `  ✗ ${e}`).join('\n') +
      `\n\nThese desync rollback netcode on real hardware with no stack trace.\n` +
      `Fix them, or append \`// determinism-ok\` with a justification if the\n` +
      `value provably never reaches game state. See CLAUDE.md → Hard invariants.`
  );
  process.exit(2);
}

// --- stage 2: the suite ----------------------------------------------------
if (process.env.BTGAME_SKIP_HOOK_TESTS === '1') process.exit(0);

const started = Date.now();
try {
  execSync('npm run test:determinism --silent', {
    stdio: 'pipe',
    timeout: 60_000,
    encoding: 'utf8',
  });
} catch (err) {
  const out = `${err.stdout || ''}${err.stderr || ''}`.trim();
  const tail = out.split('\n').slice(-40).join('\n');

  if (err.code === 'ETIMEDOUT') {
    console.error(
      `The determinism suite timed out after 60s. Either it hangs, or it has\n` +
        `grown too slow to run on every edit — move long replays to\n` +
        `test:determinism:full.`
    );
  } else {
    console.error(
      `Determinism suite failed after editing ${file}:\n\n${tail}\n\n` +
        `Two sim instances replaying the same inputs produced different state\n` +
        `hashes. Do not weaken the test to make it pass — find the divergence.`
    );
  }
  process.exit(2);
}

const elapsed = Date.now() - started;
if (warnings.length || elapsed > 5000) {
  const notes = [...warnings.map((w) => `  ? ${w}`)];
  if (elapsed > 5000) {
    notes.push(`  ? determinism suite took ${(elapsed / 1000).toFixed(1)}s — trim it or it will slow every edit`);
  }
  console.error(`Determinism notes (non-blocking):\n${notes.join('\n')}`);
  process.exit(1); // shown to the user only; the edit stands
}

process.exit(0);
