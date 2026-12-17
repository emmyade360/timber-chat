// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'android/*'],
  },
  {
    rules: {
      // Removed in React Native 0.88: it is undefined, so spreading it silently
      // drops position: absolute (this hid the whole call screen in 1.0.2-1.0.3).
      'no-restricted-properties': ['error', {
        object: 'StyleSheet',
        property: 'absoluteFillObject',
        message: 'Removed in React Native 0.88; use StyleSheet.absoluteFill.',
      }],
    },
  },
]);
