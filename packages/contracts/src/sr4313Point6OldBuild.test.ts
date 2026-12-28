// Point 6 verification: decode real payloads using commit 0f9f3695ab4's contracts
// loaded from a sibling git worktree `../old-0f9f3695ab4`.
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { describe, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as GateSettings from "./settings.ts";

const oldContractsDir = NodePath.resolve(
  import.meta.dirname,
  "../../../../old-0f9f3695ab4/packages/contracts/src",
);

describe("Point 6 — 0f9f3695ab4 old contracts decoding", () => {
  it("decodes (a) stored interactionMode 'gold-standard' and (b) ServerSettings with goldStandardEnabled", async () => {
    if (!NodeFs.existsSync(oldContractsDir)) {
      throw new Error(`Missing sibling worktree at ${oldContractsDir}`);
    }

    const oldProviderPolicy = await import(NodePath.join(oldContractsDir, "providerPolicy.ts"));
    const oldOrchestrationV2 = await import(NodePath.join(oldContractsDir, "orchestrationV2.ts"));
    const oldScheduledTask = await import(NodePath.join(oldContractsDir, "scheduledTask.ts"));
    const oldSettings = await import(NodePath.join(oldContractsDir, "settings.ts"));

    const results: Record<string, unknown> = {};

    // (a1) ProviderInteractionMode("gold-standard")
    const modeExit = Schema.decodeUnknownExit(oldProviderPolicy.ProviderInteractionMode)(
      "gold-standard",
    );
    results["(a1) ProviderInteractionMode('gold-standard')"] = Exit.isSuccess(modeExit)
      ? { ok: true, value: modeExit.value }
      : { ok: false, error: String(modeExit.cause) };

    // (a2) OrchestrationV2AppThread (JSON codec) with interactionMode: "default" (control) vs "gold-standard"
    const appThreadJson = Schema.toCodecJson(oldOrchestrationV2.OrchestrationV2AppThread);
    const now = "2026-12-27T21:00:00.000Z";
    const sampleAppThread = {
      createdBy: "user",
      creationSource: "web",
      id: "thread:old-decode-test",
      projectId: "project:old-decode-test",
      title: "Stored gold thread",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "gold-standard",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: "thread:old-decode-test",
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const appThreadCtrlExit = Schema.decodeUnknownExit(appThreadJson)({
      ...sampleAppThread,
      interactionMode: "default",
    });
    results["(a2-ctrl) OrchestrationV2AppThread(interactionMode='default')"] = Exit.isSuccess(
      appThreadCtrlExit,
    )
      ? { ok: true, interactionMode: appThreadCtrlExit.value.interactionMode }
      : { ok: false, error: String(appThreadCtrlExit.cause) };

    const appThreadExit = Schema.decodeUnknownExit(appThreadJson)(sampleAppThread);
    results["(a2) OrchestrationV2AppThread(interactionMode='gold-standard')"] = Exit.isSuccess(
      appThreadExit,
    )
      ? { ok: true, interactionMode: appThreadExit.value.interactionMode }
      : { ok: false, error: String(appThreadExit.cause) };

    // (a3) OrchestrationV2ThreadShell (JSON codec) with interactionMode: "default" (control) vs "gold-standard"
    const shellJson = Schema.toCodecJson(oldOrchestrationV2.OrchestrationV2ThreadShell);
    const sampleShell = {
      createdBy: "user",
      creationSource: "web",
      id: "thread:old-decode-test",
      projectId: "project:old-decode-test",
      title: "Stored gold thread",
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "gold-standard",
      branch: null,
      worktreePath: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: "thread:old-decode-test",
      },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    };
    const shellCtrlExit = Schema.decodeUnknownExit(shellJson)({
      ...sampleShell,
      interactionMode: "default",
    });
    results["(a3-ctrl) OrchestrationV2ThreadShell(interactionMode='default')"] = Exit.isSuccess(
      shellCtrlExit,
    )
      ? { ok: true, interactionMode: shellCtrlExit.value.interactionMode }
      : { ok: false, error: String(shellCtrlExit.cause) };

    const shellExit = Schema.decodeUnknownExit(shellJson)(sampleShell);
    results["(a3) OrchestrationV2ThreadShell(interactionMode='gold-standard')"] = Exit.isSuccess(
      shellExit,
    )
      ? { ok: true, interactionMode: shellExit.value.interactionMode }
      : { ok: false, error: String(shellExit.cause) };

    // (a4) ScheduledTask with interactionMode: "gold-standard"
    const sampleTask = {
      id: "task:old-decode-test",
      title: "Stored gold task",
      prompt: "Do work",
      enabled: true,
      schedule: { type: "interval", everyMs: 60_000 },
      projectId: "project:old-decode-test",
      threadId: null,
      threadMode: "new_thread",
      sendMode: "queue",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "gold-standard",
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    };
    const taskCtrlExit = Schema.decodeUnknownExit(oldScheduledTask.ScheduledTask)({
      ...sampleTask,
      interactionMode: "default",
    });
    results["(a4-ctrl) ScheduledTask(interactionMode='default')"] = Exit.isSuccess(taskCtrlExit)
      ? { ok: true, interactionMode: taskCtrlExit.value.interactionMode }
      : { ok: false, error: String(taskCtrlExit.cause) };

    const taskExit = Schema.decodeUnknownExit(oldScheduledTask.ScheduledTask)(sampleTask);
    results["(a4) ScheduledTask(interactionMode='gold-standard')"] = Exit.isSuccess(taskExit)
      ? { ok: true, interactionMode: taskExit.value.interactionMode }
      : { ok: false, error: String(taskExit.cause) };

    // (b1) ServerSettings with { goldStandardEnabled: false } and { goldStandardEnabled: true }
    const settingsFalseExit = Schema.decodeUnknownExit(oldSettings.ServerSettings)({
      goldStandardEnabled: false,
    });
    results["(b1) ServerSettings({ goldStandardEnabled: false })"] = Exit.isSuccess(
      settingsFalseExit,
    )
      ? {
          ok: true,
          hasGoldKey: "goldStandardEnabled" in (settingsFalseExit.value as Record<string, unknown>),
        }
      : { ok: false, error: String(settingsFalseExit.cause) };

    const settingsTrueExit = Schema.decodeUnknownExit(oldSettings.ServerSettings)({
      goldStandardEnabled: true,
    });
    results["(b2) ServerSettings({ goldStandardEnabled: true })"] = Exit.isSuccess(settingsTrueExit)
      ? {
          ok: true,
          hasGoldKey: "goldStandardEnabled" in (settingsTrueExit.value as Record<string, unknown>),
        }
      : { ok: false, error: String(settingsTrueExit.cause) };

    // (b3) ServerSettingsFullWire and ServerSettingsUpdateResult (full + sparse wire)
    const fullWireExit = Schema.decodeUnknownExit(oldSettings.ServerSettingsFullWire)({
      goldStandardEnabled: false,
    });
    results["(b3) ServerSettingsFullWire({ goldStandardEnabled: false })"] = Exit.isSuccess(
      fullWireExit,
    )
      ? {
          ok: true,
          hasGoldKey: "goldStandardEnabled" in (fullWireExit.value as Record<string, unknown>),
        }
      : { ok: false, error: String(fullWireExit.cause) };

    const sparseWireExit = Schema.decodeUnknownExit(oldSettings.ServerSettingsUpdateResult)({
      _tag: "SparseServerSettings",
      settings: { goldStandardEnabled: true },
    });
    results["(b4) ServerSettingsUpdateResult(Sparse, goldStandardEnabled: true)"] = Exit.isSuccess(
      sparseWireExit,
    )
      ? {
          ok: true,
          hasGoldKey: "goldStandardEnabled" in (sparseWireExit.value as Record<string, unknown>),
        }
      : { ok: false, error: String(sparseWireExit.cause) };

    // (b5) Real GATE-encoded full settings JSON (with goldStandardEnabled: false and true)
    const gateEncodedOff = Schema.encodeSync(GateSettings.ServerSettings)(
      GateSettings.DEFAULT_SERVER_SETTINGS,
    );
    const gateOffExit = Schema.decodeUnknownExit(oldSettings.ServerSettings)(gateEncodedOff);
    results["(b5) Old ServerSettings decoding full GATE DEFAULT_SERVER_SETTINGS"] = Exit.isSuccess(
      gateOffExit,
    )
      ? {
          ok: true,
          hasGoldKey: "goldStandardEnabled" in (gateOffExit.value as Record<string, unknown>),
        }
      : { ok: false, error: String(gateOffExit.cause) };

    const gateEncodedOn = Schema.encodeSync(GateSettings.ServerSettings)({
      ...GateSettings.DEFAULT_SERVER_SETTINGS,
      goldStandardEnabled: true,
    });
    const gateOnExit = Schema.decodeUnknownExit(oldSettings.ServerSettings)(gateEncodedOn);
    results["(b6) Old ServerSettings decoding full GATE settings(goldStandardEnabled=true)"] =
      Exit.isSuccess(gateOnExit)
        ? {
            ok: true,
            hasGoldKey: "goldStandardEnabled" in (gateOnExit.value as Record<string, unknown>),
          }
        : { ok: false, error: String(gateOnExit.cause) };

    process.stderr.write(
      `POINT6_RESULTS_BEGIN\n${JSON.stringify(results, null, 2)}\nPOINT6_RESULTS_END\n`,
    );
  });
});
