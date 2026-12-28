#!/usr/bin/env python3
"""Extended gate-mutation probe for #4313 Stage 1 Review 2 (neon3, scratch branch only).

Includes all 57 gates from origin/scratch/sr4313-fable2-tools:.sr4313f2/mutate.py
(with L05, L06, L07 repaired for STAGE1's makeGoldStandardSettingsClamper / clampGoldStandardSettings)
plus 37 newly discovered Stage 1 gates (G01..G37) = 94 gates total.

Runs fast_tests first; if RED, stops immediately (proven RED against builder tests).
If fast_tests is GREEN, runs the full builder test set so GREEN is 100% sound.
For FLIP 1 (L01) and FLIP 2 (L09, L12), always runs the full set so every failing test is listed.

usage: mutate.py --check | mutate.py <group> [<group> ...] | mutate.py all
"""
import json
import os
import re
import subprocess
import sys

S = "apps/server/src/"
SWITCH = S + "goldStandard/GoldStandardSwitch.test.ts"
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
THEME = S + "cli/theme.test.ts"
MCPSCHED = S + "mcp/OrchestratorMcpService.schedules.test.ts"
PSWITCH = S + "orchestration-v2/ProviderSwitchService.test.ts"
PEERMCP = S + "peer/PeerMcpClient.test.ts"
PEERRELAY = S + "peer/PeerThreadRelay.test.ts"
REMOTEDEL = S + "peer/RemoteDelegation.test.ts"
HANDOFF = S + "peer/handoff/ThreadHandoff.test.ts"
AGENTSESS = S + "project/AgentSessionImporter.test.ts"
PROJECT = S + "project/ProjectService.test.ts"

CLIENT = "packages/client-runtime/src/interactionMode.test.ts"
RESUME = "packages/client-runtime/src/state/resumeThread.test.ts"
BANNER = "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"
MOBILE_FLOW = "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx"
MOBILE_PERMS = "apps/mobile/src/state/thread-task-permissions.test.ts"
MOBILE_OUTBOX = "apps/mobile/src/state/thread-outbox.test.ts"

SERVER_ALL = [
    SWITCH, RUNTIME, BUDGET, SCHED, IMPORT, LEGACY, SUBAGENT, SERVICE, RUNNER, PASS3, POLICY,
    THEME, MCPSCHED, PSWITCH, PEERMCP, PEERRELAY, REMOTEDEL, HANDOFF, AGENTSESS, PROJECT,
]
CLIENTS_ALL = [CLIENT, RESUME, BANNER, SWITCH, MOBILE_FLOW, MOBILE_PERMS, MOBILE_OUTBOX]
EVERY = SERVER_ALL + [CLIENT, RESUME, BANNER, MOBILE_FLOW, MOBILE_PERMS, MOBILE_OUTBOX]

ORCH = S + "orchestration-v2/Orchestrator.ts"
GSS = S + "goldStandard/GoldStandardService.ts"
GATE = S + "goldStandard/GoldStandardGate.ts"
SETTINGS = S + "serverSettings.ts"
MCPHTTP = S + "mcp/McpHttpServer.ts"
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

# (id, group, what, file, old, new, fast_tests, full_tests)
MUTATIONS = [
    # ---- Part A: Original 57 gates from .sr4313f2/mutate.py (L05/L06/L07 repaired for STAGE1) ----
    ("L01", "p1", "FLIP 1: the compiled constant is true", GATE,
     "export const GOLD_STANDARD_BUILD_ENABLED = false;", "export const GOLD_STANDARD_BUILD_ENABLED = true;", EVERY, EVERY),
    ("L02", "p1", "the build reader answers true without the constant", GATE,
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : GOLD_STANDARD_BUILD_ENABLED),",
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : true),", [SWITCH], SERVER_ALL),
    ("L03", "p1", "the two-key function drops the build key", GATE,
     "  return buildEnabled === true && settings?.goldStandardEnabled === true;",
     "  return settings?.goldStandardEnabled === true;", [SWITCH], SERVER_ALL),
    ("L04", "p1", "the server gate skips the build check", GATE,
     "    if (!buildEnabled) return Effect.succeed(false);\n", "", [SWITCH], SERVER_ALL),
    ("L05", "p1", "real settings service hands out the stored value (repaired for STAGE1)", SETTINGS,
     "    return clampGoldStandard(resolved);\n", "    return resolved;\n", [SWITCH], SERVER_ALL),
    ("L06", "p1", "readServerSettingsFromDisk hands out the stored value (repaired for STAGE1)", SETTINGS,
     "  return yield* GoldStandardGate.clampGoldStandardSettings(locked);\n", "  return locked;\n", [SWITCH], SERVER_ALL),
    ("L07", "p1", "test settings service hands out the stored value (repaired for STAGE1)", SETTINGS,
     "    return clampGoldStandardTest(resolved);\n", "    return resolved;\n", [SWITCH], SERVER_ALL),
    ("L08", "p1", "the build reader also takes an environment variable", GATE,
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : GOLD_STANDARD_BUILD_ENABLED),",
     '(gate) =>\n    Option.isSome(gate)\n      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED || process.env.T3CODE_GOLD_STANDARD_BUILD === "1",',
     [SWITCH], SERVER_ALL),
    ("L09", "p1", "FLIP 2: a file that ships provides the test layer", S + "goldStandard/shipsGoldStandardOn.ts",
     None, SHIPS_LAYER, [SWITCH], [SWITCH]),
    ("L10", "p1", "a file that ships passes its own 'on' answer (no layer named)", S + "goldStandard/shipsOwnAnswer.ts",
     None, SHIPS_ANSWER, [SWITCH], [SWITCH]),
    ("L11", "p1", "the gate file itself exports an 'on' layer", GATE,
     "/** Reads the compiled build gate",
     "export const layerShippedOn = Layer.succeed(GoldStandardBuildGate, { enabled: true });\n\n/** Reads the compiled build gate",
     [SWITCH], [SWITCH]),
    ("L12", "p1", "FLIP 2 in a client package: packages/shared file names the gate", "packages/shared/src/shipsGoldStandardOn.ts",
     None, 'export const key = "t3/goldStandard/GoldStandardGate/GoldStandardBuildGate";\n', [SWITCH], [SWITCH]),
    ("M35", "p1", "gate is on when it cannot read settings", GATE,
     "    if (Option.isNone(settingsService)) return Effect.succeed(false);",
     "    if (Option.isNone(settingsService)) return Effect.succeed(true);", [SWITCH], SERVER_ALL),

    # ---- Orchestrator writes (Point 5 includes M09, M14, M15, M16) ----
    ("M09", "p1", "POINT 5: thread.create stores default while off", ORCH,
     '      command.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled);',
     '      command.interactionMode === "gold-standard" && false;', [RUNTIME], SERVER_ALL),
    ("M10", "p1", "thread.interaction-mode.set to gold is refused while off", ORCH,
     '      command.interactionMode === "gold-standard" &&\n      !(yield* isGoldStandardEnabled)\n    ) {',
     '      command.interactionMode === "gold-standard" &&\n      false\n    ) {', [RUNTIME], SERVER_ALL),
    ("M11", "p1", "fork stores default while off", ORCH,
     '      plannedTargetThread.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)',
     '      plannedTargetThread.interactionMode === "gold-standard" && false', [RUNTIME], SERVER_ALL),
    ("M12", "p1", "message dispatch rewrites a stored gold thread to default while off", ORCH,
     '    if (!dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {',
     "    if (false) {", [RUNTIME], SERVER_ALL),
    ("M13", "p1", "the turn says why (system notice) while off", ORCH,
     '    const goldStandardDowngraded =\n      !dispatchGoldStandardEnabled &&\n      (projection.thread.interactionMode === "gold-standard" ||\n        options?.goldStandardDowngraded === true);',
     "    const goldStandardDowngraded = false;", [RUNTIME], SERVER_ALL),
    ("M14", "p1", "POINT 5: delegated task child stores default while off", ORCH,
     '          !delegateGoldEnabled && command.interactionMode === "gold-standard"\n            ? "default"\n            : command.interactionMode,',
     "          command.interactionMode,", [RUNTIME], SERVER_ALL),

    # ---- What a provider runs ----
    ("M15", "p1", "POINT 5: a started turn records default, not gold, while off", S + "orchestration-v2/ProviderTurnStartService.ts",
     '        projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n          ? ("default" as const)\n          : projection.thread.interactionMode;',
     "        projection.thread.interactionMode;", [RUNTIME], SERVER_ALL),
    ("M16", "p1", "POINT 5: the provider is told default, not gold, while off (runtime policy)", S + "orchestration-v2/RuntimePolicy.ts",
     '          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n            ? ("default" as const)\n            : input.thread.interactionMode;',
     "          input.thread.interactionMode;", [POLICY, RUNTIME], SERVER_ALL),
    ("M22", "p1", "WebSocket status answers off when the service is absent", S + "ws.ts",
     'Effect.succeed({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Effect.succeed({ threadId: input.threadId, status: "on" as const, summary: null }),', [SWITCH], SERVER_ALL),
    ("M22b", "p1", "WebSocket status stream answers off when the service is absent", S + "ws.ts",
     'Stream.make({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Stream.make({ threadId: input.threadId, status: "on" as const, summary: null }),', [SWITCH], SERVER_ALL),

    # ---- Other original server gates ----
    ("M17", "p1", "thread import stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : input.interactionMode;',
     "      input.interactionMode;", [IMPORT], SERVER_ALL),
    ("M18", "p1", "legacy import stores default while off", S + "orchestration-v2/legacy/LegacyV1ThreadImporter.ts",
     '  if (value === "gold-standard" && goldStandardEnabled) return value;',
     '  if (value === "gold-standard") return value;', [LEGACY], SERVER_ALL),
    ("M19", "p1", "scheduled task launches as default while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '          active.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n            ? ("default" as const)\n            : active.interactionMode;',
     "          active.interactionMode;", [SCHED], SERVER_ALL),
    ("M20", "p1", "scheduled task save naming the mode is refused while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {',
     "      if (false) {", [SCHED], SERVER_ALL),
    ("M21", "p1", "sub-agent child never takes the parent's gold mode", "packages/provider-core/src/server/subagentProjection.ts",
     '      input.parentThread.interactionMode === "gold-standard"\n        ? "default"\n        : input.parentThread.interactionMode,',
     "      input.parentThread.interactionMode,", [SUBAGENT], SERVER_ALL),
    ("M01", "p1", "client settings patch omits goldStandardEnabled", "packages/contracts/src/settings.ts",
     '    "rememberCodexMcpToolApproval",\n    "goldStandardEnabled",\n',
     '    "rememberCodexMcpToolApproval",\n', [SWITCH], SERVER_ALL),
    ("M02", "p1", "setting defaults to off", "packages/contracts/src/settings.ts",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),", [SWITCH], SERVER_ALL),
    ("M03", "p1", "service refuses init/evaluate/... while off", GSS,
     "    (enabled) =>\n      enabled\n        ? Effect.void\n",
     "    (enabled) =>\n      enabled || true\n        ? Effect.void\n", [SWITCH], SERVER_ALL),
    ("M04", "p1", "service answers status off while off", GSS,
     '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }\n',
     "", [SWITCH], SERVER_ALL),
    ("M05", "p1", "no Gold Standard MCP tool registered while off", MCPHTTP,
     "    return enabled\n      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)\n      : Layer.empty;",
     "    return toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer);", [BUDGET], SERVER_ALL),
    ("M06", "p1", "MCP request scope reads a stored gold thread as default while off", MCPHTTP,
     '              shell?.interactionMode === "gold-standard" && !goldStandard\n                ? ("default" as const)\n                : shell?.interactionMode,',
     "              shell?.interactionMode,", [SWITCH], SERVER_ALL),
    ("M07", "p1", "tool visibility needs the switch on", S + "mcp/McpInvocationContext.ts",
     "    scope?.goldStandard === true &&\n    scope?.thread !== undefined &&",
     "    scope?.thread !== undefined &&", [SWITCH], SERVER_ALL),
    ("M08", "p1", "tool handler refuses while off", S + "mcp/toolkits/goldStandard/handlers.ts",
     "      if (scope.goldStandard !== true) {", "      if (false) {", [SWITCH], SERVER_ALL),
    ("M36", "p1", "MCP request scope takes the switch from the gate", MCPHTTP,
     "    goldStandard: isGoldStandardEnabled,\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));",
     "    goldStandard: Effect.succeed(true),\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));", [SWITCH], SERVER_ALL),

    # ---- Shared client helpers (part 2) ----
    ("M23", "p2", "client send mode falls back to default while off", IM,
     "  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE\n",
     "  return mode === GOLD_STANDARD_INTERACTION_MODE\n", [CLIENT, SWITCH], CLIENTS_ALL),
    ("M24", "p2", "client toggle does nothing while off", IM,
     '  if (!goldStandardEnabled) return "default";\n', "", [CLIENT, SWITCH], CLIENTS_ALL),
    ("M25", "p2", "typed /gold is a plain send while off", IM,
     '  if (!enabled) {\n    return {\n      kind: "send",\n      text: input.text,\n      interactionMode: sendMode,\n      modeChanged: false,\n    };\n  }\n',
     "", [CLIENT, SWITCH], CLIENTS_ALL),
    ("M26", "p2", "no unproved warning while off", IM,
     "  if (input.goldStandardEnabled !== true) return false;\n", "", [CLIENT, BANNER, SWITCH], CLIENTS_ALL),
    ("M27", "p2", "badge hidden while off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {\n    return HIDDEN_GOLD_STANDARD_BADGE;\n  }\n',
     "", [CLIENT, BANNER, SWITCH], CLIENTS_ALL),
    ("M27b", "p2", "badge hidden when the server answers off (stale client setting)", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {',
     "  if (input.goldStandardEnabled !== true) {", [CLIENT, BANNER], CLIENTS_ALL),
    ("M28", "p2", "clients read the setting (isGoldStandardFeatureEnabled)", IM,
     "  return settings?.goldStandardEnabled === true;", "  return true;", [CLIENT, SWITCH], CLIENTS_ALL),
    ("M29", "p2", "clients read the setting (goldStandardEnabledAtom)", "packages/client-runtime/src/state/server.ts",
     "?.goldStandardEnabled === true).pipe(", "?.goldStandardEnabled !== false).pipe(", [CLIENT], CLIENTS_ALL),

    # ---- Client surfaces (original) ----
    ("M31", "p2", "web chat view masks a stored gold mode and hides controls", CHATVIEW,
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M32", "p2", "web slash menu has no /gold row while off", "apps/web/src/components/chat/useComposerMenuItems.ts",
     '        ...(goldStandardEnabled\n          ? ([\n              {\n                id: "slash:gold",',
     '        ...(true\n          ? ([\n              {\n                id: "slash:gold",', CLIENTS_ALL, CLIENTS_ALL),
    ("M33", "p2", "mobile thread settings sheet has no Gold Standard row while off", "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M34", "p2", "mobile-nitro model picker has no Gold Standard row while off", "apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(config?.settings);\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M37", "p2", "mobile composer send reads the switch", "apps/mobile/src/state/use-thread-composer-state.ts",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(serverConfig?.settings);\n",
     "    const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M38", "p2", "mobile new task send reads the switch", "apps/mobile/src/features/threads/new-task-flow-provider.tsx",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(\n      (serverConfigs.get(selectedProject.environmentId) ?? selectedEnvironmentServerConfig)\n        ?.settings,\n    );\n",
     "    const goldStandardEnabled = true;\n", [MOBILE_FLOW], CLIENTS_ALL),
    ("M39", "p2", "mobile-nitro thread send reads the switch", "apps/mobile-nitro/src/state/threads.ts",
     "  const goldStandardEnabled = appAtomRegistry.get(\n    serverEnvironment.goldStandardEnabledAtom(input.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M40", "p2", "mobile-nitro new chat reads the switch", "apps/mobile-nitro/src/state/newChat.ts",
     "    goldStandardEnabled: isGoldStandardFeatureEnabled(config?.settings),",
     "    goldStandardEnabled: true,", CLIENTS_ALL, CLIENTS_ALL),
    ("M42", "p2", "mobile status strip reads the switch", "apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M43", "p2", "mobile-nitro status card reads the switch", "apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.threadRef.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS_ALL, CLIENTS_ALL),
    ("M44", "p2", "web command palette entry only while on", CHATVIEW,
     "      ...(goldStandardEnabled ? { toggleGoldStandard: desktopToggleGoldStandardStable } : {}),",
     "      ...{ toggleGoldStandard: desktopToggleGoldStandardStable },", CLIENTS_ALL, CLIENTS_ALL),
    ("M45", "p2", "web permissions menu toggle only while on", CHATVIEW,
     "    onInteractionModeChange: goldStandardEnabled ? handleInteractionModeChangeStable : undefined,",
     "    onInteractionModeChange: handleInteractionModeChangeStable,", CLIENTS_ALL, CLIENTS_ALL),

    # ---- Part B: 37 newly added Stage 1 gates (G01..G37) ----
    ("G01", "p2", "writeSettingsAtomically clamps and drops goldStandardEnabled on disk save", SETTINGS,
     "      const clampedSettings = clampGoldStandard(settings);",
     "      const clampedSettings = settings;", [SWITCH], SERVER_ALL),
    ("G02", "p2", "loadSettingsFromDisk scrubs stale goldStandardEnabled on startup/reload", SETTINGS,
     "    const hasStaleGoldStandardEnabled =\n      settingsFileTrusted && !goldStandardBuildEnabled && migrated.goldStandardEnabled === true;",
     "    const hasStaleGoldStandardEnabled = false;", [SWITCH], SERVER_ALL),
    ("G03", "p2", "updateAndPersistSettings clamps next before persisting", SETTINGS,
     "        const next = clampGoldStandard(yield* normalizeServerSettings(persisted.settings));",
     "        const next = yield* normalizeServerSettings(persisted.settings);", [SWITCH], SERVER_ALL),
    ("G04", "p2", "cli/theme.ts updateSettingsFile scrubs goldStandardEnabled while build gate off", S + "cli/theme.ts",
     '      !buildEnabled && "goldStandardEnabled" in rawUpdated\n        ? (({ goldStandardEnabled: _scrubbed, ...rest }) => rest)(rawUpdated)\n        : rawUpdated;',
     "      rawUpdated;", [THEME], SERVER_ALL),
    ("G05", "p2", "GoldStandardService.subscribeForThread short-circuits without subscription while build off", GSS,
     '    if (!buildEnabled) {\n      return Stream.make({ threadId, status: "off" as const, summary: null });\n    }',
     "    if (false) {}", [SWITCH], SERVER_ALL),
    ("G06", "p2", "EventSink sanitizes copied gold-standard non-mode thread events", S + "orchestration-v2/EventSink.ts",
     '        if (rows[0]?.mode === "gold-standard") {\n          return {\n            ...event,\n            payload: {\n              ...event.payload,\n              interactionMode: "default" as const,\n            },\n          } as OrchestrationV2DomainEvent;\n        }',
     "        if (false) {}", [RUNTIME, PROJECT, LEGACY], SERVER_ALL),
    ("G07", "p2", "EventSink sanitizes copied gold-standard run-attempt.updated startedModes", S + "orchestration-v2/EventSink.ts",
     '        if (rows[0]?.mode === "gold-standard") {\n          return {\n            ...event,\n            payload: {\n              ...event.payload,\n              startedModes: {\n                ...event.payload.startedModes,\n                interactionMode: "default" as const,\n              },\n            },\n          };\n        }',
     "        if (false) {}", [RUNTIME, PROJECT], SERVER_ALL),
    ("G08", "p2", "Orchestrator steer_active emits gold-standard downgrade system_notice", ORCH,
     '      if (shouldEmitGoldStandardDowngradeNotice) {\n        const steerNow = yield* DateTime.now;',
     "      if (false) {\n        const steerNow = yield* DateTime.now;", [RUNTIME], SERVER_ALL),
    ("G09", "p2", "Orchestrator delegated_task.request passes goldStandardDowngraded to child dispatch", ORCH,
     '        !delegateGoldEnabled && command.interactionMode === "gold-standard"\n          ? { goldStandardDowngraded: true }\n          : undefined,',
     "        undefined,", [RUNTIME], SERVER_ALL),
    ("G10", "p2", "Orchestrator thread.create forwards GoldStandardDowngradeNoticeRequested context", ORCH,
     "        const downgradeNoticeRequested =\n          !(yield* isGoldStandardEnabled) && (yield* GoldStandardDowngradeNoticeRequested);",
     "        const downgradeNoticeRequested = false;", [SCHED, IMPORT], SERVER_ALL),
    ("G11", "p2", "ProviderEventIngestor downgrades offered gold-standard new thread to default", S + "orchestration-v2/ProviderEventIngestor.ts",
     '                offered.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n                  ? { ...offered, interactionMode: "default" as const }\n                  : offered;',
     "                offered;", SERVER_ALL, SERVER_ALL),
    ("G12", "p2", "ProviderSwitchService downgrades stored gold-standard before transition decision", S + "orchestration-v2/ProviderSwitchService.ts",
     '            projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n              ? ("default" as const)\n              : projection.thread.interactionMode;',
     "            projection.thread.interactionMode;", [PSWITCH], SERVER_ALL),
    ("G13", "p2", "RuntimePolicy layerEnforcingCeiling downgrades resolved gold-standard to default", S + "orchestration-v2/RuntimePolicy.ts",
     '        if (resolved.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {\n          return { ...resolved, interactionMode: "default" as const };\n        }',
     "        if (false) {}", [POLICY], SERVER_ALL),
    ("G14", "p2", "ThreadImportService provides GoldStandardDowngradeNoticeRequested on continuation", S + "orchestration-v2/ThreadImportService.ts",
     "            Effect.provideService(GoldStandardDowngradeNoticeRequested, goldStandardDowngraded),",
     "            Effect.provideService(GoldStandardDowngradeNoticeRequested, false),", [IMPORT], SERVER_ALL),
    ("G15", "p2", "ThreadManagementService masks stored gold-standard in DispatchModeLimit.refused", S + "orchestration-v2/ThreadManagementService.ts",
     '      !enabled && mode === "gold-standard" ? ("default" as const) : mode,',
     "      mode,", SERVER_ALL, SERVER_ALL),
    ("G16", "p2", "OrchestratorMcpService listItemFromShell masks stored gold-standard on t3_thread_list", S + "mcp/OrchestratorMcpService.ts",
     '      shell.interactionMode === "gold-standard" && !goldStandardEnabled\n        ? "default"\n        : shell.interactionMode,',
     "      shell.interactionMode,", [MCPSCHED], SERVER_ALL),
    ("G17", "p2", "OrchestratorMcpService threadDetail masks stored gold-standard on t3_thread_read", S + "mcp/OrchestratorMcpService.ts",
     '      projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n        ? "default"\n        : projection.thread.interactionMode,',
     "      projection.thread.interactionMode,", [MCPSCHED], SERVER_ALL),
    ("G18", "p2", "OrchestratorMcpService loadCaller masks stored gold-standard parent in limits", S + "mcp/OrchestratorMcpService.ts",
     '      parent.thread.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : parent.thread.interactionMode;',
     "      parent.thread.interactionMode;", [MCPSCHED], SERVER_ALL),
    ("G19", "p2", "OrchestratorMcpService updateScheduledTask downgrades preexisting gold-standard task", S + "mcp/OrchestratorMcpService.ts",
     '            existing.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n              ? "default"\n              : existing.interactionMode,',
     "            existing.interactionMode,", [MCPSCHED], SERVER_ALL),
    ("G20", "p2", "threadAccess.loadCaller masks stored gold-standard caller mode", S + "mcp/threadAccess.ts",
     '    !goldEnabled && caller.interactionMode === "gold-standard" ? "default" : caller.interactionMode;',
     "    caller.interactionMode;", [MCPSCHED], SERVER_ALL),
    ("G21", "p2", "threadAccess.assertTargetWithinLimits masks stored gold-standard in limits/target/message", S + "mcp/threadAccess.ts",
     '    !goldEnabled && target.interactionMode === "gold-standard" ? "default" : target.interactionMode;',
     "    target.interactionMode;", [MCPSCHED], SERVER_ALL),
    ("G22", "p2", "t3_thread_configure read masks stored gold-standard to default", S + "mcp/toolkits/thread/handlers.ts",
     '            thread.interactionMode === "gold-standard" && !goldStandardEnabled\n              ? ("default" as const)\n              : thread.interactionMode,',
     "            thread.interactionMode,", [MCPSCHED], SERVER_ALL),
    ("G23", "p2", "PeerMcpClient downgrades gold-standard in T3-Mode-Limit header and outgoing peer args", S + "peer/PeerMcpClient.ts",
     "      const goldEnabled = yield* isGoldStandardEnabled;",
     "      const goldEnabled = true;", [PEERMCP], SERVER_ALL),
    ("G24", "p2", "RemoteDelegation downgrades parent/requested gold-standard before delegating to peer", S + "peer/RemoteDelegation.ts",
     "      const goldStandardEnabled = yield* isGoldStandardEnabled;",
     "      const goldStandardEnabled = true;", [REMOTEDEL], SERVER_ALL),
    ("G25", "p2", "ThreadHandoff downgrades stored gold-standard before sending t3_thread_import", S + "peer/handoff/ThreadHandoff.ts",
     '          thread.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n            ? ("default" as const)\n            : thread.interactionMode,',
     "          thread.interactionMode,", [HANDOFF], SERVER_ALL),
    ("G26", "p2", "linkThreadHttp streamRoute masks stored gold-standard in linked thread stream", S + "peer/linkThreadHttp.ts",
     "          Stream.map((item) => (goldEnabled ? item : maskLinkedThreadStreamItem(item))),",
     "          Stream.map((item) => item),", [PEERRELAY], SERVER_ALL),
    ("G27", "p2", "AgentSessionImporter downgrades stored gold-standard before adapter.openSession", S + "project/AgentSessionImporter.ts",
     '      thread.interactionMode === "gold-standard" && !openGoldStandardEnabled\n        ? ("default" as const)\n        : thread.interactionMode;',
     "      thread.interactionMode;", [AGENTSESS], SERVER_ALL),
    ("G28", "p2", "ScheduledTaskService provides GoldStandardDowngradeNoticeRequested on new-thread launch", S + "scheduledTasks/ScheduledTaskService.ts",
     "                          GoldStandardDowngradeNoticeRequested,\n                          goldStandardDowngraded,",
     "                          GoldStandardDowngradeNoticeRequested,\n                          false,", [SCHED], SERVER_ALL),
    ("G29", "p2", "ScheduledTaskService.upsert downgrades preexisting gold-standard task on edit", S + "scheduledTasks/ScheduledTaskService.ts",
     '        effectiveSaveInteractionMode = "default";',
     '        effectiveSaveInteractionMode = "gold-standard";', [SCHED], SERVER_ALL),
    ("G30", "p2", "effectiveThreadInteractionMode downgrades gold-standard to default while off", IM,
     '  if (mode === GOLD_STANDARD_INTERACTION_MODE && !goldStandardEnabled) {\n    return "default";\n  }',
     "  if (false) {}", [CLIENT, SWITCH], CLIENTS_ALL),
    ("G31", "p2", "resumeThread downgrades stale gold-standard interactionMode to default while off", "packages/client-runtime/src/state/resumeThread.ts",
     "  const interactionMode = effectiveThreadInteractionMode(\n    input.interactionMode,\n    input.goldStandardEnabled === true,\n  );",
     "  const interactionMode = input.interactionMode;", [RESUME], CLIENTS_ALL),
    ("G32", "p2", "mobile thread-outbox resolveQueuedThreadSettings downgrades stale gold-standard", "apps/mobile/src/state/thread-outbox-model.ts",
     "    interactionMode: effectiveThreadInteractionMode(\n      resolveProviderInteractionMode(provider, message.interactionMode ?? thread.interactionMode),\n      goldStandardEnabled,\n    ),",
     "    interactionMode: resolveProviderInteractionMode(provider, message.interactionMode ?? thread.interactionMode),",
     [MOBILE_OUTBOX], CLIENTS_ALL),
    ("G33", "p2", "web useDesktopControlHandler downgrades stored gold-standard via effectiveThreadInteractionMode", "apps/web/src/hooks/useDesktopControlHandler.ts",
     "            interactionMode: effectiveThreadInteractionMode(\n              thread?.interactionMode,\n              isGoldStandardFeatureEnabled(\n                appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId)?.settings,\n              ),\n            ),",
     '            interactionMode: thread?.interactionMode ?? "default",', CLIENTS_ALL, CLIENTS_ALL),
    ("G34", "p2", "web useHandleNewThread downgrades carried gold-standard via effectiveThreadInteractionMode", "apps/web/src/hooks/useHandleNewThread.ts",
     "        : effectiveThreadInteractionMode(\n            rawCarryInteractionMode,\n            isGoldStandardFeatureEnabled(targetServerSettings),\n          );",
     "        : rawCarryInteractionMode;", CLIENTS_ALL, CLIENTS_ALL),
    ("G35", "p2", "web ChatView skips useGoldStandardThreadRun subscription while off", CHATVIEW,
     "    goldStandardEnabled && isServerThread ? activeThreadId : null,",
     "    isServerThread ? activeThreadId : null,", CLIENTS_ALL, CLIENTS_ALL),
    ("G36", "p2", "web ChatView queue send passes goldStandardEnabled to resolveUserSendInteractionMode", CHATVIEW,
     "        interactionMode: resolveUserSendInteractionMode(interactionMode, goldStandardEnabled),",
     "        interactionMode: interactionMode,", CLIENTS_ALL, CLIENTS_ALL),
    ("G37", "p2", "mobile-nitro NewChatScreen reads goldStandardEnabledAtom for /gold submission", "apps/mobile-nitro/src/features/newChat/NewChatScreen.tsx",
     "        goldStandardEnabled: appAtomRegistry.get(\n          serverEnvironment.goldStandardEnabledAtom(threadRef.environmentId),\n        ),",
     "        goldStandardEnabled: true,", CLIENTS_ALL, CLIENTS_ALL),
]

OUT = "/tmp/sr-neon3"
ANSI = re.compile(r"\x1b\[[0-9;]*m")
FORCE_FULL = {"L01", "L09", "L12"}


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
    print("CHECK", "FAILED" if bad else "OK", f"({len(MUTATIONS)} gates, bad={bad})")
    return 1 if bad else 0


def run_tests(tests, label):
    os.makedirs(OUT, exist_ok=True)
    report = f"{OUT}/mut-{label}.json"
    if os.path.exists(report):
        os.remove(report)
    proc = subprocess.run(
        [
            "pnpm", "exec", "vp", "test", "run", *tests,
            "--reporter=default", "--reporter=json", f"--outputFile.json={report}",
        ],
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
                msg = str(file.get("message", "")).splitlines()[0][:160] if file.get("message") else ""
                file_fails.add(f"{rel.split('/')[-1]} > (file failed to load) {msg}")
    except Exception as error:
        file_fails.add(f"(no json report: {str(error)[:120]})")
    tests_line = next(
        (line.strip() for line in out.splitlines() if re.match(r"\s*Tests\s", line)),
        "no Tests line",
    )
    return {
        "code": proc.returncode,
        "failed": failed | file_fails,
        "total": total,
        "line": tests_line,
        "parsed": parsed,
        "tail": " | ".join(out.strip().splitlines()[-4:])[:400],
    }


def run(groups):
    selected = [m for m in MUTATIONS if "all" in groups or m[1] in groups]
    # Run ONE baseline of EVERY file needed by selected mutations (fast & sound).
    all_files = sorted({f for m in selected for f in m[7]})
    base = run_tests(all_files, "baseline")
    print(
        f"BASELINE exit={base['code']} total={base['total']} failing={len(base['failed'])} files={len(all_files)}",
        flush=True,
    )
    print(f"    {base['line']}", flush=True)
    for name in sorted(base["failed"])[:20]:
        print(f"    baseline-fail: {name[:230]}", flush=True)

    counts = {"RED": 0, "GREEN": 0, "ERROR": 0, "NOT-APPLIED": 0}
    for mid, group, what, path, old, new, fast_t, full_t in selected:
        if count_matches(path, old) != 1:
            counts["NOT-APPLIED"] += 1
            print(f"MUT {mid} NOT-APPLIED (matches={count_matches(path, old)}) :: {what}", flush=True)
            continue
        original = None if old is None else open(path).read()
        open(path, "w").write(new if old is None else original.replace(old, new))
        try:
            if mid in FORCE_FULL:
                result = run_tests(full_t, mid)
                new_fails = sorted(result["failed"] - base["failed"])
            else:
                result = run_tests(fast_t, f"{mid}-fast")
                new_fails = sorted(result["failed"] - base["failed"])
                if not new_fails and set(full_t) - set(fast_t):
                    rest = [f for f in full_t if f not in set(fast_t)]
                    result = run_tests(rest, f"{mid}-rest")
                    new_fails = sorted(result["failed"] - base["failed"])
        finally:
            if original is None:
                if os.path.exists(path):
                    os.remove(path)
            else:
                open(path, "w").write(original)

        if new_fails:
            verdict = "RED"
        elif result["code"] != 0 and not result["parsed"]:
            verdict = "ERROR"
        else:
            verdict = "GREEN"
        counts[verdict] += 1
        print(
            f"MUT {mid} {verdict} exit={result['code']} newly-failing={len(new_fails)} :: {what} :: {path}",
            flush=True,
        )
        cap = 50 if mid in FORCE_FULL else 6
        for name in new_fails[:cap]:
            print(f"    fails: {name[:230]}", flush=True)
        if len(new_fails) > cap:
            print(f"    (+{len(new_fails) - cap} more)", flush=True)
        if verdict == "ERROR":
            print(f"    (last output) {result['tail']}", flush=True)

    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print(f"SUMMARY {json.dumps(counts)}", flush=True)
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    print("DONE (red lines above are the expected result of taking a gate out)", flush=True)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(check() if args == ["--check"] else run(set(args)))
