const { withAppBuildGradle } = require('@expo/config-plugins');

/**
 * Configures Android release signing from environment variables (GitHub Actions secrets)
 * and restricts release builds to arm64-v8a as required by Solana dApp Store.
 */
module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    let contents = cfg.modResults.contents;

    const releaseSigningBlock = `
        release {
            if (System.getenv("SCANGUARD_KEYSTORE_PATH")) {
                storeFile file(System.getenv("SCANGUARD_KEYSTORE_PATH"))
                storePassword System.getenv("KEYSTORE_PASSWORD")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASSWORD")
            }
        }`;

    if (!contents.includes('SCANGUARD_KEYSTORE_PATH')) {
      contents = contents.replace(
        /signingConfigs\s*\{/,
        `signingConfigs {\n${releaseSigningBlock}`
      );
      contents = contents.replace(
        /(release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/,
        `$1signingConfig System.getenv("SCANGUARD_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug`
      );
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
