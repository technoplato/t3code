// oxlint-disable effecttsgo/node-builtin-import -- reads the layout script and the widget patch from disk
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const read = (path: string) =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, path), "utf8");

/**
 * iOS draws the Live Activity from AgentActivityCard.swift (in the expo-widgets patch), a copy of
 * AgentActivity.tsx that skips the script. When this fails: make the same change in the Swift file,
 * then put the new hash here.
 */
const DRAWN_BY_SWIFT = "e69c81f888e78b14a28fe378b7e49320907888abc74921efc4b9fb9b1d594c7f";

describe("the Live Activity's Swift copy", () => {
  it("was made from the layout script as it is now", () => {
    const hash = NodeCrypto.createHash("sha256").update(read("AgentActivity.tsx")).digest("hex");
    expect(hash).toBe(DRAWN_BY_SWIFT);
  });

  it("is what the widget draws, with the script as the way out", () => {
    const patch = read("../../../../patches/expo-widgets@58.0.29.patch");
    expect(patch).toContain("+++ b/ios/Widgets/AgentActivityCard.swift");
    expect(patch).toContain("+    if let state = AgentActivityState.read(");
    expect(patch).toContain("+      ScriptedLiveActivityBannerView(context: context)");
  });
});
