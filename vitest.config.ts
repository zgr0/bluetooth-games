import { defineConfig } from 'vitest/config';

// Everything above the native layer is plain TypeScript and runs in node.
// RN component rendering is deliberately out of scope for this runner.
// `npm run test:determinism` filters on the "determinism" filename segment;
// keep that suite under ~2s — the PostToolUse hook runs it after every edit.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['{transport,protocol,framework,games,ui}/**/*.test.ts'],
    // `npm run test:coverage`. Thresholds cover the headless layers; the
    // Kotlin RFCOMM module is verified on hardware instead.
    coverage: {
      provider: 'v8',
      include: ['transport/**/*.ts', 'protocol/**/*.ts'],
      exclude: ['**/__tests__/**'],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
});
