// Use react-native-macos's CLI config so Metro registers the `macos` platform and redirects
// `react-native` imports to `react-native-macos` (otherwise the iOS package is bundled).
module.exports = {
  reactNativePath: './node_modules/react-native-macos',
};
