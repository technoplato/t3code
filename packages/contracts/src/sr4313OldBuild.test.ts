// Review probe (#4313, point 6): what the fleet's way-back build 0f9f3695ab4 does with
// (a) a stored thread whose interaction mode is "gold-standard" and
// (b) server settings that carry the new `goldStandardEnabled` field.
import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { OrchestrationV2AppThreadJson, OrchestrationV2ThreadShell } from "./orchestrationV2.ts";
import { ProviderInteractionMode } from "./providerPolicy.ts";
import { ServerSettings } from "./settings.ts";

const storedThread = (interactionMode: string) =>
  JSON.stringify({
    createdBy: "user",
    creationSource: "web",
    id: "thread:sr4313-old",
    projectId: "project:sr4313-old",
    title: "Saved while Gold Standard was on",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode,
    branch: null,
    worktreePath: "/tmp/sr4313",
    activeProviderThreadId: null,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread:sr4313-old" },
    forkedFrom: null,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  });

// The same decoder ProjectionStore.decodeThreadRow uses on this build.
const decodeStored = Schema.decodeUnknownExit(Schema.fromJsonString(OrchestrationV2AppThreadJson));

describe("sr4313 old build 0f9f3695ab4", () => {
  it("(a) control: a stored thread with mode default decodes", () => {
    const exit = decodeStored(storedThread("default"));
    console.log("SR4313 a-control:", Exit.isSuccess(exit) ? "DECODES" : `FAILS ${String(exit.cause)}`);
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("(a) a stored thread with mode gold-standard", () => {
    const exit = decodeStored(storedThread("gold-standard"));
    console.log(
      "SR4313 a-gold:",
      Exit.isSuccess(exit) ? "DECODES" : `FAILS ${String(exit.cause).slice(0, 600)}`,
    );
    const mode = Schema.decodeUnknownExit(ProviderInteractionMode)("gold-standard");
    console.log("SR4313 a-mode-literal:", Exit.isSuccess(mode) ? "DECODES" : "FAILS");
    const shellField = Schema.decodeUnknownExit(OrchestrationV2ThreadShell.fields.interactionMode)(
      "gold-standard",
    );
    console.log("SR4313 a-shell-field:", Exit.isSuccess(shellField) ? "DECODES" : "FAILS");
    // Recorded, not asserted either way: the log line is the finding.
    expect(Exit.isSuccess(exit) || Exit.isFailure(exit)).toBe(true);
  });

  it("(b) server settings that carry goldStandardEnabled", () => {
    for (const value of [true, false]) {
      const exit = Schema.decodeUnknownExit(ServerSettings)({ goldStandardEnabled: value });
      const kept =
        Exit.isSuccess(exit) && "goldStandardEnabled" in (exit.value as Record<string, unknown>);
      console.log(
        `SR4313 b-settings goldStandardEnabled=${value}:`,
        Exit.isSuccess(exit) ? `DECODES keyKept=${kept}` : `FAILS ${String(exit.cause).slice(0, 400)}`,
      );
      expect(Exit.isSuccess(exit) || Exit.isFailure(exit)).toBe(true);
    }
  });
});
