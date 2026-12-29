import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  GOLD_STANDARD_RPC_METHODS,
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { OrchestrationV2ThreadShellJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";

import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EXTRA_INTERACTION_MODES,
  effectiveThreadInteractionMode,
  hasExtraInteractionModes,
  isExtraInteractionMode,
  parseProviderInteractionMode,
  resolveInteractionModePromptSubmission,
  resolveUserSendInteractionMode,
  toggleExtraInteractionMode,
} from "./interactionMode.ts";
import { makeJsonRowReader } from "./platform/jsonRowReader.ts";
import { resumeThread } from "./state/resumeThread.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeThreadShellRow = Schema.encodeSync(OrchestrationV2ThreadShellJson);
const failureResult = AsyncResult.failure(Cause.fail(new Error("failed")));

describe("Stage 1 carbon5 client-runtime attacks", () => {
  it("offers zero extra modes and parses only default and plan", () => {
    assert.strictEqual(DEFAULT_PROVIDER_INTERACTION_MODE, "default");
    assert.deepStrictEqual(EXTRA_INTERACTION_MODES, []);
    assert.isFalse(hasExtraInteractionModes());

    for (const candidate of [
      GOLD_STANDARD_WIRE_MODE,
      "\u0067old-standard",
      "GOLD-STANDARD",
      "gold_standard",
      "future-mode",
      "",
      null,
      undefined,
      42,
    ]) {
      assert.isNull(parseProviderInteractionMode(candidate));
      assert.isFalse(isExtraInteractionMode(candidate as never));
    }
    assert.strictEqual(parseProviderInteractionMode("default"), "default");
    assert.strictEqual(parseProviderInteractionMode("plan"), "plan");
  });

  it("clamps unoffered thread modes and treats /gold variants as literal text in default mode", () => {
    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    assert.strictEqual(effectiveThreadInteractionMode(unoffered), "default");
    assert.strictEqual(effectiveThreadInteractionMode("future-mode" as never), "default");
    assert.strictEqual(effectiveThreadInteractionMode("plan"), "plan");
    assert.strictEqual(resolveUserSendInteractionMode(unoffered), "default");
    assert.strictEqual(toggleExtraInteractionMode("default"), "default");
    assert.strictEqual(toggleExtraInteractionMode(unoffered), "default");

    for (const submissionCase of [
      { text: GOLD_STANDARD_SLASH_COMMAND, currentMode: "default" as const, hasAtt: false },
      { text: `  ${GOLD_STANDARD_SLASH_COMMAND}  `, currentMode: unoffered, hasAtt: false },
      {
        text: `${GOLD_STANDARD_SLASH_COMMAND} verify this`,
        currentMode: "default" as const,
        hasAtt: false,
      },
      { text: GOLD_STANDARD_SLASH_COMMAND, currentMode: unoffered, hasAtt: true },
      { text: "ordinary follow-up", currentMode: unoffered, hasAtt: false },
    ]) {
      assert.deepStrictEqual(
        resolveInteractionModePromptSubmission({
          text: submissionCase.text,
          currentMode: submissionCase.currentMode,
          hasAttachmentsOrContext: submissionCase.hasAtt,
        }),
        {
          kind: "send",
          text: submissionCase.text,
          interactionMode: "default",
          modeChanged: false,
        },
      );
    }
  });

  it("resumeThread clamps an unoffered server thread mode to default before continuing", async () => {
    const calls: Array<{ readonly command: string; readonly input: unknown }> = [];
    const record =
      (command: string, fails = false) =>
      async (request: { readonly input: unknown }) => {
        calls.push({ command, input: request.input });
        return fails ? failureResult : AsyncResult.success(undefined);
      };

    const unoffered = GOLD_STANDARD_WIRE_MODE as never;
    const outcome = await resumeThread({
      thread: {
        environmentId: EnvironmentId.make("env:carbon5"),
        id: ThreadId.make("thread:carbon5-gold"),
        runtimeMode: "full-access",
        interactionMode: unoffered,
      },
      resumableRunId: RunId.make("run:carbon5-limited"),
      queueHeld: false,
      runtimeMode: "full-access",
      interactionMode: unoffered,
      modelSelection: null,
      messageId: MessageId.make("msg:carbon5-resume"),
      createdAt: "2026-12-28T00:00:00.000Z",
      setRuntimeMode: record("setRuntimeMode"),
      setInteractionMode: record("setInteractionMode"),
      startTurn: record("startTurn"),
      resumeQueue: record("resumeQueue"),
    });

    assert.strictEqual(outcome._tag, "Success");
    assert.deepStrictEqual(
      calls.map((entry) => entry.command),
      ["setInteractionMode", "startTurn"],
    );
    assert.deepStrictEqual(calls[0]?.input, {
      threadId: ThreadId.make("thread:carbon5-gold"),
      interactionMode: "default",
      createdAt: "2026-12-28T00:00:00.000Z",
    });
  });

  it("strips goldStandardEnabled from decoded ServerSettings and omits RPC methods", () => {
    const decoded = decodeServerSettings({
      [GOLD_STANDARD_SETTING_KEY]: true,
    });
    assert.isFalse(Object.hasOwn(decoded, GOLD_STANDARD_SETTING_KEY));
    const rpcKeys = [...WsRpcGroup.requests.keys(), ...Object.values(WS_METHODS)];
    assert.notInclude(rpcKeys, GOLD_STANDARD_RPC_METHODS.getForThread);
    assert.notInclude(rpcKeys, GOLD_STANDARD_RPC_METHODS.subscribeForThread);
  });

  it("fast-paths offered ProviderInteractionMode rows in makeJsonRowReader without falling back to the full row codec", () => {
    const now = DateTime.makeUnsafe("2026-12-28T12:00:00.000Z");
    const tid = ThreadId.make("thread:c5-fast-row");
    const codex = ProviderInstanceId.make("codex");
    const encodedRow = JSON.parse(
      JSON.stringify(
        encodeThreadShellRow({
          id: tid,
          projectId: ProjectId.make("proj:c5-fast"),
          title: "Fast row",
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: tid, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          latestRunId: null,
          activeRunId: null,
          status: "idle",
          pendingRuntimeRequest: null,
          latestVisibleMessage: null,
          latestUserMessageAt: now,
          activityRunStartedAt: null,
          activityRunStatus: null,
          hasActionableProposedPlan: false,
          itemCount: 0,
          visibleItemCount: 0,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: now,
          unsettledAt: null,
          lastVisitedAt: null,
          titleRegeneration: null,
          deletedAt: null,
        }),
      ),
    );
    const readRow = makeJsonRowReader(OrchestrationV2ThreadShellJson, {
      modelSelection: (val) => val,
    });
    assert.isDefined(
      readRow(encodedRow),
      "Expected makeJsonRowReader to fast-path OrchestrationV2ThreadShellJson with interactionMode='default'",
    );
  });
});
