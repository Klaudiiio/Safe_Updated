module.exports = ({ config }) => {
  return {
    ...config,
    name: 'SAFE Kiosk',
    slug: 'safe-kiosk',
    scheme: 'safe-kiosk',
    ios: {
      ...config.ios,
      bundleIdentifier: 'com.safe.meas.kiosk',
    },
    android: {
      ...config.android,
      package: 'com.safe.meas.kiosk',
      usesCleartextTraffic:
        process.env.EAS_BUILD_PROFILE === 'production'
          ? false
          : config.android?.usesCleartextTraffic,
    },
    extra: {
      ...config.extra,
      appMode: 'kiosk',
    },
  };
};
