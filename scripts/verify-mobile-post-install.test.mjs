import { describe, expect, it } from "vite-plus/test";

import {
  evaluateBundleKeychainContinuity,
  evaluateInstalledDevice,
  parseEntitlementsXml,
} from "./verify-mobile-post-install.mjs";

describe("verify-mobile-post-install", () => {
  it("parses signed entitlements XML including keychain-access-groups", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>application-identifier</key><string>4EC72DECN9.xyz.pisspoursoftware.harness.t3</string>
  <key>com.apple.developer.team-identifier</key><string>4EC72DECN9</string>
  <key>keychain-access-groups</key>
  <array>
    <string>4EC72DECN9.xyz.pisspoursoftware.harness.t3</string>
    <string>4EC72DECN9.com.t3tools.t3code</string>
  </array>
</dict></plist>`;

    expect(parseEntitlementsXml(xml)).toEqual({
      applicationIdentifier: "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
      teamIdentifier: "4EC72DECN9",
      keychainAccessGroups: [
        "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
        "4EC72DECN9.com.t3tools.t3code",
      ],
      applicationGroups: [],
    });
  });

  it("rejects Build 63 regression where legacy com.t3tools.t3code keychain group was dropped", () => {
    const build63 = {
      applicationIdentifier: "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
      teamIdentifier: "4EC72DECN9",
      keychainAccessGroups: ["4EC72DECN9.xyz.pisspoursoftware.harness.t3"],
      applicationGroups: [],
    };
    const result = evaluateBundleKeychainContinuity({ currentEntitlements: build63 });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("4EC72DECN9.com.t3tools.t3code"))).toBe(true);
  });

  it("passes when primary own bundle group is first and legacy group is retained", () => {
    const fixed = {
      applicationIdentifier: "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
      teamIdentifier: "4EC72DECN9",
      keychainAccessGroups: [
        "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
        "4EC72DECN9.com.t3tools.t3code",
      ],
      applicationGroups: [],
    };
    const result = evaluateBundleKeychainContinuity({
      currentEntitlements: fixed,
      previousEntitlements: {
        applicationIdentifier: "4EC72DECN9.xyz.pisspoursoftware.harness.t3",
        teamIdentifier: "4EC72DECN9",
        keychainAccessGroups: ["4EC72DECN9.com.t3tools.t3code"],
        applicationGroups: [],
      },
    });
    expect(result).toEqual({ ok: true, errors: [] });
  });

  it("passes a phone whose install was put off and still fails one that should have the build", () => {
    const evaluate = (fleetStatus, bundleVersion) =>
      evaluateInstalledDevice({
        device: { id: "iphone", bundleId: "xyz.pisspoursoftware.harness.t3" },
        installed: { version: "2.3.0", bundleVersion },
        expectedBuildVersion: "91",
        fleetStatus,
        activeSessionCount: 1,
      });
    expect(evaluate("pending-busy", "90")).toMatchObject({ ok: true });
    expect(evaluate("pending-offline", "90")).toMatchObject({ ok: true });
    expect(evaluate("installed", "90")).toMatchObject({ ok: false });
    expect(evaluate(undefined, "90")).toMatchObject({ ok: false });
    expect(evaluate("installed", "91")).toMatchObject({ ok: true });
  });
});
