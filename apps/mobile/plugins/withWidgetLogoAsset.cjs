"use strict";

// Precede expo-widgets so its reverse-ordered mods create and wipe the target before assets are added.

const path = require("path");
const fs = require("fs");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");
const { addWidgetAssetCatalog } = require("./lib/addWidgetAssetCatalog.cjs");

const TARGET_NAME = "ExpoWidgetsTarget";
const CATALOG_NAME = "Assets.xcassets";
const IMAGE_SET = "T3Mark.imageset";
const SVG_NAME = "T3Mark.svg";

const CATALOG_CONTENTS = JSON.stringify({ info: { author: "expo", version: 1 } }, null, 2) + "\n";
const IMAGE_SET_CONTENTS =
  JSON.stringify(
    {
      images: [{ idiom: "universal", filename: SVG_NAME }],
      info: { author: "expo", version: 1 },
      properties: {
        "preserves-vector-representation": true,
        "template-rendering-intent": "template",
      },
    },
    null,
    2,
  ) + "\n";

const LIVE_ACTIVITY_REGISTRY_ENTRIES = [
  {
    name: "AgentActivity",
    initialLayout: "./src/widgets/AgentActivity.tsx",
  },
];

function withAssetFiles(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const source = path.join(cfg.modRequest.projectRoot, "assets", "widget", SVG_NAME);
      const targetDir = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME);
      const catalogDir = path.join(targetDir, CATALOG_NAME);
      const imageSetDir = path.join(catalogDir, IMAGE_SET);
      fs.mkdirSync(imageSetDir, { recursive: true });
      fs.writeFileSync(path.join(catalogDir, "Contents.json"), CATALOG_CONTENTS);
      fs.writeFileSync(path.join(imageSetDir, "Contents.json"), IMAGE_SET_CONTENTS);
      fs.copyFileSync(source, path.join(imageSetDir, SVG_NAME));

      // Embed Live Activity layouts in ExpoWidgetsLayoutRegistry.json so WidgetLiveActivity
      // renders even before first launch or when an App Group container is unavailable.
      const registryConfigPath = path.join(targetDir, "ExpoWidgetsLayoutRegistry.config.json");
      let registryConfig = { widgets: [] };
      if (fs.existsSync(registryConfigPath)) {
        try {
          registryConfig = JSON.parse(fs.readFileSync(registryConfigPath, "utf8"));
        } catch {
          registryConfig = { widgets: [] };
        }
      }
      registryConfig.liveActivities = LIVE_ACTIVITY_REGISTRY_ENTRIES;
      fs.writeFileSync(registryConfigPath, `${JSON.stringify(registryConfig, null, 2)}\n`);
      return cfg;
    },
  ]);
}

function withAssetWiring(config) {
  return withXcodeProject(config, (cfg) => {
    addWidgetAssetCatalog(cfg.modResults, { targetName: TARGET_NAME });
    return cfg;
  });
}

module.exports = function withWidgetLogoAsset(config) {
  return withAssetWiring(withAssetFiles(config));
};
