#!/usr/bin/env python3
"""NEON3 Review #4313 Stage 1 gate mutation suite (scratch branch only).

Starts from all 57 gates in origin/scratch/sr4313-fable2-tools:.sr4313f2/mutate.py,
repairs those that moved on STAGE1 (noting each repair), records the 5 redundant masks
removed in favor of single-source store codecs, and adds every server & client gate
introduced or uncovered on STAGE1.

Runs a gate's focused tests first; if GREEN there, runs the full relevant builder suite
before declaring GREEN, so zero false GREENs occur while minimizing cloud time.
"""
import json
import os
import re
import subprocess
import sys

S = "apps/server/src/"
SWITCH = S + "goldStandard/GoldStandardSwitch.test.ts"
AUDIT = S + "goldStandard/GoldStandardRegistryAudit.test.ts"
REVIEW2 = S + "goldStandard/GoldStandardReview2Attacks.test.ts"
RUNTIME = S + "orchestration-v2/runtimeLayer.test.ts"
BUDGET = S + "provider/AgentContextBudget.test.ts"
SCHED = S + "scheduledTasks/ScheduledTaskService.test.ts"
IMPORT = S + "orchestration-v2/ThreadImportService.test.ts"
LEGACY = S + "orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts"
SUBAGENT = S + "orchestration-v2/SubagentProjection.test.ts"
SERVICE = S + "goldStandard/GoldStandardService.test.ts"
RUNNER = S + "goldStandard/GoldStandardRunner.test.ts"
PASS3 = S + "goldStandard/GoldStandardPass3Exploits.test.ts"
POLICY = S + "orchestration-v2/RuntimePolicy.test.ts"
PROVSWT = S + "orchestration-v2/ProviderSwitchService.test.ts"
MCPSCHED = S + "mcp/OrchestratorMcpService.schedules.test.ts"
PEERMCP = S + "peer/PeerMcpClient.test.ts"
PEERRELAY = S + "peer/PeerThreadRelay.test.ts"
REMOTEDEL = S + "peer/RemoteDelegation.test.ts"
HANDOFF = S + "peer/handoff/ThreadHandoff.test.ts"
AGENTIMP = S + "project/AgentSessionImporter.test.ts"
PROJSVC = S + "project/ProjectService.test.ts"
THEME = S + "cli/theme.test.ts"

CLIENT = "packages/client-runtime/src/interactionMode.test.ts"
RESUME = "packages/client-runtime/src/state/resumeThread.test.ts"
BANNER = "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"
NEWTHREAD = "apps/web/src/hooks/useHandleNewThread.test.ts"
MOBILE_FLOW = "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx"
MOBILE_PERMS = "apps/mobile/src/state/thread-task-permissions.test.ts"
MOBILE_OUTBOX = "apps/mobile/src/state/thread-outbox.test.ts"
MOBILE_DELIV = "apps/mobile/src/state/threadOutboxDelivery.test.ts"
MOBILE_SCHED = "apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.test.tsx"
NITRO_NEWCHAT = "apps/mobile-nitro/src/state/newChat.test.ts"
NITRO_THREADS = "apps/mobile-nitro/src/state/threads.logic.test.ts"
NITRO_OUTBOX = "apps/mobile-nitro/src/state/threadOutbox.logic.test.ts"

ALL_SERVER = [
    SWITCH, AUDIT, REVIEW2, RUNTIME, BUDGET, SCHED, IMPORT, LEGACY, SUBAGENT,
    SERVICE, RUNNER, PASS3, POLICY, PROVSWT, MCPSCHED, PEERMCP, PEERRELAY,
    REMOTEDEL, HANDOFF, AGENTIMP, PROJSVC, THEME,
]
ALL_CLIENTS = [
    CLIENT, RESUME, BANNER, NEWTHREAD, MOBILE_FLOW, MOBILE_PERMS, MOBILE_OUTBOX,
    MOBILE_DELIV, MOBILE_SCHED, NITRO_NEWCHAT, NITRO_THREADS, NITRO_OUTBOX,
    SWITCH, REVIEW2,
]

ORCH = S + "orchestration-v2/Orchestrator.ts"
PROJ = S + "orchestration-v2/ProjectionStore.ts"
EVSTORE = S + "persistence/OrchestrationEventStore.ts"
GSS = S + "goldStandard/GoldStandardService.ts"
GATE = S + "goldStandard/GoldStandardGate.ts"
SETTINGS = S + "serverSettings.ts"
MCPHTTP = S + "mcp/McpHttpServer.ts"
SCHEDS = S + "scheduledTasks/ScheduledTaskService.ts"
IM = "packages/client-runtime/src/interactionMode.ts"
CHATVIEW = "apps/web/src/components/ChatView.tsx"

SHIPS_LAYER = (
    'import * as GoldStandardGate from "./GoldStandardGate.ts";\n\n'
    "export const layerGoldStandardOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);\n"
)
SHIPS_ANSWER = (
    'import { isGoldStandardEnabledForSettings } from "./GoldStandardGate.ts";\n\n'
    "export const goldStandardOn = (settings: { readonly goldStandardEnabled: boolean }) =>\n"
    "  isGoldStandardEnabledForSettings(settings, true);\n"
)

# Removed redundant masks from fable2's 57-gate list (replaced by single-source store codecs on STAGE1):
# M06 (McpHttpServer.ts scope mask -> ProjectionStore.decodeThreadRow),
# M11 (Orchestrator.ts fork mask -> ProjectionStore + OrchestrationEventStore),
# M15 (ProviderTurnStartService.ts startedModes mask -> ProjectionStore + OrchestrationEventStore),
# M18 (LegacyV1ThreadImporter.ts goldStandardEnabled mask -> OrchestrationEventStore),
# M19 (ScheduledTaskService.ts launch mask -> ScheduledTaskService.decodeRow + Orchestrator).

# (id, group, what, file, old, new, fast_tests, full_tests)
MUTATIONS = [
    # ==== Lock gates (L01..L12, M35) — L02, L05, L06, L07, L08 repaired for STAGE1 ====
    ("L01", "lock", "FLIP 1: compiled constant is true", GATE,
     "export const GOLD_STANDARD_BUILD_ENABLED = false;",
     "export const GOLD_STANDARD_BUILD_ENABLED = true;",
     [SWITCH], ALL_SERVER),
    ("L02", "lock", "[repaired] build reader answers true without constant", GATE,
     "    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED,",
     "    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n      ? gate.value.enabled\n      : true,",
     [SWITCH], ALL_SERVER),
    ("L03", "lock", "two-key function drops build key", GATE,
     "  return buildEnabled === true && settings?.goldStandardEnabled === true;",
     "  return settings?.goldStandardEnabled === true;",
     [SWITCH], ALL_SERVER),
    ("L04", "lock", "makeGoldStandardGate skips build check", GATE,
     "    if (!buildEnabled) return Effect.succeed(false);\n", "",
     [SWITCH], ALL_SERVER),
    ("L05", "lock", "[repaired] real settings service hands out stored value", SETTINGS,
     "    return clampGoldStandard(resolved);\n",
     "    return resolved;\n",
     [SWITCH, REVIEW2], ALL_SERVER),
    ("L06", "lock", "[repaired] readServerSettingsFromDisk hands out stored value", SETTINGS,
     "  return yield* GoldStandardGate.clampGoldStandardSettings(locked);",
     "  return locked;",
     [SWITCH, REVIEW2], ALL_SERVER),
    ("L07", "lock", "[repaired] test settings service hands out stored value", SETTINGS,
     "    return clampGoldStandardTest(resolved);\n",
     "    return resolved;\n",
     [SWITCH], ALL_SERVER),
    ("L08", "lock", "[repaired] build reader takes env var", GATE,
     "    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED,",
     '    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED || process.env.T3CODE_GOLD_STANDARD_BUILD === "1",',
     [SWITCH], ALL_SERVER),
    ("L09", "lock", "FLIP 2: shipped file provides test layer", S + "goldStandard/shipsGoldStandardOn.ts",
     None, SHIPS_LAYER, [SWITCH], [SWITCH]),
    ("L10", "lock", "shipped file passes own 'on' answer", S + "goldStandard/shipsOwnAnswer.ts",
     None, SHIPS_ANSWER, [SWITCH], [SWITCH]),
    ("L11", "lock", "GoldStandardGate itself exports enabled:true layer", GATE,
     "/** Reads the compiled build gate",
     "export const layerShippedOn = Layer.succeed(GoldStandardBuildGate, { enabled: true, [BUILD_GATE_BRAND]: true });\n\n/** Reads the compiled build gate",
     [SWITCH], [SWITCH]),
    ("L12", "lock", "FLIP 2 in packages/shared names the gate key", "packages/shared/src/shipsGoldStandardOn.ts",
     None, 'export const key = "t3/goldStandard/GoldStandardGate/GoldStandardBuildGate";\n',
     [SWITCH], [SWITCH]),
    ("M35", "lock", "makeGoldStandardGate fails open when settings absent", GATE,
     "    if (Option.isNone(settingsService)) return Effect.succeed(false);",
     "    if (Option.isNone(settingsService)) return Effect.succeed(true);",
     [SWITCH], ALL_SERVER),
    ("S01", "lock", "[new] BUILD_GATE_BRAND check against forged twin service", GATE,
     "Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true",
     "Option.isSome(gate)",
     [SWITCH], ALL_SERVER),

    # ==== Single-source store codecs & new server gates (S02..S32) ====
    ("S02", "store", "[new] maskGoldStandardMode no-op", GATE,
     '  return buildEnabled !== true && mode === "gold-standard" ? ("default" as T) : mode;',
     "  return mode;",
     [SWITCH, SCHED, MCPSCHED], ALL_SERVER),
    ("S03", "store", "[new] maskStoredThreadValue no-op", GATE,
     '  if (buildEnabled === true || thread.interactionMode !== "gold-standard") return thread;\n  return { ...thread, interactionMode: "default" as const };',
     "  return thread;",
     [SWITCH, AUDIT, REVIEW2], ALL_SERVER),
    ("S04", "store", "[new] maskStoredAttemptValue no-op", GATE,
     '  if (buildEnabled === true || attempt.startedModes?.interactionMode !== "gold-standard") {\n    return attempt;\n  }',
     "  if (true) {\n    return attempt;\n  }",
     [SWITCH, AUDIT, REVIEW2], ALL_SERVER),
    ("S05", "store", "[new] maskStoredEventValue payload.interactionMode branch", GATE,
     '  if (payload.interactionMode === "gold-standard") {',
     "  if (false) {",
     [SWITCH, RUNTIME, LEGACY], ALL_SERVER),
    ("S06", "store", "[new] maskStoredEventValue startedModes branch", GATE,
     '  if (payload.startedModes?.interactionMode === "gold-standard") {',
     "  if (false) {",
     [SWITCH, RUNTIME, PROJSVC], ALL_SERVER),
    ("S07", "store", "[new] OrchestrationEventStore.prepareInsert write mask", EVSTORE,
     "    const event = storedModes.maskEvent(rawEvent);",
     "    const event = rawEvent;",
     [SWITCH, RUNTIME, LEGACY], ALL_SERVER),
    ("S08", "store", "[new] OrchestrationEventStore.readAgentEvents decode mask", EVSTORE,
     '        (row.payload_json.includes("gold-standard")\n          ? rowToV2StoredEvent(row).pipe(\n              Effect.map((stored) => ({ ...stored, event: storedModes.maskEvent(stored.event) })),\n            )\n          : rowToV2StoredEvent(row)',
     "        (rowToV2StoredEvent(row)",
     [SWITCH], ALL_SERVER),
    ("S09", "store", "[new] OrchestrationEventStore.readApplicationEvents decode mask", EVSTORE,
     '        (row.payload_json.includes("gold-standard")\n          ? rowToApplicationStoredEvent(row).pipe(Effect.map(maskStoredApplicationEvent))\n          : rowToApplicationStoredEvent(row)',
     "        (rowToApplicationStoredEvent(row)",
     [SWITCH], ALL_SERVER),
    ("S10", "store", "[new] OrchestrationEventStore.publishCommitted live mask", EVSTORE,
     "      const masked = events.map(maskStoredApplicationEvent);",
     "      const masked = events;",
     [SWITCH], ALL_SERVER),
    ("S11", "store", "[new] ProjectionStore.decodeThreadPayload mask", PROJ,
     '    const decodeThreadPayload = (json: string) =>\n      json.includes("gold-standard") || rawGoldThreadIds.size > 0\n        ? decodeThreadPayloadRaw(json).pipe(Effect.map(trackRawThread))\n        : decodeThreadPayloadRaw(json);',
     "    const decodeThreadPayload = (json: string) => decodeThreadPayloadRaw(json);",
     [SWITCH, AUDIT, REVIEW2], ALL_SERVER),
    ("S12", "store", "[new] ProjectionStore.decodeThreadRow mask", PROJ,
     '            rawGoldThreadIds.size > 0 || thread.interactionMode === "gold-standard"\n              ? trackRawThread(thread)\n              : thread,',
     "            thread,",
     [SWITCH, AUDIT, REVIEW2], ALL_SERVER),
    ("S13", "store", "[new] ProjectionStore.decodeRunAttemptPayload mask", PROJ,
     '    const decodeRunAttemptPayload = (json: string) =>\n      json.includes("gold-standard")\n        ? decodeRunAttemptPayloadRaw(json).pipe(Effect.map(storedModes.maskAttempt))\n        : decodeRunAttemptPayloadRaw(json);',
     "    const decodeRunAttemptPayload = (json: string) => decodeRunAttemptPayloadRaw(json);",
     [SWITCH, AUDIT, REVIEW2], ALL_SERVER),
    ("S14", "store", "[new] ProjectionStore.hasRawStoredGoldStandardMode tracker", PROJ,
     "    const hasRawStoredGoldStandardMode = (threadId: ThreadId) =>\n      Effect.sync(() => rawGoldThreadIds.has(threadId));",
     "    const hasRawStoredGoldStandardMode = (_threadId: ThreadId) => Effect.succeed(false);",
     [SWITCH, RUNTIME], ALL_SERVER),
    ("S15", "store", "[new] ScheduledTaskService.decodeRow stored mode mask", SCHEDS,
     "      interactionMode: yield* GoldStandardGate.maskStoredInteractionMode(row.interaction_mode),",
     "      interactionMode: row.interaction_mode as ProviderInteractionMode,",
     [SCHED, MCPSCHED, REVIEW2, AUDIT], ALL_SERVER),
    ("S16", "store", "[new] ScheduledTaskService.saveTask write mask", SCHEDS,
     "      GoldStandardGate.maskStoredInteractionMode(task.interactionMode).pipe(",
     "      Effect.succeed(task.interactionMode).pipe(",
     [SCHED, MCPSCHED], ALL_SERVER),
    ("S17", "store", "[new] ScheduledTaskService runTask downgrade notice propagation", SCHEDS,
     "                        Effect.provideService(\n                          GoldStandardDowngradeNoticeRequested,\n                          goldStandardDowngraded,\n                        ),",
     "                        Effect.provideService(\n                          GoldStandardDowngradeNoticeRequested,\n                          false,\n                        ),",
     [SCHED], ALL_SERVER),
    ("S18", "store", "[new] webhookDedupe.encodePendingTask write mask", S + "scheduledTasks/webhookDedupe.ts",
     "  GoldStandardGate.maskStoredScheduledTask(task).pipe(Effect.flatMap(encodePendingTaskRaw));",
     "  encodePendingTaskRaw(task);",
     [SWITCH], ALL_SERVER),
    ("S19", "store", "[new] webhookDedupe.decodePendingTask decode mask", S + "scheduledTasks/webhookDedupe.ts",
     "  decodePendingTaskRaw(json).pipe(Effect.flatMap(GoldStandardGate.maskStoredScheduledTask));",
     "  decodePendingTaskRaw(json);",
     [SWITCH], ALL_SERVER),

    # ==== Server orchestrator, settings, CLI, MCP, peer gates ====
    ("S20", "srv1", "[new] serverSettings writeSettingsAtomically disk clamp+scrub", SETTINGS,
     "      const clampedSettings = clampGoldStandard(settings);",
     "      const clampedSettings = settings;",
     [SWITCH, REVIEW2], ALL_SERVER),
    ("S21", "srv1", "[new] serverSettings loadSettingsFromDisk startup stale scrub", SETTINGS,
     "    const hasStaleGoldStandardEnabled =\n      settingsFileTrusted && !goldStandardBuildEnabled && migrated.goldStandardEnabled === true;",
     "    const hasStaleGoldStandardEnabled = false;",
     [SWITCH], ALL_SERVER),
    ("S22", "srv1", "[new] cli/theme updateSettingsFile scrubs goldStandardEnabled", S + "cli/theme.ts",
     '      !buildEnabled && "goldStandardEnabled" in rawUpdated\n        ? (({ goldStandardEnabled: _scrubbed, ...rest }) => rest)(rawUpdated)\n        : rawUpdated;',
     "      rawUpdated;",
     [THEME, REVIEW2], ALL_SERVER),
    ("S23", "srv1", "[new] advertisedJsonSchema stripDisabledGoldStandardSchema", S + "mcp/advertisedJsonSchema.ts",
     "  if (GOLD_STANDARD_BUILD_ENABLED) return schema;",
     "  if (true) return schema;",
     [BUDGET, AUDIT], ALL_SERVER),
    ("S24", "srv1", "[new] McpHttpServer outputSchema stripDisabledGoldStandardSchema", MCPHTTP,
     "                      outputSchema: stripDisabledGoldStandardSchema(options.tool.outputSchema),",
     "                      outputSchema: options.tool.outputSchema,",
     [BUDGET, AUDIT], ALL_SERVER),
    ("S25", "srv1", "[new] mcp/threadAccess assertTargetWithinLimits masks refusal", S + "mcp/threadAccess.ts",
     "  const effectiveLimitsMode = yield* GoldStandardGate.maskStoredInteractionMode(\n    limits.interactionMode,\n  );\n  const effectiveTargetMode = yield* GoldStandardGate.maskStoredInteractionMode(\n    target.interactionMode,\n  );",
     "  const effectiveLimitsMode = limits.interactionMode;\n  const effectiveTargetMode = target.interactionMode;",
     [MCPSCHED, REVIEW2], ALL_SERVER),
    ("S26", "srv1", "[new] PeerMcpClient T3-Mode-Limit header mask", S + "peer/PeerMcpClient.ts",
     '        !goldEnabled && input.limits.interactionMode === "gold-standard"\n          ? ("default" as const)\n          : input.limits.interactionMode;',
     "        input.limits.interactionMode;",
     [PEERMCP], ALL_SERVER),
    ("S27", "srv1", "[new] PeerMcpClient outgoing arguments sanitizer", S + "peer/PeerMcpClient.ts",
     "      const effectiveArguments = goldEnabled\n        ? input.arguments\n        : (sanitizeOutgoingPeerValue(input.arguments) as Record<string, unknown>);",
     "      const effectiveArguments = input.arguments;",
     [PEERMCP, REMOTEDEL, HANDOFF], ALL_SERVER),
    ("S28", "srv1", "[new] ProviderSwitchService effectiveInteractionMode mask", S + "orchestration-v2/ProviderSwitchService.ts",
     '            projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n              ? ("default" as const)\n              : projection.thread.interactionMode;',
     "            projection.thread.interactionMode;",
     [PROVSWT], ALL_SERVER),
    ("S29", "srv1", "[new] RuntimePolicy layerEnforcingCeiling gold-standard clamp", S + "orchestration-v2/RuntimePolicy.ts",
     '        if (resolved.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {\n          return { ...resolved, interactionMode: "default" as const };\n        }',
     "        if (false) { return resolved; }",
     [POLICY], ALL_SERVER),
    ("S30", "srv1", "[new] Orchestrator steer_active downgrade notice", ORCH,
     "      if (shouldEmitGoldStandardDowngradeNotice) {\n        const steerNow = yield* DateTime.now;",
     "      if (false) {\n        const steerNow = yield* DateTime.now;",
     [RUNTIME], ALL_SERVER),
    ("S31", "srv1", "[new] ThreadImportService continuation downgrade notice", S + "orchestration-v2/ThreadImportService.ts",
     "            Effect.provideService(GoldStandardDowngradeNoticeRequested, goldStandardDowngraded),",
     "            Effect.provideService(GoldStandardDowngradeNoticeRequested, false),",
     [IMPORT], ALL_SERVER),
    ("S32", "srv1", "[new] GoldStandardService subscribeForThread !buildEnabled fast path", GSS,
     '    if (!buildEnabled) {\n      return Stream.make({ threadId, status: "off" as const, summary: null });\n    }',
     "    if (false) {}",
     [SWITCH], ALL_SERVER),

    # ==== Original server gates M01..M22b, M36 ====
    ("M09", "srv2", "thread.create stores default while off", ORCH,
     '      command.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled);',
     '      command.interactionMode === "gold-standard" && false;',
     [RUNTIME], ALL_SERVER),
    ("M10", "srv2", "thread.interaction-mode.set to gold refused while off", ORCH,
     '      command.interactionMode === "gold-standard" &&\n      !(yield* isGoldStandardEnabled)\n    ) {',
     '      command.interactionMode === "gold-standard" &&\n      false\n    ) {',
     [RUNTIME], ALL_SERVER),
    ("M12", "srv2", "[repaired] message dispatch rewrites raw stored gold thread to default", ORCH,
     "    if (!dispatchGoldStandardEnabled && hasRawStoredGold) {",
     "    if (false) {",
     [RUNTIME], ALL_SERVER),
    ("M13", "srv2", "[repaired] message dispatch emits downgrade notice while off", ORCH,
     "    const shouldEmitGoldStandardDowngradeNotice =\n      goldStandardDowngraded || goldStandardDowngradedFromContext;",
     "    const shouldEmitGoldStandardDowngradeNotice = false;",
     [RUNTIME], ALL_SERVER),
    ("M14", "srv2", "delegated task child stores default while off", ORCH,
     '          !delegateGoldEnabled && command.interactionMode === "gold-standard"\n            ? "default"\n            : command.interactionMode,',
     "          command.interactionMode,",
     [RUNTIME], ALL_SERVER),
    ("M16", "srv2", "RuntimePolicy layerFromProjectStore tells provider default", S + "orchestration-v2/RuntimePolicy.ts",
     '          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n            ? ("default" as const)\n            : input.thread.interactionMode;',
     "          input.thread.interactionMode;",
     [POLICY], ALL_SERVER),
    ("M17", "srv2", "ThreadImportService stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : input.interactionMode;',
     "      input.interactionMode;",
     [IMPORT], ALL_SERVER),
    ("M20", "srv2", "ScheduledTaskService save naming gold is refused while off", SCHEDS,
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {',
     "      if (false) {",
     [SCHED, REVIEW2], ALL_SERVER),
    ("M21", "srv2", "subagentProjection drops parent gold mode", "packages/provider-core/src/server/subagentProjection.ts",
     '      input.parentThread.interactionMode === "gold-standard"\n        ? "default"\n        : input.parentThread.interactionMode,',
     "      input.parentThread.interactionMode,",
     [SUBAGENT, REVIEW2], ALL_SERVER),
    ("M01", "srv2", "ClientServerSettingsPatch omits goldStandardEnabled", "packages/contracts/src/settings.ts",
     '    "rememberCodexMcpToolApproval",\n    "goldStandardEnabled",\n',
     '    "rememberCodexMcpToolApproval",\n',
     [SWITCH, REVIEW2], ALL_SERVER),
    ("M02", "srv2", "ServerSettings.goldStandardEnabled defaults to false", "packages/contracts/src/settings.ts",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),",
     [SWITCH], ALL_SERVER),
    ("M03", "srv2", "GoldStandardService refuses init/evaluate/... while off", GSS,
     "    (enabled) =>\n      enabled\n        ? Effect.void\n",
     "    (enabled) =>\n      enabled || true\n        ? Effect.void\n",
     [SWITCH], ALL_SERVER),
    ("M04", "srv2", "GoldStandardService getForThread answers off while off", GSS,
     '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }\n',
     "",
     [SWITCH, REVIEW2], ALL_SERVER),
    ("M05", "srv2", "McpHttpServer registers zero Gold Standard tools while off", MCPHTTP,
     "    return enabled\n      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)\n      : Layer.empty;",
     "    return toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer);",
     [BUDGET, AUDIT], ALL_SERVER),
    ("M07", "srv2", "goldStandardThreadsOnly needs scope.goldStandard === true", S + "mcp/McpInvocationContext.ts",
     "    scope?.goldStandard === true &&\n    scope?.thread !== undefined &&",
     "    scope?.thread !== undefined &&",
     [SWITCH], ALL_SERVER),
    ("M08", "srv2", "t3_gold_standard handler refuses when scope.goldStandard !== true", S + "mcp/toolkits/goldStandard/handlers.ts",
     "      if (scope.goldStandard !== true) {",
     "      if (false) {",
     [SWITCH], ALL_SERVER),
    ("M22", "srv2", "WS goldStandardGetForThread answers off when service absent", S + "ws.ts",
     'Effect.succeed({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Effect.succeed({ threadId: input.threadId, status: "on" as const, summary: null }),',
     [SWITCH], ALL_SERVER),
    ("M22b", "srv2", "WS goldStandardSubscribeForThread answers off when service absent", S + "ws.ts",
     'Stream.make({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Stream.make({ threadId: input.threadId, status: "on" as const, summary: null }),',
     [SWITCH], ALL_SERVER),
    ("M36", "srv2", "McpHttpServer request scope takes goldStandard from gate", MCPHTTP,
     "    goldStandard: isGoldStandardEnabled,\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));",
     "    goldStandard: Effect.succeed(true),\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));",
     [SWITCH], ALL_SERVER),

    # ==== Shared client-runtime gates (M23..M29, C01..C06) ====
    ("M23", "cli1", "[repaired] resolveUserSendInteractionMode falls back to default", IM,
     "  return goldStandardEnabled === true && mode === GOLD_STANDARD_INTERACTION_MODE\n",
     "  return mode === GOLD_STANDARD_INTERACTION_MODE\n",
     [CLIENT], ALL_CLIENTS),
    ("M24", "cli1", "[repaired] toggleGoldStandardInteractionMode returns default while off", IM,
     '  if (goldStandardEnabled !== true) return "default";\n', "",
     [CLIENT], ALL_CLIENTS),
    ("M25", "cli1", "resolveGoldStandardPromptSubmission keeps /gold plain while off", IM,
     '  if (!enabled) {\n    return {\n      kind: "send",\n      text: input.text,\n      interactionMode: sendMode,\n      modeChanged: false,\n    };\n  }\n',
     "",
     [CLIENT], ALL_CLIENTS),
    ("M26", "cli1", "isGoldStandardTurnUnproved false while off", IM,
     "  if (input.goldStandardEnabled !== true) return false;\n", "",
     [CLIENT], ALL_CLIENTS),
    ("M27", "cli1", "buildGoldStandardStatusBadge hidden while off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {\n    return HIDDEN_GOLD_STANDARD_BADGE;\n  }\n',
     "",
     [CLIENT, BANNER], ALL_CLIENTS),
    ("M27b", "cli1", "buildGoldStandardStatusBadge hidden when server runStatus is off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {',
     "  if (input.goldStandardEnabled !== true) {",
     [CLIENT, BANNER], ALL_CLIENTS),
    ("M28", "cli1", "isGoldStandardFeatureEnabled reads settings", IM,
     "  return settings?.goldStandardEnabled === true;",
     "  return true;",
     [CLIENT], ALL_CLIENTS),
    ("M29", "cli1", "goldStandardEnabledAtom reads settings", "packages/client-runtime/src/state/server.ts",
     "?.goldStandardEnabled === true).pipe(",
     "?.goldStandardEnabled !== false).pipe(",
     [CLIENT], ALL_CLIENTS),
    ("C01", "cli1", "[new] effectiveThreadInteractionMode downgrades gold to default", IM,
     '  if (mode === GOLD_STANDARD_INTERACTION_MODE && goldStandardEnabled !== true) {\n    return "default";\n  }',
     "  if (false) {}",
     [CLIENT], ALL_CLIENTS),
    ("C02", "cli1", "[new] deriveGoldStandardChatSurface derives enabled from settings", IM,
     "  const enabled = isGoldStandardFeatureEnabled(input.settings);\n  return {\n    enabled,\n    interactionMode: effectiveThreadInteractionMode(input.interactionMode, enabled),",
     "  const enabled = true;\n  return {\n    enabled,\n    interactionMode: effectiveThreadInteractionMode(input.interactionMode, enabled),",
     [CLIENT], ALL_CLIENTS),
    ("C03", "cli1", "[new] deriveGoldStandardPickerControls derives enabled from settings", IM,
     "  const enabled = isGoldStandardFeatureEnabled(input.settings);\n  const canUpdate = input.canUpdate ?? input.onUpdateInteractionMode !== undefined;",
     "  const enabled = true;\n  const canUpdate = input.canUpdate ?? input.onUpdateInteractionMode !== undefined;",
     [CLIENT], ALL_CLIENTS),
    ("C04", "cli1", "[new] deriveGoldStandardSlashCommandItems derives from settings", IM,
     "  return isGoldStandardFeatureEnabled(input.settings) ? [input.item] : [];",
     "  return [input.item];",
     [CLIENT], ALL_CLIENTS),
    ("C05", "cli1", "[new] goldStandardThreadRun short-circuits RPC subscription while off", "packages/client-runtime/src/state/server.ts",
     "      if (!get(goldStandardEnabledAtom(environmentId))) {",
     "      if (false) {",
     [CLIENT], ALL_CLIENTS),
    ("C06", "cli1", "[new] resumeThread downgrades stale gold-standard mode", "packages/client-runtime/src/state/resumeThread.ts",
     "  const interactionMode = effectiveThreadInteractionMode(\n    input.interactionMode,\n    input.goldStandardEnabled === true,\n  );",
     "  const interactionMode = input.interactionMode;",
     [RESUME], ALL_CLIENTS),

    # ==== Client surface wiring gates (M31..M45 repaired + C07..C28) ====
    ("M31", "cli2", "[repaired] web ChatView derives Gold Standard surface from settings", CHATVIEW,
     "  const goldStandardSurface = deriveGoldStandardChatSurface({\n    settings,",
     "  const goldStandardSurface = deriveGoldStandardChatSurface({\n    settings: { goldStandardEnabled: true },",
     [BANNER, NEWTHREAD], ALL_CLIENTS),
    ("M44", "cli2", "[repaired] web ChatView command palette desktopToggleProp", CHATVIEW,
     "      ...goldStandardSurface.desktopToggleProp,",
     "      toggleGoldStandard: desktopToggleGoldStandardStable,",
     [BANNER, NEWTHREAD], ALL_CLIENTS),
    ("M45", "cli2", "[repaired] web ChatView passes goldStandardSurface.onInteractionModeChange", CHATVIEW,
     "    onInteractionModeChange: goldStandardSurface.onInteractionModeChange,",
     "    onInteractionModeChange: handleInteractionModeChangeStable,",
     [BANNER, NEWTHREAD], ALL_CLIENTS),
    ("M32", "cli2", "[repaired] web useComposerMenuItems hides /gold slash entry while off", "apps/web/src/components/chat/useComposerMenuItems.ts",
     "        ...deriveGoldStandardSlashCommandItems({\n          settings: serverSettings,",
     "        ...deriveGoldStandardSlashCommandItems({\n          settings: { goldStandardEnabled: true },",
     [BANNER], ALL_CLIENTS),
    ("M33", "cli2", "[repaired] mobile ThreadSettingsSheet hides Gold Standard row while off", "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx",
     "  const goldStandardControls = deriveGoldStandardPickerControls({\n    settings,",
     "  const goldStandardControls = deriveGoldStandardPickerControls({\n    settings: { goldStandardEnabled: true },",
     [MOBILE_FLOW, MOBILE_PERMS], ALL_CLIENTS),
    ("M34", "cli2", "[repaired] mobile-nitro ModelPicker hides Gold Standard row while off", "apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx",
     "  const goldStandardControls = deriveGoldStandardPickerControls({\n    settings: config?.settings,",
     "  const goldStandardControls = deriveGoldStandardPickerControls({\n    settings: { goldStandardEnabled: true },",
     [NITRO_NEWCHAT], ALL_CLIENTS),
    ("M37", "cli2", "[repaired] mobile use-thread-composer-state reads settings for send", "apps/mobile/src/state/use-thread-composer-state.ts",
     "            settings: serverConfig?.settings,\n          })\n        : null;",
     "            settings: { goldStandardEnabled: true },\n          })\n        : null;",
     [MOBILE_PERMS], ALL_CLIENTS),
    ("M38", "cli2", "[repaired] mobile new-task-flow-provider reads settings for send", "apps/mobile/src/features/threads/new-task-flow-provider.tsx",
     "      settings: (\n        serverConfigs.get(selectedProject.environmentId) ?? selectedEnvironmentServerConfig\n      )?.settings,",
     "      settings: { goldStandardEnabled: true },",
     [MOBILE_FLOW], ALL_CLIENTS),
    ("M39", "cli2", "[repaired] mobile-nitro threads.ts sendMessage passes serverSettings", "apps/mobile-nitro/src/state/threads.ts",
     "    serverSettings: appAtomRegistry.get(serverEnvironment.settingsValueAtom(input.environmentId)),",
     "    serverSettings: { goldStandardEnabled: true },",
     [NITRO_THREADS, NITRO_NEWCHAT], ALL_CLIENTS),
    ("M40", "cli2", "[repaired] mobile-nitro newChat.ts startNewChat passes settings", "apps/mobile-nitro/src/state/newChat.ts",
     "    settings: config?.settings,\n  });",
     "    settings: { goldStandardEnabled: true },\n  });",
     [NITRO_NEWCHAT], ALL_CLIENTS),
    ("M42", "cli2", "[repaired] mobile GoldStandardStatusStrip passes settings", "apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
     "    settings,\n  });\n  if (!badge.visible) return null;",
     "    settings: { goldStandardEnabled: true },\n  });\n  if (!badge.visible) return null;",
     [MOBILE_FLOW, MOBILE_PERMS], ALL_CLIENTS),
    ("M43", "cli2", "[repaired] mobile-nitro GoldStandardStatusCard passes settings", "apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
     "    settings,\n  });\n  if (!badge.visible) return null;",
     "    settings: { goldStandardEnabled: true },\n  });\n  if (!badge.visible) return null;",
     [NITRO_NEWCHAT], ALL_CLIENTS),

    # ==== Additional client surface wiring gates (C07..C28) ====
    ("C07", "cli3", "[new] web ChatView queue send downgrades gold-standard", CHATVIEW,
     "        interactionMode: resolveUserSendInteractionModeForSettings(interactionMode, settings),",
     "        interactionMode,",
     [BANNER, NEWTHREAD], ALL_CLIENTS),
    ("C08", "cli3", "[new] web ComposerGoldStandardBanner settings branch", "apps/web/src/components/chat/ComposerGoldStandardBanner.tsx",
     "          settings: input.settings,",
     "          settings: { goldStandardEnabled: true },",
     [BANNER], ALL_CLIENTS),
    ("C09", "cli3", "[new] web usePullRequestDraftThread downgrades stale draft mode", "apps/web/src/components/chat/usePullRequestDraftThread.ts",
     "        interactionMode: effectiveThreadInteractionModeForSettings(\n          activeDraftSession.interactionMode,\n          settings,\n        ),",
     "        interactionMode: activeDraftSession.interactionMode,",
     [NEWTHREAD], ALL_CLIENTS),
    ("C10", "cli3", "[new] web ScheduledTasksSettings downgrades task interactionMode", "apps/web/src/components/settings/ScheduledTasksSettings.tsx",
     "      interactionMode: effectiveThreadInteractionModeForSettings(\n        draft.interactionMode,\n        environment?.serverConfig?.settings,\n      ),",
     "      interactionMode: draft.interactionMode,",
     [NEWTHREAD], ALL_CLIENTS),
    ("C11", "cli3", "[new] web useDesktopControlHandler downgrades thread mode", "apps/web/src/hooks/useDesktopControlHandler.ts",
     "            interactionMode: effectiveThreadInteractionModeForSettings(\n              thread?.interactionMode,\n              appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId)?.settings,\n            ),",
     '            interactionMode: thread?.interactionMode ?? "default",',
     [NEWTHREAD], ALL_CLIENTS),
    ("C12", "cli3", "[new] web useHandleNewThread downgrades carried interactionMode", "apps/web/src/hooks/useHandleNewThread.ts",
     "        : effectiveThreadInteractionModeForSettings(rawCarryInteractionMode, targetServerSettings);",
     "        : rawCarryInteractionMode;",
     [NEWTHREAD], ALL_CLIENTS),
    ("C13", "cli3", "[new] web useHandleNewThread downgrades reused draft interactionMode", "apps/web/src/hooks/useHandleNewThread.ts",
     "        interactionMode: effectiveThreadInteractionModeForSettings(\n          latestActiveDraftThread.interactionMode,\n          targetServerSettings,\n        ),",
     "        interactionMode: latestActiveDraftThread.interactionMode,",
     [NEWTHREAD], ALL_CLIENTS),
    ("C14", "cli3", "[new] mobile ThreadRouteScreen passes goldStandardEnabled to resumeThread", "apps/mobile/src/features/threads/ThreadRouteScreen.tsx",
     "      goldStandardEnabled: isGoldStandardFeatureEnabled(\n        routeEnvironmentRuntime?.serverConfig?.settings,\n      ),",
     "      goldStandardEnabled: true,",
     [MOBILE_FLOW, MOBILE_PERMS], ALL_CLIENTS),
    ("C15", "cli3", "[new] mobile ThreadRouteScreen downgrades setup-message interactionMode", "apps/mobile/src/features/threads/ThreadRouteScreen.tsx",
     "          interactionMode: effectiveThreadInteractionModeForSettings(\n            selectedThread.interactionMode,\n            routeEnvironmentRuntime?.serverConfig?.settings,\n          ),",
     "          interactionMode: selectedThread.interactionMode,",
     [MOBILE_FLOW, MOBILE_PERMS], ALL_CLIENTS),
    ("C16", "cli3", "[new] mobile SettingsScheduledTasksRouteScreen downgrades task mode", "apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.tsx",
     "      interactionMode: effectiveThreadInteractionModeForSettings(\n        draft.task?.interactionMode,\n        config?.settings,\n      ),",
     '      interactionMode: draft.task?.interactionMode ?? "default",',
     [MOBILE_SCHED], ALL_CLIENTS),
    ("C17", "cli3", "[new] mobile thread-outbox-model resolveQueuedThreadSettings gate", "apps/mobile/src/state/thread-outbox-model.ts",
     "    interactionMode: effectiveThreadInteractionMode(\n      resolveProviderInteractionMode(provider, message.interactionMode ?? thread.interactionMode),\n      goldStandardEnabled,\n    ),",
     "    interactionMode: resolveProviderInteractionMode(provider, message.interactionMode ?? thread.interactionMode),",
     [MOBILE_OUTBOX], ALL_CLIENTS),
    ("C18", "cli3", "[new] mobile threadOutboxDelivery passes goldStandardEnabled from config", "apps/mobile/src/state/threadOutboxDelivery.ts",
     "      isGoldStandardFeatureEnabled(serverConfig.settings),",
     "      true,",
     [MOBILE_DELIV, MOBILE_OUTBOX], ALL_CLIENTS),
    ("C19", "cli3", "[new] mobile use-thread-composer-state command send gate", "apps/mobile/src/state/use-thread-composer-state.ts",
     "      interactionMode: effectiveThreadInteractionModeForSettings(\n        thread.interactionMode,\n        serverConfig?.settings,\n      ),",
     "      interactionMode: thread.interactionMode,",
     [MOBILE_PERMS], ALL_CLIENTS),
    ("C20", "cli3", "[new] mobile-nitro threads.logic.ts resolveNitroThreadMessageSubmission", "apps/mobile-nitro/src/state/threads.logic.ts",
     "    settings: input.serverSettings,",
     "    settings: { goldStandardEnabled: true },",
     [NITRO_THREADS], ALL_CLIENTS),
    ("C21", "cli3", "[new] mobile-nitro threadOutbox.logic.ts buildQueuedNewChatStartTurnInput", "apps/mobile-nitro/src/state/threadOutbox.logic.ts",
     "  const interactionMode = effectiveThreadInteractionModeForSettings(\n    chat.interactionMode,\n    serverSettings,\n  );",
     "  const interactionMode = chat.interactionMode;",
     [NITRO_OUTBOX], ALL_CLIENTS),
    ("C22", "cli3", "[new] mobile-nitro threadOutbox.ts passes serverSettings to logic", "apps/mobile-nitro/src/state/threadOutbox.ts",
     "          serverSettings: appAtomRegistry.get(\n            serverEnvironment.settingsValueAtom(chat.environmentId),\n          ),",
     "          serverSettings: { goldStandardEnabled: true },",
     [NITRO_OUTBOX, NITRO_NEWCHAT], ALL_CLIENTS),
    ("C23", "cli3", "[new] mobile-nitro ScheduledTasksScreen downgrades task mode", "apps/mobile-nitro/src/features/settings/ScheduledTasksScreen.tsx",
     "      interactionMode: effectiveThreadInteractionModeForSettings(\n        task?.interactionMode,\n        config?.settings,\n      ),",
     "      interactionMode: task?.interactionMode ?? \"default\",",
     [NITRO_NEWCHAT], ALL_CLIENTS),
    ("C24", "cli3", "[new] web useThreadLifecycle downgrades interactionMode on send", "apps/web/src/components/chat/useThreadLifecycle.tsx",
     "    const effectiveInteractionMode = resolveUserSendInteractionMode(interactionMode);",
     "    const effectiveInteractionMode = interactionMode;",
     [BANNER], ALL_CLIENTS),
    ("C25", "cli3", "[new] web useComposerResume downgrades interactionMode on resume", "apps/web/src/components/chat/useComposerResume.ts",
     "      const effectiveInteractionMode = resolveUserSendInteractionMode(interactionMode);",
     "      const effectiveInteractionMode = interactionMode;",
     [BANNER], ALL_CLIENTS),
    ("C26", "cli3", "[new] web useMultipleModelSend downgrades interactionMode", "apps/web/src/components/chat/useMultipleModelSend.ts",
     "                  interactionMode: resolveUserSendInteractionMode(\n                    interactionModeOverride ?? interactionMode,\n                  ),",
     "                  interactionMode: interactionModeOverride ?? interactionMode,",
     [BANNER], ALL_CLIENTS),
    ("C27", "cli3", "[new] web ChatComposer /gold command handler guard", "apps/web/src/components/chat/ChatComposer.tsx",
     '      if (item.command === "gold") {\n        if (props.handleInteractionModeChange === undefined) return;',
     '      if (item.command === "gold") {\n        if (false) return;',
     [BANNER], ALL_CLIENTS),
    ("C28", "cli3", "[new] web CommandPalette toggle-gold-standard guard", "apps/web/src/components/CommandPalette.tsx",
     "    if (getDesktopChatControl()?.toggleGoldStandard !== undefined) {",
     "    if (true) {",
     [BANNER], ALL_CLIENTS),
]

OUT = "/tmp/sr-neon3"
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def count_matches(path, old):
    if old is None:
        return 0 if os.path.exists(path) else 1
    if not os.path.exists(path):
        return 0
    return open(path).read().count(old)


def check():
    bad = 0
    for mid, group, what, path, old, new, fast_t, full_t in MUTATIONS:
        count = count_matches(path, old)
        if count != 1:
            bad += 1
            print(f"BAD {mid} group={group} matches={count} {path}")
        else:
            print(f"OK  {mid} group={group} {path}")
    print("CHECK", "FAILED" if bad else "OK", f"({len(MUTATIONS)} gates, bad={bad})")
    return 1 if bad else 0


def run_tests(tests, label):
    os.makedirs(OUT, exist_ok=True)
    report = f"{OUT}/mut-{label}.json"
    if os.path.exists(report):
        os.remove(report)
    proc = subprocess.run(
        ["pnpm", "exec", "vp", "test", "run", *tests, "--reporter=default", "--reporter=json", f"--outputFile.json={report}"],
        capture_output=True, text=True,
    )
    out = ANSI.sub("", proc.stdout + "\n" + proc.stderr)
    failed, total, file_fails = set(), 0, set()
    parsed = False
    try:
        data = json.load(open(report))
        parsed = True
        total = data.get("numTotalTests", 0)
        root = os.getcwd()
        for file in data.get("testResults", []):
            rel = os.path.relpath(file.get("name", ""), root)
            fails = [a for a in file.get("assertionResults", []) if a.get("status") == "failed"]
            for a in fails:
                failed.add(f"{rel.split('/')[-1]} > {a.get('fullName', '')}")
            if file.get("status") == "failed" and not fails:
                file_fails.add(f"{rel.split('/')[-1]} > (file failed to load)")
    except Exception as error:  # noqa: BLE001
        file_fails.add(f"(no json report: {str(error)[:120]})")
    return {"code": proc.returncode, "failed": failed | file_fails, "total": total, "parsed": parsed, "tail": " | ".join(out.strip().splitlines()[-3:])[:300]}


def run(groups):
    baselines = {}

    def get_baseline(tests):
        key = tuple(tests)
        if key not in baselines:
            base = run_tests(tests, f"base-{len(baselines)}")
            baselines[key] = base
            print(f"BASELINE exit={base['code']} total={base['total']} failing={len(base['failed'])} files={len(tests)}", flush=True)
        return baselines[key]

    red_count = 0
    green_count = 0
    err_count = 0
    for mid, group, what, path, old, new, fast_t, full_t in MUTATIONS:
        if group not in groups:
            continue
        if count_matches(path, old) != 1:
            print(f"MUT {mid} NOT-APPLIED matches={count_matches(path, old)} :: {what} :: {path}", flush=True)
            err_count += 1
            continue
        base_fast = get_baseline(fast_t)
        original = None if old is None else open(path).read()
        open(path, "w").write(new if old is None else original.replace(old, new))
        try:
            res = run_tests(fast_t, f"{mid}-fast")
            new_fails = sorted(res["failed"] - base_fast["failed"])
            used_full = False
            if not new_fails and res["parsed"] and tuple(full_t) != tuple(fast_t):
                # Restore briefly only if needed to get baseline cleanly!
                if original is None:
                    os.remove(path)
                else:
                    open(path, "w").write(original)
                base_full = get_baseline(full_t)
                open(path, "w").write(new if old is None else original.replace(old, new))
                res = run_tests(full_t, f"{mid}-full")
                new_fails = sorted(res["failed"] - base_full["failed"])
                used_full = True
        finally:
            if original is None:
                if os.path.exists(path):
                    os.remove(path)
            else:
                open(path, "w").write(original)

        if new_fails:
            verdict = "RED"
            red_count += 1
        elif res["code"] != 0 and not res["parsed"]:
            verdict = "ERROR"
            err_count += 1
        else:
            verdict = "GREEN"
            green_count += 1
        scope_tag = "full" if used_full else "fast"
        first_fail = new_fails[0][:140] if new_fails else ""
        print(f"MUT {mid} {verdict} ({scope_tag}, newly-failing={len(new_fails)}) :: {what} :: {path} :: {first_fail}", flush=True)

    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print(f"SUMMARY groups={sorted(groups)} RED={red_count} GREEN={green_count} ERR={err_count}", flush=True)
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(check() if args == ["--check"] else run(set(args)))
