"use strict";

const {
  AndroidConfig,
  IOSConfig,
  withAndroidManifest,
  withInfoPlist,
} = require("expo/config-plugins");

const THREAD_LINK_SCHEME = "t3-thread";

module.exports = function withThreadLinkScheme(config) {
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults = IOSConfig.Scheme.appendScheme(THREAD_LINK_SCHEME, cfg.modResults);
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    cfg.modResults = AndroidConfig.Scheme.appendScheme(THREAD_LINK_SCHEME, cfg.modResults);
    return cfg;
  });

  return config;
};
