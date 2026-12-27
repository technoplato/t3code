"use strict";

// Register before expo-widgets in app.config.ts: mods run in reverse order so expo-widgets creates
// and wipes ExpoWidgetsTarget before this plugin copies files and updates the Xcode project.

const fs = require("fs");
const path = require("path");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");

const WIDGET_TARGET_NAME = "ExpoWidgetsTarget";
const TEMPLATE_DIR = path.join(__dirname, "ios-new-thread-control");

const APP_SWIFT_FILES = ["T3ControlIntents.swift", "T3AppShortcuts.swift"];
const WIDGET_SWIFT_FILES = ["T3ControlIntents.swift", "NewThreadControlWidget.swift"];

function stripComments(section) {
  return Object.fromEntries(
    Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment")),
  );
}

function unquote(value) {
  if (typeof value !== "string") return "";
  return value.replace(/^"(.*)"$/, "$1");
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function patchWidgetBundleIndex(source) {
  if (source.includes("NewThreadControlWidget()")) return source;
  const snippet = "    if #available(iOS 18.0, *) {\n      NewThreadControlWidget()\n    }\n";
  const anchor = "    WidgetLiveActivity()";
  const anchorIndex = source.indexOf(anchor);
  if (anchorIndex >= 0) {
    return source.slice(0, anchorIndex) + snippet + source.slice(anchorIndex);
  }
  const bodyEnd = source.lastIndexOf("  }\n}");
  if (bodyEnd < 0) {
    throw new Error("Could not locate WidgetBundle body in ExpoWidgetsTarget/index.swift.");
  }
  return source.slice(0, bodyEnd) + snippet + source.slice(bodyEnd);
}

function ensureInfoPlistDisplayName(source, displayName) {
  const escaped = escapeXml(displayName);
  const existingPattern = /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/;
  if (existingPattern.test(source)) {
    return source.replace(existingPattern, `$1${escaped}$2`);
  }
  const end = source.lastIndexOf("</dict>");
  if (end < 0) {
    throw new Error("Could not locate root dictionary in ExpoWidgetsTarget/Info.plist.");
  }
  return `${source.slice(0, end)}\t<key>CFBundleDisplayName</key>\n\t<string>${escaped}</string>\n${source.slice(end)}`;
}

function findTargetEntryByName(objects, targetName) {
  return (
    Object.entries(stripComments(objects.PBXNativeTarget)).find(
      ([, target]) => unquote(target?.name) === targetName,
    ) ?? null
  );
}

function findSourcesBuildPhase(objects, target) {
  const phases = stripComments(objects.PBXSourcesBuildPhase);
  for (const ref of target.buildPhases ?? []) {
    if (phases[ref.value]) {
      return phases[ref.value];
    }
  }
  return null;
}

function addSwiftSourceToTarget(xcodeProject, { target, group, fileName, filePath }) {
  const objects = xcodeProject.hash.project.objects;
  const sourcesPhase = findSourcesBuildPhase(objects, target);
  if (!sourcesPhase) {
    throw new Error(`Missing PBXSourcesBuildPhase for target "${unquote(target.name)}".`);
  }
  const fileRefs = objects.PBXFileReference ?? {};
  const buildFiles = objects.PBXBuildFile ?? {};

  let fileRefUuid = Object.entries(stripComments(fileRefs)).find(([, ref]) => {
    const refPath = unquote(ref?.path);
    const refName = unquote(ref?.name);
    return refPath === filePath && (refName === fileName || refName === "");
  })?.[0];

  if (!fileRefUuid) {
    fileRefUuid = xcodeProject.generateUuid();
    fileRefs[fileRefUuid] = {
      isa: "PBXFileReference",
      fileEncoding: 4,
      lastKnownFileType: "sourcecode.swift",
      name: fileName,
      path: filePath,
      sourceTree: '"<group>"',
    };
    fileRefs[`${fileRefUuid}_comment`] = fileName;
  }

  group.children = group.children ?? [];
  if (!group.children.some((child) => child.value === fileRefUuid)) {
    group.children.push({ value: fileRefUuid, comment: fileName });
  }

  sourcesPhase.files = sourcesPhase.files ?? [];
  const alreadyCompiled = sourcesPhase.files.some((entry) => {
    const buildFile = buildFiles[entry.value];
    if (!buildFile) return false;
    if (buildFile.fileRef === fileRefUuid) return true;
    const ref = fileRefs[buildFile.fileRef];
    return unquote(ref?.path) === filePath;
  });
  if (alreadyCompiled) return;

  const buildFileUuid = xcodeProject.generateUuid();
  buildFiles[buildFileUuid] = {
    isa: "PBXBuildFile",
    fileRef: fileRefUuid,
    fileRef_comment: fileName,
  };
  buildFiles[`${buildFileUuid}_comment`] = `${fileName} in Sources`;
  sourcesPhase.files.push({ value: buildFileUuid, comment: `${fileName} in Sources` });
}

function findMainAppGroup(objects, projectName) {
  const groups = stripComments(objects.PBXGroup);
  const fileRefs = stripComments(objects.PBXFileReference);
  const withAppDelegate = Object.values(groups).find((group) => {
    if (unquote(group?.name) !== projectName) return false;
    return (group.children ?? []).some((child) => {
      const ref = fileRefs[child.value];
      return (
        unquote(ref?.name) === "AppDelegate.swift" ||
        unquote(ref?.path).endsWith("AppDelegate.swift")
      );
    });
  });
  if (withAppDelegate) return withAppDelegate;
  return Object.values(groups).find((group) => unquote(group?.name) === projectName) ?? null;
}

function findWidgetTargetGroup(objects) {
  const groups = stripComments(objects.PBXGroup);
  return (
    Object.values(groups).find(
      (group) =>
        unquote(group?.name) === WIDGET_TARGET_NAME && unquote(group?.path) === WIDGET_TARGET_NAME,
    ) ?? null
  );
}

function updateWidgetTargetDisplayName(objects, target, displayName) {
  const configLists = stripComments(objects.XCConfigurationList);
  const buildConfigs = stripComments(objects.XCBuildConfiguration);
  const list = configLists[target.buildConfigurationList];
  if (!list) return;
  for (const ref of list.buildConfigurations ?? []) {
    const buildConfig = buildConfigs[ref.value];
    if (buildConfig?.buildSettings) {
      buildConfig.buildSettings.INFOPLIST_KEY_CFBundleDisplayName = `"${displayName}"`;
    }
  }
}

function withNewThreadControlFiles(config, { includeWidgetControl }) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const projectRoot = cfg.modRequest.platformProjectRoot;
      const appDir = path.join(projectRoot, cfg.modRequest.projectName);
      for (const fileName of APP_SWIFT_FILES) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, fileName), path.join(appDir, fileName));
      }

      if (!includeWidgetControl) return cfg;

      const widgetDir = path.join(projectRoot, WIDGET_TARGET_NAME);
      if (!fs.existsSync(widgetDir)) {
        throw new Error(
          `${WIDGET_TARGET_NAME} was not generated. Register withNewThreadControl before expo-widgets.`,
        );
      }
      for (const fileName of WIDGET_SWIFT_FILES) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, fileName), path.join(widgetDir, fileName));
      }

      const indexPath = path.join(widgetDir, "index.swift");
      fs.writeFileSync(indexPath, patchWidgetBundleIndex(fs.readFileSync(indexPath, "utf8")));

      const infoPlistPath = path.join(widgetDir, "Info.plist");
      if (fs.existsSync(infoPlistPath)) {
        const displayName = cfg.name ?? "T3 Code";
        fs.writeFileSync(
          infoPlistPath,
          ensureInfoPlistDisplayName(fs.readFileSync(infoPlistPath, "utf8"), displayName),
        );
      }
      return cfg;
    },
  ]);
}

function withNewThreadControlXcode(config, { includeWidgetControl }) {
  return withXcodeProject(config, (cfg) => {
    const xcodeProject = cfg.modResults;
    const objects = xcodeProject.hash.project.objects;
    const projectName = cfg.modRequest.projectName;
    const mainTargetEntry = findTargetEntryByName(objects, projectName) ?? [
      xcodeProject.getFirstTarget().uuid,
      xcodeProject.getFirstTarget().firstTarget,
    ];
    const mainTarget = mainTargetEntry[1];
    const mainGroup = findMainAppGroup(objects, projectName);
    if (!mainTarget || !mainGroup) {
      throw new Error(`Could not locate main Xcode target or group "${projectName}".`);
    }
    const mainGroupHasPath = Boolean(unquote(mainGroup.path));
    for (const fileName of APP_SWIFT_FILES) {
      addSwiftSourceToTarget(xcodeProject, {
        target: mainTarget,
        group: mainGroup,
        fileName,
        filePath: mainGroupHasPath ? fileName : `${projectName}/${fileName}`,
      });
    }

    if (!includeWidgetControl) return cfg;

    const widgetTargetEntry = findTargetEntryByName(objects, WIDGET_TARGET_NAME);
    const widgetGroup = findWidgetTargetGroup(objects);
    if (!widgetTargetEntry || !widgetGroup) {
      throw new Error(
        `${WIDGET_TARGET_NAME} Xcode target was not generated. Register withNewThreadControl before expo-widgets.`,
      );
    }
    const widgetTarget = widgetTargetEntry[1];
    for (const fileName of WIDGET_SWIFT_FILES) {
      addSwiftSourceToTarget(xcodeProject, {
        target: widgetTarget,
        group: widgetGroup,
        fileName,
        filePath: fileName,
      });
    }
    updateWidgetTargetDisplayName(objects, widgetTarget, cfg.name ?? "T3 Code");
    return cfg;
  });
}

module.exports = function withNewThreadControl(config, options = {}) {
  const includeWidgetControl = options.includeWidgetControl !== false;
  return withNewThreadControlXcode(withNewThreadControlFiles(config, { includeWidgetControl }), {
    includeWidgetControl,
  });
};
module.exports.patchWidgetBundleIndex = patchWidgetBundleIndex;
module.exports.ensureInfoPlistDisplayName = ensureInfoPlistDisplayName;
