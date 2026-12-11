import { describe, it } from 'vitest';

// Placeholder: todo (not red) on purpose. The PostToolUse hook runs
// `npm run test:determinism` after every edit under games/ or framework/ and
// bounces the edit if it fails, so this suite stays green until the replay
// harness lands. Keep it under ~2s; long replays go behind `--mode full`.
describe('determinism replay', () => {
  it.todo('two independent sims replaying the same inputs + seed produce identical state hashes per tick');
});
