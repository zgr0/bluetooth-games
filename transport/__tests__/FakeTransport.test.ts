import { describe, expect, it } from 'vitest';

// Placeholder: red until FakeTransport exists. Everything above transport/
// is tested against it (CLAUDE.md → Testing).
describe('FakeTransport', () => {
  it('delivers bytes under the good (30ms), typical (40±25ms) and bad (150ms, 2% loss) profiles', () => {
    expect.fail('not implemented: transport/FakeTransport');
  });
});
