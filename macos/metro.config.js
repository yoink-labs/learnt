const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/** The shared protocol, reconciliation and host client (../shared), bundled from source. */
const shared = path.resolve(__dirname, '../shared');

/**
 * Explicit rather than left to the CLI: Xcode's bundle phase loads config through `--config-cmd`,
 * which loses the `macos` platform, so `Platform.js` resolves to itself instead of `Platform.macos.js`.
 */
function macosRequest(moduleName) {
  if (moduleName === 'react-native') return 'react-native-macos';
  if (moduleName.startsWith('react-native/')) return `react-native-macos/${moduleName.slice('react-native/'.length)}`;
  return moduleName;
}

/** @type {import('@react-native/metro-config').MetroConfig} */
const config = {
  watchFolders: [shared],
  resolver: {
    platforms: ['macos', 'ios', 'android', 'native'],
    // Resolve the shared Markdown parser’s dependencies from this app's node_modules.
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules')],
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName === '@learnt/protocol') {
        return { type: 'sourceFile', filePath: path.join(shared, 'src/index.ts') };
      }
      if (moduleName === '@learnt/protocol/markdown') {
        return { type: 'sourceFile', filePath: path.join(shared, 'src/markdown.ts') };
      }
      const name = platform === 'macos' ? macosRequest(moduleName) : moduleName;
      return context.resolveRequest(context, name, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
