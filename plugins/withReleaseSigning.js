const { withAppBuildGradle } = require('@expo/config-plugins');

/**
 * Strictly configures Android release signing inside buildTypes.release
 * and restricts release builds to arm64-v8a as required by Solana dApp Store.
 */
module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    let contents = cfg.modResults.contents;

    const releaseSigningBlock = `
        release {
            storeFile file(System.getenv("SCANGUARD_KEYSTORE_PATH") ?: "missing.jks")
            storePassword System.getenv("KEYSTORE_PASSWORD") ?: ""
            keyAlias System.getenv("KEY_ALIAS") ?: ""
            keyPassword System.getenv("KEY_PASSWORD") ?: ""
        }`;

    if (!contents.includes('SCANGUARD_KEYSTORE_PATH')) {
      const signingMatches = contents.match(/signingConfigs\s*\{/g) || [];
      if (signingMatches.length !== 1) {
        throw new Error(`Expected 1 signingConfigs block, found ${signingMatches.length}`);
      }
      contents = contents.replace(/signingConfigs\s*\{/, `signingConfigs {\n${releaseSigningBlock}`);

      // Strictly scope replacement to buildTypes { ... release { ... signingConfig signingConfigs.debug ... } }
      const btIdx = contents.indexOf('buildTypes');
      if (btIdx === -1) throw new Error('buildTypes block not found in app/build.gradle');
      const beforeBt = contents.slice(0, btIdx);
      const fromBt = contents.slice(btIdx);

      const relRegex = /(release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;
      if (!relRegex.test(fromBt)) {
        throw new Error('buildTypes.release signingConfig signingConfigs.debug not found');
      }
      const patchedFromBt = fromBt.replace(relRegex, '$1signingConfig signingConfigs.release');
      contents = beforeBt + patchedFromBt;
    }

    if (!contents.includes('abiFilters "arm64-v8a"')) {
      contents = contents.replace(
        /defaultConfig\s*\{/,
        `defaultConfig {\n        ndk {\n            abiFilters "arm64-v8a"\n        }`
      );
    }

    cfg.modResults.contents = contents;
    return cfg;
  });
};
