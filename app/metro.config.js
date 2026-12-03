const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('wav');
// honour package "exports" (noble, anchor)
config.resolver.unstable_enablePackageExports = true;
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  crypto: require.resolve('react-native-get-random-values'),
};
// Privy (email sign-in on Android): two of its packages need their own resolution
const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const ctx = moduleName === 'isows' ? { ...context, unstable_enablePackageExports: false } : moduleName.startsWith('jose') ? { ...context, unstable_conditionNames: ['browser'] } : context;
  return defaultResolve ? defaultResolve(ctx, moduleName, platform) : ctx.resolveRequest(ctx, moduleName, platform);
};
module.exports = config;
