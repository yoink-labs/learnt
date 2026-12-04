// One package, two apps: React Native for iOS (ios/) and react-native-macos (macos/).
// reactNativePath stays the default (node_modules/react-native) so iOS bundles, autolinking and
// codegen use the iOS package. react-native-macos, as a dependency, still registers the `macos`
// platform (out of tree, npmPackageName react-native-macos): the CLI redirects `react-native` imports
// for macOS bundles and runs its InitializeCore; metro.config.js does the same explicitly for the
// Xcode bundle phase. The Mac Podfile points at react-native-macos itself.
module.exports = {
  project: {
    ios: { sourceDir: './ios' },
    macos: { sourceDir: './macos' },
  },
};
