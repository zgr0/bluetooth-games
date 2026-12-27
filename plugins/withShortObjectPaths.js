const { withGradleProperties } = require('expo/config-plugins');

const KEY = 'expo.android.cmakeObjectPathMax';

/**
 * Lets the Android build work on Windows. Expo raises CMake's object path limit
 * to 1024, but the Ninja in the Android SDK (1.10) cannot open paths over 260
 * characters, and Reanimated's are longer. Below 248 (the limit for folders)
 * CMake shortens them itself. android/ is generated, so the setting lives here.
 */
module.exports = (config) =>
  withGradleProperties(config, (c) => {
    c.modResults = c.modResults.filter((p) => p.type !== 'property' || p.key !== KEY);
    c.modResults.push({ type: 'property', key: KEY, value: '240' });
    return c;
  });
