const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const { getDefaultConfig } = require('expo/metro-config');
const { getBundleModeMetroConfig } = require('react-native-worklets/bundleMode');

/**
 * Workaround: https://github.com/software-mansion/react-native-reanimated/issues/11313
 *
 * In Bundle Mode the Babel plugin writes files into `.worklets` while Metro is
 * bundling. Metro's file map learns of them too late, so the first bundle after
 * a cold start failed with "Failed to get the SHA-1". For those files only, hash
 * what is on disk instead of asking the map. Later Worklets versions use virtual
 * modules; delete this when upgrading.
 */
function hashGeneratedWorkletsFromDisk() {
  const metro = require.resolve('metro/package.json', { paths: [require.resolve('@expo/metro/package.json')] });
  const { default: DependencyGraph } = require(join(metro, '../src/node-haste/DependencyGraph.js'));
  const original = DependencyGraph.prototype.getOrComputeSha1;
  if (typeof original !== 'function') throw new Error('metro.config.js: Metro changed, check hashGeneratedWorkletsFromDisk');
  DependencyGraph.prototype.getOrComputeSha1 = async function (path) {
    if (!/[\\/]react-native-worklets[\\/]\.worklets[\\/]/.test(path)) return original.call(this, path);
    return { sha1: createHash('sha1').update(await readFile(path)).digest('hex') };
  };
}

hashGeneratedWorkletsFromDisk();

// Bundle Mode must be applied last. See babel.config.js.
module.exports = getBundleModeMetroConfig(getDefaultConfig(__dirname));
