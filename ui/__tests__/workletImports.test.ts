import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../..');

/**
 * A function the worker should import but gets copied instead becomes a remote
 * stub, and the call fails on the phone only (babel.config.js). So check what
 * the real Babel config makes of the worker's files.
 */
it.each([
  ['ui/worker/pongClient.ts', ['startMatch', 'rematch', 'stopMatch']],
  ['ui/worker/usePongFrame.ts', ['unpackFrame']],
])('%s: worklets import our functions, never copy them', (file, functions) => {
  const { transformFileSync } = require('@babel/core') as {
    transformFileSync(f: string, o: object): { code: string };
  };
  const { code } = transformFileSync(resolve(root, file), {
    cwd: root,
    configFile: resolve(root, 'babel.config.js'),
    caller: { name: 'metro', bundler: 'metro', platform: 'android' },
  });
  // Each worklet becomes require('….worklets/<hash>.js').default([captured, …]).
  const captured = [...code.matchAll(/\.worklets\/\d+\.js"\)\.default\(\[([^\]]*)\]\)/g)].map((m) => m[1]!);
  expect(captured.length).toBeGreaterThan(0);
  for (const name of functions) expect(captured.join(), name).not.toMatch(new RegExp(`\\b${name}\\b`));
});
