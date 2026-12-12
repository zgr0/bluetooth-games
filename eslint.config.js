// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

/** Layering: games → framework → protocol → transport. Never the other way. */
const forbid = (layers, why) => ({
  'no-restricted-imports': [
    'error',
    {
      patterns: layers.map((layer) => ({
        group: [`**/${layer}`, `**/${layer}/**`],
        message: `${why} See CLAUDE.md → Architecture.`,
      })),
    },
  ],
});

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['node_modules/**', 'android/**', '.expo/**', 'dist/**', 'coverage/**'],
  },

  // Named exports only (CLAUDE.md → Conventions). Tool config files are exempt.
  {
    rules: { 'import/no-default-export': 'error' },
  },
  {
    files: ['*.config.{js,ts,mjs,cjs}'],
    rules: { 'import/no-default-export': 'off' },
  },

  {
    files: ['transport/**'],
    rules: forbid(['protocol', 'framework', 'games', 'ui'], 'transport/ knows nothing above it.'),
  },
  {
    files: ['protocol/**'],
    rules: forbid(['framework', 'games', 'ui'], 'protocol/ may only depend on transport/.'),
  },
  {
    files: ['framework/**'],
    rules: forbid(['games', 'ui'], 'framework/ must not depend on games or UI.'),
  },
  {
    files: ['games/**'],
    rules: forbid(
      ['transport', 'protocol', 'ui'],
      'Games must not reach through the layers — the GameModule interface is missing something.'
    ),
  },

  // Determinism: lint-time backstop for the PostToolUse hook and determinism-auditor.
  {
    files: ['games/**', 'framework/sim/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded xorshift32 PRNG in game state.' },
        { object: 'Date', property: 'now', message: 'Sim advances by tick number only.' },
        { object: 'performance', property: 'now', message: 'Sim advances by tick number only.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ForInStatement', message: 'for...in order is not guaranteed — iterate a sorted array.' },
        { selector: 'NewExpression[callee.name="Date"]', message: 'Sim advances by tick number only.' },
      ],
    },
  },
]);
