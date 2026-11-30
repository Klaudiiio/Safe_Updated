module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    usesCleartextTraffic:
      process.env.EAS_BUILD_PROFILE === 'production'
        ? false
        : config.android?.usesCleartextTraffic,
  },
});
