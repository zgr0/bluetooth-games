/**
 * Workaround: since 7.29.20, Babel marks every import as "not constant" (an
 * exporting module may change it). The Worklets plugin 0.13 forwards only
 * constant imports into a worklet and copies the rest, which turns our functions
 * into remote stubs: "Tried to synchronously call a Remote Function". This
 * restores what Babel said before, for imports nothing assigns to. Try removing
 * it when upgrading Worklets.
 */
const importsAreConstant = () => ({
  name: 'imports-are-constant',
  visitor: {
    Program(path) {
      mark(path.scope);
      // Plugins re-crawl while they work, which builds the bindings anew.
      const scope = Object.getPrototypeOf(path.scope);
      if (scope.crawl.marksImports) return;
      const crawl = scope.crawl;
      scope.crawl = function () {
        crawl.call(this);
        mark(this.getProgramParent());
      };
      scope.crawl.marksImports = true;
    },
  },
});

function mark(programScope) {
  for (const binding of Object.values(programScope.bindings)) {
    if (binding.kind === 'module' && binding.constantViolations.length === 0) binding.constant = true;
  }
}

/**
 * Worklets "Bundle Mode": lets a worker thread run our own modules, classes
 * included, instead of only small self-contained functions. The preset would
 * add the plugin without that option, so it is told not to.
 *
 * Only files under `ui/worker/` may use relative imports inside a worklet.
 */
module.exports = (api) => {
  api.cache(true);
  return {
    // Installed under expo's own node_modules, so it has to be looked up from there.
    presets: [
      [require.resolve('babel-preset-expo', { paths: [require.resolve('expo/package.json')] }), { worklets: false, reanimated: false }],
    ],
    plugins: [
      importsAreConstant,
      // Must stay last.
      ['react-native-worklets/plugin', { bundleMode: true, importForwarding: { relativePaths: ['ui/worker'] } }],
    ],
  };
};
