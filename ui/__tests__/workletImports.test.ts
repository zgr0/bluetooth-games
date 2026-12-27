import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../..');

type Babel = { transformFileSync(file: string, options: object): { code: string } };
let babel: Babel;

function compile(file: string): string {
  return babel.transformFileSync(resolve(root, file), {
    cwd: root,
    configFile: resolve(root, 'babel.config.js'),
    caller: { name: 'metro', bundler: 'metro', platform: 'android' },
  }).code;
}

// Loading Babel and its presets takes 2 s, and more than a test's 5 s while a
// build keeps the machine busy. What it finds does not depend on that.
beforeAll(() => {
  babel = require('@babel/core') as Babel;
  compile('ui/worker/pongClient.ts');
}, 60_000);

/**
 * A function the worker should import but gets copied instead becomes a remote
 * stub, and the call fails on the phone only (babel.config.js). So check what
 * the real Babel config makes of the worker's files.
 */
it.each([
  ['ui/worker/pongClient.ts', ['startMatch', 'rematch', 'stopMatch']],
  ['ui/worker/shellClient.ts', ['startShellMatch', 'sendCommand', 'stopShell']],
  ['ui/worker/usePongFrame.ts', ['unpackFrame']],
])('%s: worklets import our functions, never copy them', (file, functions) => {
  const code = compile(file);
  // Each worklet becomes require('….worklets/<hash>.js').default([captured, …]).
  const captured = [...code.matchAll(/\.worklets\/\d+\.js"\)\.default\(\[([^\]]*)\]\)/g)].map((m) => m[1]!);
  expect(captured.length).toBeGreaterThan(0);
  for (const name of functions) expect(captured.join(), name).not.toMatch(new RegExp(`\\b${name}\\b`));
});
