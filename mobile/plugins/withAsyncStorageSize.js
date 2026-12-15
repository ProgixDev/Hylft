// AsyncStorage on Android is a SQLite database capped at 6 MB by default.
// Offline mode keeps a few MB there (exercise catalog, cached lists, pending
// workouts: see docs/offline-plan.md §4.9). The app stays well under 6 MB by
// design; this raises the cap so a heavy account can never hit
// "database or disk is full" and lose a write.
const { withGradleProperties } = require('@expo/config-plugins');

const KEY = 'AsyncStorage_db_size_in_MB';

module.exports = function withAsyncStorageSize(config, sizeInMb = 20) {
  return withGradleProperties(config, (config) => {
    config.modResults = config.modResults.filter(
      (item) => !(item.type === 'property' && item.key === KEY),
    );
    config.modResults.push({ type: 'property', key: KEY, value: String(sizeInMb) });
    return config;
  });
};
