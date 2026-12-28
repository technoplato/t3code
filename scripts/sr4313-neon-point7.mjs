#!/usr/bin/env node
// Point 7 verification: take each gate out of GATE one at a time, run the builder's test for it,
// verify whether it goes RED (fails) or stays GREEN (unguarded), then restore the file.
import * as cp from "node:child_process";
import * as fs from "node:fs";

const GATES = [
  {
    id: "G01-settings-default",
    file: "packages/contracts/src/settings.ts",
    find: "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
    replace: "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G02-client-patch-omit",
    file: "packages/contracts/src/settings.ts",
    find: '    "goldStandardEnabled",\n',
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G03-gold-service-init",
    file: "apps/server/src/goldStandard/GoldStandardService.ts",
    find: '    init: Effect.fn("GoldStandardService.init")(function* (scope, input) {\n      yield* requireGoldStandardEnabled;',
    replace: '    init: Effect.fn("GoldStandardService.init")(function* (scope, input) {',
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G04-gold-service-getForThread",
    file: "apps/server/src/goldStandard/GoldStandardService.ts",
    find: '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }',
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G05-mcp-toolkit-registration",
    file: "apps/server/src/mcp/McpHttpServer.ts",
    find: `const layerGoldStandardToolkit = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const enabled = Option.isSome(settings)
      ? yield* settings.value.getSettings.pipe(
          Effect.map((current) => current.goldStandardEnabled === true),
          Effect.orElseSucceed(() => false),
        )
      : false;
    return enabled
      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)
      : Layer.empty;
  }),
);`,
    replace: `const layerGoldStandardToolkit = toolkitRegistration(
  GoldStandardToolkit,
  GoldStandardHandlers.layer,
);`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/provider/AgentContextBudget.test.ts", "-t", "registers zero Gold Standard MCP tools"],
  },
  {
    id: "G06-mcp-auth-interactionMode-downgrade",
    file: "apps/server/src/mcp/McpHttpServer.ts",
    find: `            Effect.map((shell) =>
              shell?.interactionMode === "gold-standard" && !goldStandard
                ? ("default" as const)
                : shell?.interactionMode,
            ),`,
    replace: `            Effect.map((shell) => shell?.interactionMode),`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts", "apps/server/src/provider/AgentContextBudget.test.ts"],
  },
  {
    id: "G07-mcp-goldStandardThreadsOnly",
    file: "apps/server/src/mcp/McpInvocationContext.ts",
    find: `  return (
    scope?.goldStandard === true &&
    scope?.thread !== undefined &&
    scope.interactionMode === "gold-standard"
  );`,
    replace: `  return scope?.thread !== undefined && scope.interactionMode === "gold-standard";`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts", "apps/server/src/provider/AgentContextBudget.test.ts"],
  },
  {
    id: "G08-mcp-gold-handler-guard",
    file: "apps/server/src/mcp/toolkits/goldStandard/handlers.ts",
    find: `      if (scope.goldStandard !== true) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: GOLD_STANDARD_DISABLED_NOTICE,
        });
      }`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts", "apps/server/src/provider/AgentContextBudget.test.ts"],
  },
  {
    id: "G09-orchestrator-thread-create",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    find: `    const goldStandardDowngraded =
      !settings.goldStandardEnabled && command.interactionMode === "gold-standard";
    const effectiveInteractionMode = goldStandardDowngraded ? "default" : command.interactionMode;`,
    replace: `    const goldStandardDowngraded = false;
    const effectiveInteractionMode = command.interactionMode;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G10-orchestrator-interaction-mode-set",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    find: `    if (
      command.type === "thread.interaction-mode.set" &&
      command.interactionMode === "gold-standard" &&
      !(yield* serverSettings.getSettings.pipe(Effect.orDie)).goldStandardEnabled
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: GOLD_STANDARD_DISABLED_NOTICE,
      });
    }`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G11-orchestrator-thread-fork",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    find: `    const targetThread: OrchestrationV2AppThread =
      !forkSettings.goldStandardEnabled && plannedTargetThread.interactionMode === "gold-standard"
        ? { ...plannedTargetThread, interactionMode: "default" }
        : plannedTargetThread;`,
    replace: `    const targetThread: OrchestrationV2AppThread = plannedTargetThread;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G12-orchestrator-dispatchMessage-downgrade",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    find: `    const dispatchGoldStandardEnabled =
      (yield* serverSettings.getSettings.pipe(Effect.orDie)).goldStandardEnabled === true;
    const goldStandardDowngraded =
      !dispatchGoldStandardEnabled &&
      (projection.thread.interactionMode === "gold-standard" ||
        options?.goldStandardDowngraded === true);
    if (!dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {`,
    replace: `    const dispatchGoldStandardEnabled = true;
    const goldStandardDowngraded = false;
    if (false && !dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G13-orchestrator-delegated-task",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    find: `        interactionMode:
          !delegateGoldEnabled && command.interactionMode === "gold-standard"
            ? "default"
            : command.interactionMode,`,
    replace: `        interactionMode: command.interactionMode,`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G14-runtime-policy",
    file: "apps/server/src/orchestration-v2/RuntimePolicy.ts",
    find: `        const effectiveInteractionMode =
          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled
            ? ("default" as const)
            : input.thread.interactionMode;`,
    replace: `        const effectiveInteractionMode = input.thread.interactionMode;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G15-provider-turn-start",
    file: "apps/server/src/orchestration-v2/ProviderTurnStartService.ts",
    find: `      const effectiveInteractionMode =
        projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled
          ? ("default" as const)
          : projection.thread.interactionMode;`,
    replace: `      const effectiveInteractionMode = projection.thread.interactionMode;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/runtimeLayer.test.ts", "-t", "#4313"],
  },
  {
    id: "G16-scheduled-task-upsert",
    file: "apps/server/src/scheduledTasks/ScheduledTaskService.ts",
    find: `      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {
        return yield* taskError(GOLD_STANDARD_DISABLED_NOTICE, { taskId: id });
      }`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/scheduledTasks/ScheduledTaskService.test.ts", "-t", "#4313"],
  },
  {
    id: "G17-scheduled-task-run",
    file: "apps/server/src/scheduledTasks/ScheduledTaskService.ts",
    find: `        const effectiveInteractionMode =
          active.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)
            ? ("default" as const)
            : active.interactionMode;`,
    replace: `        const effectiveInteractionMode = active.interactionMode;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/scheduledTasks/ScheduledTaskService.test.ts", "-t", "#4313"],
  },
  {
    id: "G18-thread-import",
    file: "apps/server/src/orchestration-v2/ThreadImportService.ts",
    find: `    const effectiveInteractionMode: ProviderInteractionMode =
      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)
        ? "default"
        : input.interactionMode;`,
    replace: `    const effectiveInteractionMode: ProviderInteractionMode = input.interactionMode;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/ThreadImportService.test.ts", "-t", "#4313"],
  },
  {
    id: "G19-legacy-v1-import",
    file: "apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts",
    find: `  if (value === "plan") return value;
  if (value === "gold-standard" && goldStandardEnabled) return value;`,
    replace: `  if (value === "plan" || value === "gold-standard") return value;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts", "-t", "#4313"],
  },
  {
    id: "G20-subagent-projection",
    file: "packages/provider-core/src/server/subagentProjection.ts",
    find: `    // Subagents never inherit top-level Gold Standard mode.
    interactionMode:
      input.parentThread.interactionMode === "gold-standard"
        ? "default"
        : input.parentThread.interactionMode,`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/orchestration-v2/SubagentProjection.test.ts", "-t", "#4313"],
  },
  {
    id: "G21-client-runtime-resolveGoldStandardPromptSubmission",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  if (!enabled) {
    return {
      kind: "send",
      text: input.text,
      interactionMode: sendMode,
      modeChanged: false,
    };
  }`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G22-client-runtime-buildGoldStandardStatusBadge",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  if (input.goldStandardEnabled !== true || input.runStatus === "off") {
    return HIDDEN_GOLD_STANDARD_BADGE;
  }`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts", "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"],
  },
  {
    id: "G23-gold-service-other-6-methods",
    file: "apps/server/src/goldStandard/GoldStandardService.ts",
    find: `    status: Effect.fn("GoldStandardService.status")(function* (scope, input) {
      yield* requireGoldStandardEnabled;`,
    replace: `    status: Effect.fn("GoldStandardService.status")(function* (scope, input) {`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G24-client-runtime-resolveUserSendInteractionMode",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE
    ? GOLD_STANDARD_INTERACTION_MODE
    : "default";`,
    replace: `  return mode === GOLD_STANDARD_INTERACTION_MODE ? GOLD_STANDARD_INTERACTION_MODE : "default";`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G25-client-runtime-isGoldStandardTurnUnproved",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  if (input.goldStandardEnabled !== true) return false;`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
  {
    id: "G26-client-runtime-toggleGoldStandardInteractionMode",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  if (!goldStandardEnabled) return "default";`,
    replace: "",
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts"],
  },
  {
    id: "G27-client-runtime-disabledFallbackNotice",
    file: "packages/client-runtime/src/interactionMode.ts",
    find: `  if (input.goldStandardEnabled === true) return null;
  return input.storedInteractionMode === GOLD_STANDARD_INTERACTION_MODE
    ? GOLD_STANDARD_DISABLED_NOTICE
    : null;`,
    replace: `  return null;`,
    testCmd: ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime/src/interactionMode.test.ts", "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"],
  },
];

const summary = [];
for (const gate of GATES) {
  const original = fs.readFileSync(gate.file, "utf8");
  if (!original.includes(gate.find)) {
    summary.push({ id: gate.id, file: gate.file, status: "PATCH_MISMATCH" });
    continue;
  }
  const mutated = original.replace(gate.find, gate.replace);
  fs.writeFileSync(gate.file, mutated, "utf8");
  try {
    const res = cp.spawnSync(gate.testCmd[0], gate.testCmd.slice(1), {
      encoding: "utf8",
      timeout: 180_000,
    });
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    const failLines = combined
      .split(/\r?\n/)
      .filter((l) => /FAIL|AssertionError|expected|×|✕|Error:/.test(l))
      .slice(0, 6);
    summary.push({
      id: gate.id,
      file: gate.file,
      exitCode: res.status,
      wentRed: res.status !== 0,
      sample: failLines,
    });
    console.log(
      `[POINT7] ${gate.id}: ${res.status !== 0 ? "RED (killed)" : "STILL GREEN (UNGUARDED!)"} exit=${res.status}`,
    );
  } finally {
    fs.writeFileSync(gate.file, original, "utf8");
  }
}

console.log("POINT7_SUMMARY_BEGIN");
console.log(JSON.stringify(summary, null, 2));
console.log("POINT7_SUMMARY_END");
