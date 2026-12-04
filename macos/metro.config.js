const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/** The shared protocol, reconciliation and host client (../shared), bundled from source. */
const shared = path.resolve(__dirname, '../shared');

/** @type {import('@react-native/metro-config').MetroConfig} */
const config = {
  watchFolders: [shared],
  resolver: {
    // Shared code has no runtime dependencies; anything else resolves from this app's node_modules.
    nodeModulesPaths: [path.resolve(__dirname, 'node_modules')],
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName === '@learnt/protocol') {
        return { type: 'sourceFile', filePath: path.join(shared, 'src/index.ts') };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
