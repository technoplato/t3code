import { describe, expect, it } from "vite-plus/test";

import {
  APPLE_SIGNING_CONFIG,
  buildFleetWatchLaunchAgentPlist,
  buildInstalledDevicesManifest,
  createFleetDevices,
  evaluateFleetSyncPlan,
  formatFleetSummaryTable,
  isPendingFleetStatus,
  isProfileCoveringDevices,
  isSameBusyDeferral,
  parseDevicectlAppsJson,
  parseDevicectlDevicesJson,
  parseProvisioningProfilePlistXml,
  patchPbxprojSigningProfiles,
  resolveDeployExit,
  selectFleetTargets,
  stampPlistBundleVersion,
  withoutPendingFields,
} from "./fleet-config.mjs";

const IPHONE_UDID = "00008150-001915CC0178401C";
const IPAD_UDID = "00008103-001944E83E60801E";
const VISION_PRO_UDID = "00008142-0009684021F1401C";

describe("createFleetDevices & selectFleetTargets", () => {
  it("declares all 7 fleet devices in safe deploy order and supports custom visionOS artifact slot", () => {
    const devices = createFleetDevices({});
    expect(devices.map((d) => d.id)).toEqual([
      "m5",
      "oldmini",
      "laptop",
      "work-macbook",
      "iphone",
      "ipad",
      "vision-pro",
    ]);
    expect(devices.find((d) => d.id === "oldmini")?.sshHosts).toEqual(["oldmini", "mini-ocr"]);
    expect(devices.find((d) => d.id === "work-macbook")?.sshHosts).toEqual(["work", "work-tunnel"]);
    expect(devices.find((d) => d.id === "vision-pro")?.artifactSlot).toBe("ios");

    const nativeVision = createFleetDevices({
      T3CODE_VISIONOS_ARTIFACT_SLOT: "visionos",
      T3CODE_VISIONOS_BUNDLE_ID: "xyz.pisspoursoftware.harness.t3.vision",
    });
    expect(nativeVision.find((d) => d.id === "vision-pro")).toMatchObject({
      artifactSlot: "visionos",
      bundleId: "xyz.pisspoursoftware.harness.t3.vision",
    });

    expect(selectFleetTargets(devices, "vision-pro,iphone").map((d) => d.id)).toEqual([
      "iphone",
      "vision-pro",
    ]);
    expect(() => selectFleetTargets(devices, "watch")).toThrow(/Unknown fleet target/);
  });
});

describe("parseDevicectlDevicesJson & parseDevicectlAppsJson", () => {
  it("classifies connected, available-paired (disconnected tunnel), and sleeping unavailable devices", () => {
    const sample = {
      result: {
        devices: [
          {
            identifier: "B5731923-30F8-54EE-A73A-998AA89155E7",
            hardwareProperties: {
              udid: IPAD_UDID,
              platform: "iOS",
              deviceType: "iPad",
              reality: "physical",
            },
            deviceProperties: {
              name: "Michael's iPad",
              bootState: "booted",
              developerModeStatus: "enabled",
            },
            connectionProperties: {
              pairingState: "paired",
              tunnelState: "connected",
              transportType: "localNetwork",
            },
          },
          {
            identifier: "959CCA2F-079D-5F38-8BA0-229332916841",
            hardwareProperties: {
              udid: VISION_PRO_UDID,
              platform: "visionOS",
              deviceType: "realityDevice",
              reality: "physical",
            },
            deviceProperties: {
              name: "Michael’s Apple Vision Pro",
              bootState: "booted",
              developerModeStatus: "enabled",
            },
            connectionProperties: {
              pairingState: "paired",
              tunnelState: "disconnected",
              transportType: "localNetwork",
            },
          },
          {
            identifier: "7F0397A3-9CFD-528F-AC97-18B1A2D207E8",
            hardwareProperties: {
              udid: IPHONE_UDID,
              platform: "iOS",
              deviceType: "iPhone",
              reality: "physical",
            },
            deviceProperties: {
              name: "Michael’s iPhone",
              developerModeStatus: "enabled",
            },
            connectionProperties: {
              pairingState: "paired",
              tunnelState: "unavailable",
              lastConnectionDate: "2026-12-03T10:00:00.000Z",
            },
          },
        ],
      },
    };

    const parsed = parseDevicectlDevicesJson(sample);
    expect(parsed.get(IPAD_UDID)?.reachable).toBe(true);
    expect(parsed.get(VISION_PRO_UDID)?.reachable).toBe(true);
    expect(parsed.get(IPHONE_UDID)?.reachable).toBe(false);
    expect(parsed.get(IPHONE_UDID)?.lastConnectionDate).toBe("2026-12-03T10:00:00.000Z");

    const app = parseDevicectlAppsJson(
      {
        result: {
          apps: [
            {
              bundleIdentifier: "xyz.pisspoursoftware.harness.t3",
              name: "T3 Code",
              version: "2.3.0",
              bundleVersion: "42",
            },
          ],
        },
      },
      "xyz.pisspoursoftware.harness.t3",
    );
    expect(app).toMatchObject({ version: "2.3.0", bundleVersion: "42" });
    expect(
      parseDevicectlAppsJson({ result: { apps: [] } }, "xyz.pisspoursoftware.harness.t3"),
    ).toBeNull();
  });
});

describe("isProfileCoveringDevices", () => {
  const nowMs = Date.parse("2026-12-04T12:00:00Z");
  const baseProfile = {
    UUID: "4b1a5a16-71e3-4849-8726-dabb5bd53728",
    Name: "T3 Code Custom Dev app 2026-12-04",
    TeamIdentifier: [APPLE_SIGNING_CONFIG.teamId],
    Entitlements: {
      "application-identifier": `${APPLE_SIGNING_CONFIG.teamId}.${APPLE_SIGNING_CONFIG.bundleId}`,
    },
    ExpirationDate: "2027-12-04T17:10:41Z",
    ProvisionedDevices: [IPHONE_UDID, IPAD_UDID, VISION_PRO_UDID],
  };

  it("accepts profiles covering iPhone, iPad, and Vision Pro and rejects missing Vision Pro or expiring profiles", () => {
    const parsedXml = parseProvisioningProfilePlistXml(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CreationDate</key><date>2026-12-04T17:10:41Z</date>
  <key>DeveloperCertificates</key><array><data>AAAA</data></array>
  <key>Entitlements</key><dict>
    <key>application-identifier</key><string>${APPLE_SIGNING_CONFIG.teamId}.${APPLE_SIGNING_CONFIG.bundleId}</string>
  </dict>
  <key>ExpirationDate</key><date>2027-12-04T17:10:41Z</date>
  <key>IsXcodeManaged</key><false/>
  <key>Name</key><string>T3 Code Custom Dev app 2026-12-04</string>
  <key>Platform</key><array><string>iOS</string><string>xrOS</string><string>visionOS</string></array>
  <key>ProvisionedDevices</key><array>
    <string>${IPHONE_UDID}</string>
    <string>${IPAD_UDID}</string>
    <string>${VISION_PRO_UDID}</string>
  </array>
  <key>TeamIdentifier</key><array><string>${APPLE_SIGNING_CONFIG.teamId}</string></array>
  <key>UUID</key><string>4b1a5a16-71e3-4849-8726-dabb5bd53728</string>
</dict></plist>`);
    expect(parsedXml).not.toBeNull();
    const okFromXml = isProfileCoveringDevices(parsedXml, {
      teamId: APPLE_SIGNING_CONFIG.teamId,
      appId: APPLE_SIGNING_CONFIG.bundleId,
      requiredUdids: [IPHONE_UDID, IPAD_UDID, VISION_PRO_UDID],
      nowMs,
    });
    expect(okFromXml.ok).toBe(true);

    const ok = isProfileCoveringDevices(baseProfile, {
      teamId: APPLE_SIGNING_CONFIG.teamId,
      appId: APPLE_SIGNING_CONFIG.bundleId,
      requiredUdids: [IPHONE_UDID, IPAD_UDID, VISION_PRO_UDID],
      nowMs,
    });
    expect(ok.ok).toBe(true);

    const missingVp = isProfileCoveringDevices(
      { ...baseProfile, ProvisionedDevices: [IPHONE_UDID, IPAD_UDID] },
      {
        teamId: APPLE_SIGNING_CONFIG.teamId,
        appId: APPLE_SIGNING_CONFIG.bundleId,
        requiredUdids: [IPHONE_UDID, IPAD_UDID, VISION_PRO_UDID],
        nowMs,
      },
    );
    expect(missingVp.ok).toBe(false);
    expect(missingVp.missingUdids).toEqual([VISION_PRO_UDID]);

    const expiringSoon = isProfileCoveringDevices(
      { ...baseProfile, ExpirationDate: "2026-12-06T00:00:00Z" },
      {
        teamId: APPLE_SIGNING_CONFIG.teamId,
        appId: APPLE_SIGNING_CONFIG.bundleId,
        requiredUdids: [IPHONE_UDID, IPAD_UDID, VISION_PRO_UDID],
        nowMs,
      },
    );
    expect(expiringSoon.ok).toBe(false);
    expect(expiringSoon.reason).toBe("expired-or-expiring-soon");
  });
});

describe("patchPbxprojSigningProfiles & stampPlistBundleVersion", () => {
  it("updates existing and freshly prebuilt XCBuildConfiguration blocks per bundle ID", () => {
    const pbxproj = `
\t\tAAA /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tCODE_SIGN_STYLE = Manual;
\t\t\t\tDEVELOPMENT_TEAM = 4EC72DECN9;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = xyz.pisspoursoftware.harness.t3;
\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "T3 Code Custom Dev app 2026-11-27";
\t\t\t};
\t\t\tname = Release;
\t\t};
\t\tBBB /* Release */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "xyz.pisspoursoftware.harness.t3.widgets";
\t\t\t};
\t\t\tname = Release;
\t\t};
`;
    const patched = patchPbxprojSigningProfiles(
      pbxproj,
      {
        "xyz.pisspoursoftware.harness.t3": "T3 Code Custom Dev app 2026-12-04",
        "xyz.pisspoursoftware.harness.t3.widgets": "T3 Code Custom Dev widgets 2026-12-04",
      },
      { teamId: "4EC72DECN9" },
    );
    expect(patched.updatedBlocks).toBe(2);
    expect(patched.text).toContain(
      'PROVISIONING_PROFILE_SPECIFIER = "T3 Code Custom Dev app 2026-12-04";',
    );
    expect(patched.text).toContain(
      'PROVISIONING_PROFILE_SPECIFIER = "T3 Code Custom Dev widgets 2026-12-04";',
    );
    expect(patched.text).not.toContain("2026-11-27");
    expect(patched.text).not.toContain("CODE_SIGN_STYLE = Automatic;");
  });

  it("stamps CFBundleVersion cleanly without touching other plist keys or Xcode placeholders", () => {
    const plist = `<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>2.3.0</string>\n\t<key>CFBundleVersion</key>\n\t<string>1</string>\n</dict>`;
    const stamped = stampPlistBundleVersion(plist, 7);
    expect(stamped.changed).toBe(true);
    expect(stamped.text).toContain("<key>CFBundleVersion</key>\n\t<string>7</string>");
    expect(stamped.text).toContain("<string>2.3.0</string>");
    expect(stampPlistBundleVersion(stamped.text, 7).changed).toBe(false);

    const placeholderPlist = `<dict>\n\t<key>CFBundleVersion</key>\n\t<string>$(CURRENT_PROJECT_VERSION)</string>\n</dict>`;
    const preserved = stampPlistBundleVersion(placeholderPlist, 7);
    expect(preserved.changed).toBe(false);
    expect(preserved.text).toBe(placeholderPlist);
  });
});

describe("busy deferrals", () => {
  it("exits 2 for a busy phone or M5, names the command for each, and exits 1 only for a failure", () => {
    const installed = { id: "laptop", status: "installed" };
    const phone = resolveDeployExit([installed, { id: "iphone", status: "pending-busy" }]);
    expect(phone.exitCode).toBe(2);
    expect(phone.hint).toContain("install:fleet:sync");
    expect(phone.hint).not.toContain("--swap-m5");

    const m5 = resolveDeployExit([installed, { id: "m5", status: "pending-busy" }]);
    expect(m5.exitCode).toBe(2);
    expect(m5.hint).toContain("node scripts/install-fleet.mjs --sync --swap-m5");
    expect(m5.hint).not.toContain("install:fleet:sync");

    const rows = [{ id: "iphone", status: "pending-busy" }];
    expect(resolveDeployExit(rows, { allowPending: true }).exitCode).toBe(0);
    expect(resolveDeployExit([...rows, { id: "ipad", status: "failed" }]).exitCode).toBe(1);
    expect(resolveDeployExit([installed]).exitCode).toBe(0);
  });

  it("reports a deferral once until it changes and forgets it after the install", () => {
    const deferral = {
      status: "pending-busy",
      pendingBuildId: "b2",
      busySignal: "server-presence",
      busyPhase: "recording",
      detail: "3s ago",
    };
    expect(isSameBusyDeferral(deferral, { ...deferral, detail: "9s ago" })).toBe(true);
    expect(isSameBusyDeferral(deferral, { ...deferral, busyPhase: "transcribing" })).toBe(false);
    expect(isSameBusyDeferral(deferral, { ...deferral, pendingBuildId: "b3" })).toBe(false);
    expect(isSameBusyDeferral({ status: "pending-offline" }, deferral)).toBe(false);
    expect(withoutPendingFields({ ...deferral, status: "installed" })).toEqual({
      status: "installed",
      detail: "3s ago",
    });
  });
});

describe("evaluateFleetSyncPlan & buildFleetWatchLaunchAgentPlist", () => {
  it("fast-paths when all non-M5 devices match desiredBuildId and queues pending-offline devices", () => {
    const ids = ["m5", "oldmini", "laptop", "work-macbook", "iphone", "ipad", "vision-pro"];
    const synced = evaluateFleetSyncPlan(
      {
        desiredBuildId: "b1",
        devices: {
          m5: { status: "installed", installedBuildId: "b1" },
          oldmini: { status: "installed", installedBuildId: "b1" },
          laptop: { status: "installed", installedBuildId: "b1" },
          "work-macbook": { status: "installed", installedBuildId: "b1" },
          iphone: { status: "installed", installedBuildId: "b1" },
          ipad: { status: "installed", installedBuildId: "b1" },
          "vision-pro": { status: "installed", installedBuildId: "b1" },
        },
      },
      ids,
    );
    expect(synced.needsWork).toBe(false);
    expect(synced.pendingIds).toEqual([]);

    const pending = evaluateFleetSyncPlan(
      {
        desiredBuildId: "b2",
        devices: {
          m5: { status: "installed", installedBuildId: "b2" },
          oldmini: { status: "installed", installedBuildId: "b2" },
          laptop: { status: "installed", installedBuildId: "b2" },
          "work-macbook": { status: "pending-offline", installedBuildId: null },
          iphone: { status: "installed", installedBuildId: "b2" },
          ipad: { status: "installed", installedBuildId: "b1" },
          "vision-pro": { status: "pending-offline", installedBuildId: null },
        },
      },
      ids,
    );
    expect(pending.needsWork).toBe(true);
    expect(pending.pendingIds).toEqual(["work-macbook", "ipad", "vision-pro"]);

    const pendingWithM5Swap = evaluateFleetSyncPlan(
      {
        desiredBuildId: "b3",
        artifacts: {
          macos: { path: "/Users/blackflag/.t3-custom/fleet/latest/macos/T3 Code (Custom).app" },
        },
        devices: {
          m5: {
            status: "pending-swap",
            installedBuildId: "b2",
            pendingBuildId: "b3",
            stagedAppPath: "/Users/blackflag/.t3-custom/fleet/latest/macos/T3 Code (Custom).app",
          },
          oldmini: { status: "installed", installedBuildId: "b3" },
          laptop: { status: "installed", installedBuildId: "b3" },
          "work-macbook": { status: "installed", installedBuildId: "b3" },
          iphone: { status: "installed", installedBuildId: "b3" },
          ipad: { status: "pending-offline", installedBuildId: "b2" },
          "vision-pro": { status: "installed", installedBuildId: "b3" },
        },
      },
      ids,
    );
    expect(pendingWithM5Swap.needsWork).toBe(true);
    // M5 must always be queued strictly LAST so its restart never interrupts other pending syncs.
    expect(pendingWithM5Swap.pendingIds).toEqual(["ipad", "m5"]);

    const pendingBusyPlan = evaluateFleetSyncPlan(
      {
        desiredBuildId: "b4",
        artifacts: {
          macos: { path: "/Users/blackflag/.t3-custom/fleet/latest/macos/T3 Code (Custom).app" },
        },
        devices: {
          m5: {
            status: "pending-busy",
            installedBuildId: "b3",
            pendingBuildId: "b4",
            stagedAppPath: "/Users/blackflag/.t3-custom/fleet/latest/macos/T3 Code (Custom).app",
          },
          oldmini: { status: "installed", installedBuildId: "b4" },
          laptop: { status: "pending-busy", installedBuildId: "b3", pendingBuildId: "b4" },
          "work-macbook": { status: "installed", installedBuildId: "b4" },
          iphone: { status: "pending-busy", installedBuildId: "b3", pendingBuildId: "b4" },
          ipad: { status: "installed", installedBuildId: "b4" },
          "vision-pro": { status: "installed", installedBuildId: "b4" },
        },
      },
      ids,
    );
    expect(pendingBusyPlan.needsWork).toBe(true);
    expect(pendingBusyPlan.pendingIds).toEqual(["laptop", "iphone", "m5"]);
    expect(isPendingFleetStatus("pending-busy")).toBe(true);
    expect(isPendingFleetStatus("pending-offline")).toBe(true);
    expect(isPendingFleetStatus("installed")).toBe(false);
  });

  it("generates a StartInterval LaunchAgent without KeepAlive and rejects ephemeral fnm paths", () => {
    const plist = buildFleetWatchLaunchAgentPlist({
      nodePath: "/opt/homebrew/bin/node",
      scriptPath: "/Users/blackflag/Development/t3code/scripts/install-fleet.mjs",
      repoRoot: "/Users/blackflag/Development/t3code",
      logPath: "/Users/blackflag/Library/Logs/T3Code/fleet-watch.log",
      homeDir: "/Users/blackflag",
    });
    expect(plist).toContain("<key>StartInterval</key>");
    expect(plist).toContain("<integer>60</integer>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).toContain("<string>--sync</string>");

    expect(() =>
      buildFleetWatchLaunchAgentPlist({
        nodePath: "/Users/blackflag/.local/state/fnm_multishells/12345/bin/node",
        scriptPath: "/Users/blackflag/Development/t3code/scripts/install-fleet.mjs",
        repoRoot: "/Users/blackflag/Development/t3code",
        logPath: "/Users/blackflag/Library/Logs/T3Code/fleet-watch.log",
      }),
    ).toThrow(/fnm_multishells/);

    const table = formatFleetSummaryTable([
      {
        label: "This M5",
        target: "/Applications/T3 Code (Custom).app",
        status: "installed",
        build: "abc",
        detail: "ok",
      },
    ]);
    expect(table).toContain("This M5");
    expect(table).toContain("installed");
  });

  it("reports only installed devices with clean labels and hostnames in installed-devices manifest", () => {
    const manifest = buildInstalledDevicesManifest(
      createFleetDevices({}),
      {
        devices: {
          m5: {
            status: "pending-swap",
            installedBuildId: "b1",
            updatedAt: "2026-12-28T20:26:33.232Z",
          },
          oldmini: {
            status: "installed",
            installedBuildId: "b2",
            target: "oldmini",
            hostname: "servers-Mac-mini.local",
            updatedAt: "2026-12-28T20:26:58.164Z",
            detail: "deployed to servers-Mac-mini.local & restarted",
          },
          laptop: {
            status: "installed",
            installedBuildId: "b2",
            target: "laptop-self",
            hostname: "laptop.local",
            updatedAt: "2026-12-28T20:27:20.795Z",
          },
          "work-macbook": {
            status: "pending-offline",
            detail: "SSH unreachable (work, work-tunnel)",
          },
          iphone: {
            status: "installed",
            installedBuildId: "b2",
            updatedAt: "2026-12-28T20:27:41.286Z",
          },
          ipad: {
            status: "installed",
            installedBuildId: "b2",
            updatedAt: "2026-12-28T20:27:49.001Z",
          },
          "vision-pro": {
            status: "pending-offline",
            installedBuildId: "b0",
            updatedAt: "2026-12-09T06:27:30.738Z",
          },
        },
      },
      {
        localHostName: "blackflags-Mac-Mini.local",
        nowIso: "2026-12-28T22:00:00.000Z",
      },
    );

    expect(manifest.version).toBe(1);
    expect(
      manifest.devices.map((d) => ({ id: d.id, label: d.label, platform: d.platform })),
    ).toEqual([
      { id: "m5", label: "M5 Mac mini", platform: "macos" },
      { id: "oldmini", label: "Old Mac mini", platform: "macos" },
      { id: "laptop", label: "MacBook Pro", platform: "macos" },
      { id: "iphone", label: "iPhone", platform: "ios" },
      { id: "ipad", label: "iPad", platform: "ipados" },
      { id: "vision-pro", label: "Apple Vision Pro", platform: "visionos" },
    ]);
    expect(manifest.devices.find((d) => d.id === "laptop")?.hostnames).toContain("laptop.local");
    expect(manifest.devices.find((d) => d.id === "m5")?.hostnames).toContain(
      "blackflags-Mac-Mini.local",
    );
  });
});
