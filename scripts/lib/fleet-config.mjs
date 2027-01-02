import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const APPLE_SIGNING_CONFIG = {
  teamId: "4EC72DECN9",
  bundleId: "xyz.pisspoursoftware.harness.t3",
  macBundleId: "com.technoplato.t3code",
  macProductName: "T3 Code (Custom)",
  ascCertId: "6F3P65J338",
  ascKeyId: "Z4FM7DNN4X",
  profiles: [
    {
      role: "app",
      targetName: "T3Code",
      bundleId: "xyz.pisspoursoftware.harness.t3",
      ascBundleId: "S8N4USV4P3",
      namePrefix: "T3 Code Custom Dev app",
    },
    {
      role: "sharing",
      targetName: "expo-sharing-extension",
      bundleId: "xyz.pisspoursoftware.harness.t3.sharing",
      ascBundleId: "35CTLVRRG5",
      namePrefix: "T3 Code Custom Dev sharing",
    },
    {
      role: "widgets",
      targetName: "ExpoWidgetsTarget",
      bundleId: "xyz.pisspoursoftware.harness.t3.widgets",
      ascBundleId: "5VFRVQFSW3",
      namePrefix: "T3 Code Custom Dev widgets",
    },
  ],
};

export function createFleetDevices(env = process.env) {
  const oldMiniOverride = env.T3CODE_INSTALL_OLDMINI_HOST?.trim();
  const laptopOverride = env.T3CODE_INSTALL_LAPTOP_HOST?.trim();
  const workMacBookOverride = env.T3CODE_INSTALL_WORK_MACBOOK_HOST?.trim();
  const visionArtifactSlot = env.T3CODE_VISIONOS_ARTIFACT_SLOT?.trim() || "ios";
  const visionBundleId = env.T3CODE_VISIONOS_BUNDLE_ID?.trim() || APPLE_SIGNING_CONFIG.bundleId;
  const iosBundleId = env.T3CODE_IOS_BUNDLE_ID?.trim() || APPLE_SIGNING_CONFIG.bundleId;

  return [
    {
      id: "m5",
      label: "This M5",
      role: "macos-local",
      platform: "macos",
      bundleId: APPLE_SIGNING_CONFIG.macBundleId,
      productName: APPLE_SIGNING_CONFIG.macProductName,
      artifactSlot: "macos",
    },
    {
      id: "oldmini",
      label: "Old Mac mini",
      role: "macos-remote",
      platform: "macos",
      sshHosts: oldMiniOverride ? [oldMiniOverride] : ["oldmini", "mini-ocr"],
      bundleId: APPLE_SIGNING_CONFIG.macBundleId,
      productName: APPLE_SIGNING_CONFIG.macProductName,
      artifactSlot: "macos",
    },
    {
      id: "laptop",
      label: "Mac laptop",
      role: "macos-remote",
      platform: "macos",
      sshHosts: laptopOverride ? [laptopOverride] : ["laptop-self", "laptop"],
      bundleId: APPLE_SIGNING_CONFIG.macBundleId,
      productName: APPLE_SIGNING_CONFIG.macProductName,
      artifactSlot: "macos",
    },
    {
      id: "work-macbook",
      label: "Work MacBook",
      role: "macos-remote",
      platform: "macos",
      sshHosts: workMacBookOverride ? [workMacBookOverride] : ["work", "work-tunnel"],
      bundleId: APPLE_SIGNING_CONFIG.macBundleId,
      productName: APPLE_SIGNING_CONFIG.macProductName,
      artifactSlot: "macos",
    },
    {
      id: "iphone",
      label: "Michael's iPhone",
      role: "ios",
      platform: "ios",
      udid: "00008150-001915CC0178401C",
      ascDeviceId: "9R72MSHZ97",
      bundleId: iosBundleId,
      artifactSlot: "ios",
    },
    {
      id: "ipad",
      label: "Michael's iPad",
      role: "ipad",
      platform: "ios",
      udid: "00008103-001944E83E60801E",
      ascDeviceId: "ZYD7F739UK",
      bundleId: iosBundleId,
      artifactSlot: "ios",
    },
    {
      id: "vision-pro",
      label: "Michael's Apple Vision Pro",
      role: "visionos",
      platform: "visionos",
      udid: "00008142-0009684021F1401C",
      ascDeviceId: "Y4Z3UYH7UK",
      bundleId: visionBundleId,
      artifactSlot: visionArtifactSlot,
    },
  ];
}

export function resolveFleetPaths(homeDir = NodeOS.homedir()) {
  const customHome = NodePath.join(homeDir, ".t3-custom");
  const fleetDir = NodePath.join(customHome, "fleet");
  const watchLogDir = NodePath.join(homeDir, "Library", "Logs", "T3Code");
  return {
    customHome,
    stateDir: NodePath.join(customHome, "userdata"),
    installedDevicesPath: NodePath.join(customHome, "userdata", "installed-devices.json"),
    fleetDir,
    statePath: NodePath.join(fleetDir, "state.json"),
    latestDir: NodePath.join(fleetDir, "latest"),
    locksDir: NodePath.join(fleetDir, "locks"),
    buildNumberPath: NodePath.join(fleetDir, "build-number"),
    watchLogDir,
    watchLogPath: NodePath.join(watchLogDir, "fleet-watch.log"),
    watchJournalPath: NodePath.join(watchLogDir, "fleet-watch.jsonl"),
    launchAgentLabel: "com.t3code.fleet-watch",
    launchAgentPath: NodePath.join(
      homeDir,
      "Library",
      "LaunchAgents",
      "com.t3code.fleet-watch.plist",
    ),
    profileDirs: [
      NodePath.join(homeDir, "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles"),
      NodePath.join(homeDir, "Library", "MobileDevice", "Provisioning Profiles"),
    ],
  };
}

export function selectFleetTargets(devices, onlyArg) {
  if (!onlyArg || !onlyArg.trim()) {
    return [...devices];
  }
  const requested = onlyArg
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (requested.length === 0) {
    return [...devices];
  }
  const knownIds = new Set(devices.map((device) => device.id));
  const unknown = requested.filter((id) => !knownIds.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown fleet target(s): ${unknown.join(", ")}. Valid targets: ${devices.map((d) => d.id).join(", ")}.`,
    );
  }
  const selectedSet = new Set(requested);
  return devices.filter((device) => selectedSet.has(device.id));
}

export function parseDevicectlDevicesJson(raw) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const list = parsed?.result?.devices;
  if (!Array.isArray(list)) {
    return new Map();
  }
  const byUdid = new Map();
  for (const entry of list) {
    const hardware = entry?.hardwareProperties ?? {};
    const props = entry?.deviceProperties ?? {};
    const conn = entry?.connectionProperties ?? {};
    const udid = typeof hardware.udid === "string" ? hardware.udid.toUpperCase() : "";
    if (!udid) continue;

    const pairingState = String(conn.pairingState ?? "unknown");
    const tunnelState = String(conn.tunnelState ?? "unavailable");
    const bootState = String(props.bootState ?? "unknown");
    const developerModeStatus = String(props.developerModeStatus ?? "unknown");
    // CoreDevice reports reachable Wi-Fi devices as either "connected" or "disconnected"
    // (shown in CLI as "available (paired)"), opening a tunnel on demand.
    const reachable =
      hardware.reality === "physical" &&
      pairingState === "paired" &&
      bootState === "booted" &&
      (tunnelState === "connected" || tunnelState === "disconnected");

    byUdid.set(udid, {
      identifier: String(entry.identifier ?? ""),
      udid: String(hardware.udid),
      name: String(props.name ?? ""),
      platform: String(hardware.platform ?? ""),
      deviceType: String(hardware.deviceType ?? ""),
      reality: String(hardware.reality ?? ""),
      pairingState,
      tunnelState,
      bootState,
      developerModeStatus,
      transportType: String(conn.transportType ?? ""),
      lastConnectionDate:
        typeof conn.lastConnectionDate === "string" ? conn.lastConnectionDate : null,
      reachable,
    });
  }
  return byUdid;
}

export function parseDevicectlAppsJson(raw, bundleId) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const apps = parsed?.result?.apps;
  if (!Array.isArray(apps)) {
    return null;
  }
  const match = apps.find((app) => app?.bundleIdentifier === bundleId);
  if (!match) {
    return null;
  }
  return {
    bundleIdentifier: String(match.bundleIdentifier),
    name: String(match.name ?? ""),
    version: String(match.version ?? ""),
    bundleVersion: String(match.bundleVersion ?? ""),
    url: typeof match.url === "string" ? match.url : null,
  };
}

export function parseProvisioningProfilePlistXml(xml) {
  if (typeof xml !== "string" || !xml.includes("<plist")) {
    return null;
  }
  const readSimpleTag = (source, key, tag) => {
    const pattern = new RegExp(`<key>${key}</key>\\s*<${tag}>([^<]*)</${tag}>`);
    return source.match(pattern)?.[1]?.trim() ?? null;
  };
  const readBool = (source, key) => {
    const pattern = new RegExp(`<key>${key}</key>\\s*<(true|false)\\s*/>`);
    const match = source.match(pattern);
    return match ? match[1] === "true" : undefined;
  };
  const readStringArray = (source, key) => {
    const pattern = new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`);
    const body = source.match(pattern)?.[1];
    if (!body) return [];
    return Array.from(body.matchAll(/<string>([^<]*)<\/string>/g), (m) => m[1].trim());
  };

  const entitlementsBody =
    xml.match(/<key>Entitlements<\/key>\s*<dict>([\s\S]*?)<\/dict>/)?.[1] ?? "";
  const applicationIdentifier = readSimpleTag(entitlementsBody, "application-identifier", "string");
  const applicationGroups = readStringArray(
    entitlementsBody,
    "com.apple.security.application-groups",
  );

  return {
    UUID: readSimpleTag(xml, "UUID", "string") ?? "",
    Name: readSimpleTag(xml, "Name", "string") ?? "",
    CreationDate: readSimpleTag(xml, "CreationDate", "date") ?? "",
    ExpirationDate: readSimpleTag(xml, "ExpirationDate", "date") ?? "",
    IsXcodeManaged: readBool(xml, "IsXcodeManaged") ?? false,
    TeamIdentifier: readStringArray(xml, "TeamIdentifier"),
    Platform: readStringArray(xml, "Platform"),
    ProvisionedDevices: readStringArray(xml, "ProvisionedDevices"),
    Entitlements: {
      "application-identifier": applicationIdentifier ?? "",
      "com.apple.security.application-groups": applicationGroups,
    },
  };
}

export function isProfileCoveringDevices(
  profile,
  { teamId, appId, requiredUdids, nowMs = Date.now(), minValidityDays = 7 },
) {
  if (!profile || typeof profile !== "object") {
    return { ok: false, reason: "missing-profile" };
  }
  const teams = Array.isArray(profile.TeamIdentifier) ? profile.TeamIdentifier : [];
  if (!teams.includes(teamId)) {
    return { ok: false, reason: `team-mismatch:${teams.join(",")}` };
  }
  const profileAppId = profile.Entitlements?.["application-identifier"];
  if (profileAppId !== `${teamId}.${appId}`) {
    return { ok: false, reason: `app-id-mismatch:${String(profileAppId ?? "")}` };
  }
  const expiresAtMs =
    profile.ExpirationDate instanceof Date
      ? profile.ExpirationDate.getTime()
      : Date.parse(String(profile.ExpirationDate ?? ""));
  const minExpiresMs = nowMs + minValidityDays * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= minExpiresMs) {
    return { ok: false, reason: "expired-or-expiring-soon" };
  }
  const provisioned = new Set(
    (Array.isArray(profile.ProvisionedDevices) ? profile.ProvisionedDevices : []).map((u) =>
      String(u).toUpperCase(),
    ),
  );
  const missingUdids = requiredUdids.filter((udid) => !provisioned.has(String(udid).toUpperCase()));
  if (missingUdids.length > 0) {
    return { ok: false, reason: `missing-devices:${missingUdids.join(",")}`, missingUdids };
  }
  return {
    ok: true,
    reason: "valid",
    uuid: String(profile.UUID ?? ""),
    name: String(profile.Name ?? ""),
    expiresAtIso: new Date(expiresAtMs).toISOString(),
  };
}

export function patchPbxprojSigningProfiles(pbxprojText, profileNameByBundleId, { teamId }) {
  let updatedBlocks = 0;
  const result = pbxprojText.replace(/buildSettings = \{([\s\S]*?)\n\t\t\t\};/g, (block, body) => {
    const bundleMatch = body.match(/PRODUCT_BUNDLE_IDENTIFIER = (?:"([^"]+)"|([^;\s]+));/);
    if (!bundleMatch) {
      return block;
    }
    const bundleId = bundleMatch[1] ?? bundleMatch[2];
    const profileName = profileNameByBundleId[bundleId];
    if (!profileName) {
      return block;
    }
    let nextBody = body;

    const upsertSetting = (keyExpr, formattedLine) => {
      if (keyExpr.test(nextBody)) {
        nextBody = nextBody.replace(keyExpr, formattedLine);
      } else {
        nextBody = nextBody.replace(
          /(\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = [^;]+;)/,
          `$1\n\t\t\t\t${formattedLine}`,
        );
      }
    };

    upsertSetting(/CODE_SIGN_STYLE = [^;]+;/, `CODE_SIGN_STYLE = Manual;`);
    upsertSetting(
      /"CODE_SIGN_IDENTITY\[sdk=iphoneos\*\]" = [^;]+;/,
      `"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Development";`,
    );
    upsertSetting(/DEVELOPMENT_TEAM = [^;]+;/, `DEVELOPMENT_TEAM = ${teamId};`);
    upsertSetting(
      /PROVISIONING_PROFILE_SPECIFIER = [^;]+;/,
      `PROVISIONING_PROFILE_SPECIFIER = "${profileName}";`,
    );

    if (nextBody !== body) {
      updatedBlocks += 1;
    }
    return `buildSettings = {${nextBody}\n\t\t\t};`;
  });

  return { text: result, updatedBlocks };
}

export function reconcileEntitlementsAppGroups(entitlementsXml, allowedGroups = []) {
  const allowed = new Set(allowedGroups.map((g) => String(g).trim()).filter(Boolean));
  const blockPattern =
    /[ \t]*<key>com\.apple\.security\.application-groups<\/key>\s*(?:<array\s*\/>|<array>[\s\S]*?<\/array>)\r?\n?/;
  const match = entitlementsXml.match(blockPattern);
  if (!match) {
    return { text: entitlementsXml, changed: false, removed: [] };
  }
  const requested = Array.from(match[0].matchAll(/<string>([^<]*)<\/string>/g), (m) =>
    m[1].trim(),
  ).filter(Boolean);
  const kept = requested.filter((group) => allowed.has(group));
  const removed = requested.filter((group) => !allowed.has(group));
  if (removed.length === 0 && requested.length > 0) {
    return { text: entitlementsXml, changed: false, removed: [] };
  }
  if (kept.length === 0) {
    return {
      text: entitlementsXml.replace(blockPattern, ""),
      changed: true,
      removed,
    };
  }
  const replacement = `    <key>com.apple.security.application-groups</key>\n    <array>\n${kept.map((g) => `      <string>${escapeXml(g)}</string>`).join("\n")}\n    </array>\n`;
  return {
    text: entitlementsXml.replace(blockPattern, replacement),
    changed: true,
    removed,
  };
}

export function stampPlistBundleVersion(plistXml, buildNumber) {
  const versionStr = String(buildNumber);
  const pattern = /(<key>CFBundleVersion<\/key>\s*<string>)([^<]*)(<\/string>)/;
  if (!pattern.test(plistXml)) {
    return { text: plistXml, changed: false };
  }
  let changed = false;
  const text = plistXml.replace(pattern, (match, prefix, current, suffix) => {
    const trimmed = current.trim();
    // Preserve Xcode build-setting placeholders like $(CURRENT_PROJECT_VERSION).
    if (/^\$\([^)]+\)$/.test(trimmed) || current === versionStr) {
      return match;
    }
    changed = true;
    return `${prefix}${versionStr}${suffix}`;
  });
  return { text, changed };
}

export function isPendingFleetStatus(status) {
  return status === "pending-offline" || status === "pending-busy";
}

/** Copies a device record without the reason an earlier install was put off. */
export function withoutBusyFields(record) {
  const { busySignal: _busySignal, busyPhase: _busyPhase, ...rest } = record ?? {};
  return rest;
}

/** Copies a device record for a finished install: nothing waits for it any more. */
export function withoutPendingFields(record) {
  const { pendingBuildId: _pendingBuildId, ...rest } = withoutBusyFields(record);
  return rest;
}

/** Whether `next` puts off the same build for the same reason, so there is nothing new to log. */
export function isSameBusyDeferral(previous, next) {
  return (
    previous?.status === "pending-busy" &&
    next?.status === "pending-busy" &&
    previous.pendingBuildId === next.pendingBuildId &&
    (previous.busySignal ?? null) === (next.busySignal ?? null) &&
    (previous.busyPhase ?? null) === (next.busyPhase ?? null)
  );
}

/** Exit code of a deploy: 1 when a device failed, 2 when one still waits, with how to finish it. */
export function resolveDeployExit(rows, { allowPending = false } = {}) {
  if (rows.some((row) => row.status === "failed")) return { exitCode: 1, hint: null };
  const pending = rows.filter((row) => isPendingFleetStatus(row.status));
  if (pending.length === 0 || allowPending) return { exitCode: 0, hint: null };
  const steps = [];
  if (pending.some((row) => row.id !== "m5")) {
    steps.push(
      "Run `vp run install:fleet:sync` or enable com.t3code.fleet-watch to install them when they are ready.",
    );
  }
  // Plain --sync never restarts the M5.
  if (pending.some((row) => row.id === "m5")) {
    steps.push(
      "This M5 waits for `node scripts/install-fleet.mjs --sync --swap-m5` once dictation ends.",
    );
  }
  return {
    exitCode: 2,
    hint: `Still pending: ${pending.map((row) => `${row.id} (${row.status})`).join(", ")} (exit 2). ${steps.join(" ")}`,
  };
}

export function evaluateFleetSyncPlan(state, targetIds) {
  if (!state || !state.desiredBuildId) {
    return {
      desiredBuildId: null,
      pendingIds: [],
      upToDateIds: [],
      needsWork: false,
    };
  }
  const pendingIds = [];
  const upToDateIds = [];
  let m5Pending = false;
  const devicesState = state.devices ?? {};
  for (const id of targetIds) {
    if (id === "m5") {
      const record = devicesState.m5;
      const hasStagedArtifact = Boolean(record?.stagedAppPath || state.artifacts?.macos?.path);
      const isPendingSwap =
        (record?.status === "pending-swap" || record?.status === "pending-busy") &&
        hasStagedArtifact;
      if (isPendingSwap) {
        m5Pending = true;
      } else {
        upToDateIds.push(id);
      }
      continue;
    }
    const record = devicesState[id];
    const isCurrent =
      record?.status === "installed" && record?.installedBuildId === state.desiredBuildId;
    if (isCurrent) {
      upToDateIds.push(id);
    } else {
      pendingIds.push(id);
    }
  }
  // Keep M5 strictly last so its restart never interrupts pending remote/mobile syncs.
  if (m5Pending) {
    pendingIds.push("m5");
  }
  return {
    desiredBuildId: state.desiredBuildId,
    pendingIds,
    upToDateIds,
    needsWork: pendingIds.length > 0,
  };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildFleetWatchLaunchAgentPlist({
  label = "com.t3code.fleet-watch",
  nodePath,
  scriptPath,
  repoRoot,
  logPath,
  startIntervalSeconds = 60,
  homeDir = NodeOS.homedir(),
}) {
  if (!nodePath || nodePath.includes("fnm_multishells")) {
    throw new Error(
      `LaunchAgent nodePath must be a stable binary, not an ephemeral fnm_multishells path (got: ${String(nodePath)}).`,
    );
  }
  const pathEnv = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${NodePath.join(homeDir, ".local", "bin")}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodePath)}</string>
    <string>${escapeXml(scriptPath)}</string>
    <string>--sync</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(repoRoot)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(pathEnv)}</string>
    <key>HOME</key>
    <string>${escapeXml(homeDir)}</string>
  </dict>
  <key>StartInterval</key>
  <integer>${Math.max(30, Math.round(startIntervalSeconds))}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

const INSTALLED_DEVICE_PRESENTATION = {
  m5: {
    label: "M5 Mac mini",
    platform: "macos",
    aliases: ["m5", "mac mini", "this m5", "m5 mac mini", "mac"],
  },
  oldmini: {
    label: "Old Mac mini",
    platform: "macos",
    aliases: ["oldmini", "old mac mini", "mac mini", "mini", "mini-ocr", "mac"],
  },
  laptop: {
    label: "MacBook Pro",
    platform: "macos",
    aliases: ["macbook", "macbook pro", "laptop", "personal macbook", "mac"],
  },
  "work-macbook": {
    label: "Work MacBook",
    platform: "macos",
    aliases: ["work", "work macbook", "work laptop", "macbook"],
  },
  iphone: {
    label: "iPhone",
    platform: "ios",
    aliases: ["iphone", "phone", "ios"],
  },
  ipad: {
    label: "iPad",
    platform: "ipados",
    aliases: ["ipad", "tablet", "ipados"],
  },
  "vision-pro": {
    label: "Apple Vision Pro",
    platform: "visionos",
    aliases: ["vision pro", "apple vision pro", "avp", "visionos"],
  },
};

export function buildInstalledDevicesManifest(devices, state, options = {}) {
  const localHostName = options.localHostName ?? NodeOS.hostname();
  const updatedAt = options.nowIso ?? new Date().toISOString();
  const devicesState = state?.devices ?? {};
  const installed = [];

  for (const device of devices) {
    const record = devicesState[device.id];
    if (!record) continue;
    const installedBuildId =
      typeof record.installedBuildId === "string" && record.installedBuildId.trim().length > 0
        ? record.installedBuildId.trim()
        : null;
    const isInstalled =
      record.status === "installed" ||
      record.status === "pending-swap" ||
      installedBuildId !== null;
    if (!isInstalled) continue;

    const presentation = INSTALLED_DEVICE_PRESENTATION[device.id];
    const deployedHost =
      typeof record.detail === "string"
        ? (record.detail.match(/deployed to\s+([^\s&]+)/i)?.[1]?.trim() ?? null)
        : null;
    const hostnames = [
      ...(device.role === "macos-local" ? [localHostName] : []),
      ...(typeof record.hostname === "string" ? [record.hostname.trim()] : []),
      ...(deployedHost ? [deployedHost] : []),
      ...(typeof record.target === "string" ? [record.target.trim()] : []),
      ...(Array.isArray(device.sshHosts) ? device.sshHosts : []),
    ].filter((value, idx, arr) => value.length > 0 && arr.indexOf(value) === idx);
    const installedAt =
      typeof record.updatedAt === "string" && !Number.isNaN(Date.parse(record.updatedAt))
        ? record.updatedAt
        : null;

    installed.push({
      id: device.id,
      label: presentation?.label ?? device.label,
      platform: presentation?.platform ?? (device.role === "ipad" ? "ipados" : device.platform),
      role: device.role,
      ...(device.bundleId ? { bundleId: device.bundleId } : {}),
      ...(device.productName ? { productName: device.productName } : {}),
      ...(device.udid ? { udid: device.udid } : {}),
      ...(Array.isArray(device.sshHosts) && device.sshHosts.length > 0
        ? { sshHosts: [...device.sshHosts] }
        : {}),
      ...(hostnames.length > 0 ? { hostnames } : {}),
      installed: true,
      installedBuildId,
      installedAt,
      aliases: [...(presentation?.aliases ?? [device.id, device.label])],
    });
  }

  return {
    version: 1,
    updatedAt,
    devices: installed,
  };
}

export function formatFleetSummaryTable(rows) {
  const headers = ["Device", "Target", "Status", "Build", "Detail"];
  const body = rows.map((row) => [
    String(row.label ?? row.id ?? ""),
    String(row.target ?? ""),
    String(row.status ?? ""),
    String(row.build ?? "-"),
    String(row.detail ?? ""),
  ]);
  const widths = headers.map((header, col) =>
    Math.max(header.length, ...body.map((r) => r[col].length)),
  );
  const formatRow = (cols) => cols.map((val, col) => val.padEnd(widths[col])).join("  ");
  const divider = widths.map((w) => "-".repeat(w)).join("  ");
  return [formatRow(headers), divider, ...body.map(formatRow)].join("\n");
}
