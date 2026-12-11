import { defineConfig } from 'vitest/config';

// Everything above the native layer is plain TypeScript and runs in node.
// RN component rendering is deliberately out of scope for this runner.
// `npm run test:determinism` filters on the "determinism" filename segment;
// keep that suite under ~2s — the PostToolUse hook runs it after every edit.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['{transport,protocol,framework,games,ui}/**/*.test.ts'],
  },
});
