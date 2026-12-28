#!/usr/bin/env python3
"""Review probe for #4313 stage 1 (scratch branch only, never merge).

Takes one gate out at a time, runs the builder's tests, and prints RED (a builder test that
passes untouched now fails) or GREEN (no builder test notices), then puts the gate back.
Started from origin/scratch/sr4313-fable-mutate:.sr4313/mutate.py; five patterns repaired for
STAGE1 (M09 M10 M11 M35 M36), the lock's own gates (L01..L12) and more client gates added.

usage: mutate.py --check | mutate.py <group> [<group> ...]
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
CLIENT = "packages/client-runtime/src/interactionMode.test.ts"
BANNER = "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"
MOBILE_FLOW = "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx"
MOBILE_PERMS = "apps/mobile/src/state/thread-task-permissions.test.ts"

# Every test file the #4313 commits add or change (BASE..STAGE1), plus the two mobile suites.
SERVER = [SWITCH, RUNTIME, BUDGET, SCHED, IMPORT, LEGACY, SUBAGENT, SERVICE, RUNNER, PASS3, POLICY]
CLIENTS = [CLIENT, BANNER, SWITCH, MOBILE_FLOW, MOBILE_PERMS]
EVERY = SERVER + [CLIENT, BANNER, MOBILE_FLOW, MOBILE_PERMS]

ORCH = S + "orchestration-v2/Orchestrator.ts"
GSS = S + "goldStandard/GoldStandardService.ts"
GATE = S + "goldStandard/GoldStandardGate.ts"
SETTINGS = S + "serverSettings.ts"
MCPHTTP = S + "mcp/McpHttpServer.ts"
IM = "packages/client-runtime/src/interactionMode.ts"
CHATVIEW = "apps/web/src/components/ChatView.tsx"

# fable3: repaired for STAGE1 c80daf7 (L05 L06 L07): the exits now call a clamper.
EFFECTIVE_REAL = "    return clampGoldStandard(resolved);\n"
EFFECTIVE_TEST = "    return clampGoldStandardTest(resolved);\n"
EFFECTIVE_DISK = "  return yield* GoldStandardGate.clampGoldStandardSettings(locked);\n"

SHIPS_LAYER = (
    'import * as GoldStandardGate from "./GoldStandardGate.ts";\n\n'
    "export const layerGoldStandardOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);\n"
)
SHIPS_ANSWER = (
    'import { isGoldStandardEnabledForSettings } from "./GoldStandardGate.ts";\n\n'
    "export const goldStandardOn = (settings: { readonly goldStandardEnabled: boolean }) =>\n"
    "  isGoldStandardEnabledForSettings(settings, true);\n"
)

# (id, group, what the gate does, file, old, new, tests). old=None creates the file with `new`.
MUTATIONS = [
    # ---- the lock itself (new in this review) ----
    ("L01", "l1", "FLIP 1: the compiled constant is true", GATE,
     "export const GOLD_STANDARD_BUILD_ENABLED = false;", "export const GOLD_STANDARD_BUILD_ENABLED = true;", EVERY),
    ("L02", "l1", "the build reader answers true without the constant", GATE,
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : GOLD_STANDARD_BUILD_ENABLED),",
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : true),", SERVER),
    ("L03", "l1", "the two-key function drops the build key", GATE,
     "  return buildEnabled === true && settings?.goldStandardEnabled === true;",
     "  return settings?.goldStandardEnabled === true;", SERVER),
    ("L04", "l1", "the server gate skips the build check", GATE,
     "    if (!buildEnabled) return Effect.succeed(false);\n", "", SERVER),
    ("L05", "l2", "real settings service hands out the stored value", SETTINGS,
     EFFECTIVE_REAL, "    return resolved;\n", SERVER),
    ("L06", "l2", "readServerSettingsFromDisk hands out the stored value", SETTINGS,
     EFFECTIVE_DISK, "  return locked;\n", SERVER),
    ("L07", "l2", "test settings service hands out the stored value", SETTINGS,
     EFFECTIVE_TEST, "    return resolved;\n", SERVER),
    ("L08", "l2", "the build reader also takes an environment variable", GATE,
     "(gate) => (Option.isSome(gate) ? gate.value.enabled : GOLD_STANDARD_BUILD_ENABLED),",
     '(gate) =>\n    Option.isSome(gate)\n      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED || process.env.T3CODE_GOLD_STANDARD_BUILD === "1",', SERVER),
    ("L09", "l3", "FLIP 2: a file that ships provides the test layer", S + "goldStandard/shipsGoldStandardOn.ts",
     None, SHIPS_LAYER, [SWITCH]),
    ("L10", "l3", "a file that ships passes its own 'on' answer (no layer named)", S + "goldStandard/shipsOwnAnswer.ts",
     None, SHIPS_ANSWER, [SWITCH]),
    ("L11", "l3", "the gate file itself exports an 'on' layer", GATE,
     "/** Reads the compiled build gate",
     "export const layerShippedOn = Layer.succeed(GoldStandardBuildGate, { enabled: true });\n\n/** Reads the compiled build gate", [SWITCH]),
    ("L12", "l3", "FLIP 2 in a client package: packages/shared file names the gate", "packages/shared/src/shipsGoldStandardOn.ts",
     None, 'export const key = "t3/goldStandard/GoldStandardGate/GoldStandardBuildGate";\n', [SWITCH]),
    ("M35", "l3", "gate is on when it cannot read settings (moved into GoldStandardGate.ts)", GATE,
     "    if (Option.isNone(settingsService)) return Effect.succeed(false);", "    if (Option.isNone(settingsService)) return Effect.succeed(true);", SERVER),

    # ---- group a: orchestrator writes (M09 M10 M11 repaired for STAGE1) ----
    ("M09", "a", "thread.create stores default while off", ORCH,
     '      command.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled);',
     '      command.interactionMode === "gold-standard" && false;', SERVER),
    ("M10", "a", "thread.interaction-mode.set to gold is refused while off", ORCH,
     '      command.interactionMode === "gold-standard" &&\n      !(yield* isGoldStandardEnabled)\n    ) {',
     '      command.interactionMode === "gold-standard" &&\n      false\n    ) {', SERVER),
    ("M11", "a", "fork stores default while off", ORCH,
     '      plannedTargetThread.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)',
     '      plannedTargetThread.interactionMode === "gold-standard" && false', SERVER),
    ("M12", "a2", "message dispatch rewrites a stored gold thread to default while off", ORCH,
     '    if (!dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {', "    if (false) {", SERVER),
    ("M13", "a2", "the turn says why (system notice) while off", ORCH,
     '    const goldStandardDowngraded =\n      !dispatchGoldStandardEnabled &&\n      (projection.thread.interactionMode === "gold-standard" ||\n        options?.goldStandardDowngraded === true);',
     "    const goldStandardDowngraded = false;", SERVER),
    ("M14", "a2", "delegated task child stores default while off", ORCH,
     '          !delegateGoldEnabled && command.interactionMode === "gold-standard"\n            ? "default"\n            : command.interactionMode,',
     "          command.interactionMode,", SERVER),

    # ---- group d: what a provider runs ----
    ("M15", "d", "a started turn records default, not gold, while off", S + "orchestration-v2/ProviderTurnStartService.ts",
     '        projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n          ? ("default" as const)\n          : projection.thread.interactionMode;',
     "        projection.thread.interactionMode;", SERVER),
    ("M16", "d", "the provider is told default, not gold, while off (runtime policy)", S + "orchestration-v2/RuntimePolicy.ts",
     '          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n            ? ("default" as const)\n            : input.thread.interactionMode;',
     "          input.thread.interactionMode;", SERVER),
    ("M22", "d", "WebSocket status answers off when the service is absent", S + "ws.ts",
     'Effect.succeed({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Effect.succeed({ threadId: input.threadId, status: "on" as const, summary: null }),', SERVER),
    ("M22b", "d", "WebSocket status stream answers off when the service is absent", S + "ws.ts",
     'Stream.make({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Stream.make({ threadId: input.threadId, status: "on" as const, summary: null }),', SERVER),

    # ---- group b: other server gates ----
    ("M17", "b", "thread import stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : input.interactionMode;',
     "      input.interactionMode;", SERVER),
    ("M18", "b", "legacy import stores default while off", S + "orchestration-v2/legacy/LegacyV1ThreadImporter.ts",
     '  if (value === "gold-standard" && goldStandardEnabled) return value;', '  if (value === "gold-standard") return value;', SERVER),
    ("M19", "b", "scheduled task launches as default while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '          active.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n            ? ("default" as const)\n            : active.interactionMode;',
     "          active.interactionMode;", SERVER),
    ("M20", "b", "scheduled task save naming the mode is refused while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {', "      if (false) {", SERVER),
    ("M21", "b2", "sub-agent child never takes the parent's gold mode", "packages/provider-core/src/server/subagentProjection.ts",
     '      input.parentThread.interactionMode === "gold-standard"\n        ? "default"\n        : input.parentThread.interactionMode,',
     "      input.parentThread.interactionMode,", SERVER),
    ("M01", "b2", "client settings patch omits goldStandardEnabled", "packages/contracts/src/settings.ts",
     '    "rememberCodexMcpToolApproval",\n    "goldStandardEnabled",\n', '    "rememberCodexMcpToolApproval",\n', SERVER),
    ("M02", "b2", "setting defaults to off", "packages/contracts/src/settings.ts",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),", SERVER),
    ("M03", "b2", "service refuses init/evaluate/... while off", GSS,
     "    (enabled) =>\n      enabled\n        ? Effect.void\n", "    (enabled) =>\n      enabled || true\n        ? Effect.void\n", SERVER),
    ("M04", "c", "service answers status off while off", GSS,
     '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }\n', "", SERVER),
    ("M05", "c", "no Gold Standard MCP tool registered while off", MCPHTTP,
     "    return enabled\n      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)\n      : Layer.empty;",
     "    return toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer);", SERVER),
    ("M06", "c", "MCP request scope reads a stored gold thread as default while off", MCPHTTP,
     '              shell?.interactionMode === "gold-standard" && !goldStandard\n                ? ("default" as const)\n                : shell?.interactionMode,',
     "              shell?.interactionMode,", SERVER),
    ("M07", "c", "tool visibility needs the switch on", S + "mcp/McpInvocationContext.ts",
     "    scope?.goldStandard === true &&\n    scope?.thread !== undefined &&", "    scope?.thread !== undefined &&", SERVER),
    ("M08", "c2", "tool handler refuses while off", S + "mcp/toolkits/goldStandard/handlers.ts",
     "      if (scope.goldStandard !== true) {", "      if (false) {", SERVER),
    ("M36", "c2", "MCP request scope takes the switch from the gate (repaired)", MCPHTTP,
     "    goldStandard: isGoldStandardEnabled,\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));",
     "    goldStandard: Effect.succeed(true),\n  }).pipe(Effect.map(({ base, goldStandard }) => ({ ...base, goldStandard })));", SERVER),

    # ---- group e: shared client helpers ----
    ("M23", "e", "client send mode falls back to default while off", IM,
     "  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE\n", "  return mode === GOLD_STANDARD_INTERACTION_MODE\n", CLIENTS),
    ("M24", "e", "client toggle does nothing while off", IM, '  if (!goldStandardEnabled) return "default";\n', "", CLIENTS),
    ("M25", "e", "typed /gold is a plain send while off", IM,
     '  if (!enabled) {\n    return {\n      kind: "send",\n      text: input.text,\n      interactionMode: sendMode,\n      modeChanged: false,\n    };\n  }\n', "", CLIENTS),
    ("M26", "e", "no unproved warning while off", IM, "  if (input.goldStandardEnabled !== true) return false;\n", "", CLIENTS),
    ("M27", "e", "badge hidden while off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {\n    return HIDDEN_GOLD_STANDARD_BADGE;\n  }\n', "", CLIENTS),
    ("M27b", "e", "badge hidden when the server answers off (stale client setting)", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {', "  if (input.goldStandardEnabled !== true) {", CLIENTS),
    ("M28", "e", "clients read the setting (isGoldStandardFeatureEnabled)", IM,
     "  return settings?.goldStandardEnabled === true;", "  return true;", CLIENTS),
    ("M29", "e", "clients read the setting (goldStandardEnabledAtom)", "packages/client-runtime/src/state/server.ts",
     "?.goldStandardEnabled === true).pipe(", "?.goldStandardEnabled !== false).pipe(", CLIENTS),

    # ---- group f: client surfaces ----
    ("M31", "f", "web chat view masks a stored gold mode and hides controls", CHATVIEW,
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M32", "f", "web slash menu has no /gold row while off", "apps/web/src/components/chat/useComposerMenuItems.ts",
     '        ...(goldStandardEnabled\n          ? ([\n              {\n                id: "slash:gold",', '        ...(true\n          ? ([\n              {\n                id: "slash:gold",', CLIENTS),
    ("M33", "f", "mobile thread settings sheet has no Gold Standard row while off", "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M34", "f", "mobile-nitro model picker has no Gold Standard row while off", "apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(config?.settings);\n", "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M37", "f", "mobile composer send reads the switch (changed in stage 1)", "apps/mobile/src/state/use-thread-composer-state.ts",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(serverConfig?.settings);\n", "    const goldStandardEnabled = true;\n", CLIENTS),
    ("M38", "f", "mobile new task send reads the switch (changed in stage 1)", "apps/mobile/src/features/threads/new-task-flow-provider.tsx",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(\n      (serverConfigs.get(selectedProject.environmentId) ?? selectedEnvironmentServerConfig)\n        ?.settings,\n    );\n",
     "    const goldStandardEnabled = true;\n", CLIENTS),
    ("M39", "f2", "mobile-nitro thread send reads the switch", "apps/mobile-nitro/src/state/threads.ts",
     "  const goldStandardEnabled = appAtomRegistry.get(\n    serverEnvironment.goldStandardEnabledAtom(input.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M40", "f2", "mobile-nitro new chat reads the switch", "apps/mobile-nitro/src/state/newChat.ts",
     "    goldStandardEnabled: isGoldStandardFeatureEnabled(config?.settings),", "    goldStandardEnabled: true,", CLIENTS),
    ("M42", "f2", "mobile status strip reads the switch", "apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M43", "f2", "mobile-nitro status card reads the switch", "apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.threadRef.environmentId),\n  );\n",
     "  const goldStandardEnabled = true;\n", CLIENTS),
    ("M44", "f2", "web command palette entry only while on", CHATVIEW,
     "      ...(goldStandardEnabled ? { toggleGoldStandard: desktopToggleGoldStandardStable } : {}),",
     "      ...{ toggleGoldStandard: desktopToggleGoldStandardStable },", CLIENTS),
    ("M45", "f2", "web permissions menu toggle only while on", CHATVIEW,
     "    onInteractionModeChange: goldStandardEnabled ? handleInteractionModeChangeStable : undefined,",
     "    onInteractionModeChange: handleInteractionModeChangeStable,", CLIENTS),
]

OUT = "/tmp/sr"
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def count_matches(path, old):
    if old is None:
        return 0 if os.path.exists(path) else 1
    if not os.path.exists(path):
        return 0
    return open(path).read().count(old)


def check():
    bad = 0
    for mid, group, what, path, old, new, tests in MUTATIONS:
        count = count_matches(path, old)
        if count != 1:
            bad += 1
        print(f"{mid} group={group} matches={count} {path}")
    print("CHECK", "FAILED" if bad else "OK", f"({len(MUTATIONS)} gates)")
    return 1 if bad else 0


# ---------------------------------------------------------------- fable3 additions
SERVER_ALL = SERVER + [S + f for f in (
    "cli/theme.test.ts", "mcp/OrchestratorMcpService.schedules.test.ts",
    "orchestration-v2/ProviderSwitchService.test.ts", "peer/PeerMcpClient.test.ts",
    "peer/PeerThreadRelay.test.ts", "peer/RemoteDelegation.test.ts",
    "peer/handoff/ThreadHandoff.test.ts", "project/AgentSessionImporter.test.ts",
    "project/ProjectService.test.ts",
)]
CLIENTS_ALL = CLIENTS + ["packages/client-runtime/src/state/resumeThread.test.ts",
                         "apps/mobile/src/state/thread-outbox.test.ts"]
MCPSVC = S + "mcp/OrchestratorMcpService.ts"
ACCESS = S + "mcp/threadAccess.ts"
SINK = S + "orchestration-v2/EventSink.ts"
REMOTE = S + "peer/RemoteDelegation.ts"
PEERC = S + "peer/PeerMcpClient.ts"
T = ' ? ("default" as const)'
GS = '"gold-standard"'
NEW = [
    ("N01", "n1", "a save writes the stored value to disk unclamped", SETTINGS,
     "      const clampedSettings = clampGoldStandard(settings);", "      const clampedSettings = settings;"),
    ("N02", "n1", "a save keeps the patched value in memory unclamped", SETTINGS,
     "        const next = clampGoldStandard(yield* normalizeServerSettings(persisted.settings));",
     "        const next = yield* normalizeServerSettings(persisted.settings);"),
    ("N03", "n1", "a stored true is not scrubbed from disk at load", SETTINGS,
     "      settingsFileTrusted && !goldStandardBuildEnabled && migrated.goldStandardEnabled === true;", "      false;"),
    ("N04", "n1", "event sink lets a thread copy carrying the mode through", SINK,
     "        GoldStandardGate.isNonModeThreadCopyEvent(event) &&\n", "        false &&\n"),
    ("N05", "n1", "event sink lets a run attempt copy carrying the mode through", SINK,
     '        event.type === "run-attempt.updated" &&\n        event.payload.startedModes?.interactionMode === "gold-standard"\n',
     "        false\n"),
    ("N06", "n1", "provider switch carries a stored gold mode to the new provider", S + "orchestration-v2/ProviderSwitchService.ts",
     f"            projection.thread.interactionMode === {GS} && !goldStandardEnabled\n             {T}\n              : projection.thread.interactionMode;",
     "            projection.thread.interactionMode;"),
    ("N07", "n1", "a provider-offered thread is stored with the mode", S + "orchestration-v2/ProviderEventIngestor.ts",
     f"                offered.interactionMode === {GS} && !(yield* isGoldStandardEnabled)\n"
     '                  ? { ...offered, interactionMode: "default" as const }\n                  : offered;',
     "                offered;"),
    ("N08", "n1", "thread management (copy, side chat) keeps the mode", S + "orchestration-v2/ThreadManagementService.ts",
     f"      !enabled && mode === {GS} ? (\"default\" as const) : mode,", "      mode,"),
    ("N09", "n1", "opening an imported agent session keeps the mode", S + "project/AgentSessionImporter.ts",
     f"      thread.interactionMode === {GS} && !openGoldStandardEnabled\n       {T}\n        : thread.interactionMode;",
     "      thread.interactionMode;"),
    ("N10", "n2", "MCP thread list tells an agent the stored mode", MCPSVC,
     f'      shell.interactionMode === {GS} && !goldStandardEnabled\n        ? "default"\n        : shell.interactionMode,',
     "      shell.interactionMode,"),
    ("N11", "n2", "MCP thread read tells an agent the stored mode", MCPSVC,
     f'      projection.thread.interactionMode === {GS} && !goldStandardEnabled\n        ? "default"\n        : projection.thread.interactionMode,',
     "      projection.thread.interactionMode,"),
    ("N12", "n2", "MCP delegation reads the parent's stored mode", MCPSVC,
     f'      parent.thread.interactionMode === {GS} && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : parent.thread.interactionMode;',
     "      parent.thread.interactionMode;"),
    ("N13", "n2", "MCP schedule update keeps an existing task's stored mode", MCPSVC,
     f'            existing.interactionMode === {GS} && !(yield* isGoldStandardEnabled)\n              ? "default"\n              : existing.interactionMode,',
     "            existing.interactionMode,"),
    ("N14", "n2", "MCP caller limits read the caller's stored mode", ACCESS,
     f'    !goldEnabled && caller.interactionMode === {GS} ? "default" : caller.interactionMode;', "    caller.interactionMode;"),
    ("N15", "n2", "MCP target check reads the limit's stored mode", ACCESS,
     f'    !goldEnabled && limits.interactionMode === {GS} ? "default" : limits.interactionMode;', "    limits.interactionMode;"),
    ("N16", "n2", "MCP target check reads the target's stored mode", ACCESS,
     f'    !goldEnabled && target.interactionMode === {GS} ? "default" : target.interactionMode;', "    target.interactionMode;"),
    ("N17", "n2", "MCP thread tool hands the stored mode on", S + "mcp/toolkits/thread/handlers.ts",
     f"            thread.interactionMode === {GS} && !goldStandardEnabled\n             {T}\n              : thread.interactionMode,",
     "            thread.interactionMode,"),
    ("N18", "n2", "the CLI settings writer keeps goldStandardEnabled", S + "cli/theme.ts",
     '      !buildEnabled && "goldStandardEnabled" in rawUpdated', "      false"),
    ("N19", "n3", "a linked machine is sent the stored mode (thread stream)", S + "peer/linkThreadHttp.ts",
     "(goldEnabled ? item : maskLinkedThreadStreamItem(item))", "(item)"),
    ("N20", "n3", "remote delegation reads the parent's stored mode", REMOTE,
     f"        parent.thread.interactionMode === {GS} && !goldStandardEnabled\n         {T}\n          : parent.thread.interactionMode;",
     "        parent.thread.interactionMode;"),
    ("N21", "n3", "remote delegation sends the requested mode", REMOTE,
     f"        input.interactionMode === {GS} && !goldStandardEnabled\n         {T}\n          : input.interactionMode;",
     "        input.interactionMode;"),
    ("N22", "n3", "outgoing peer call carries the mode", PEERC,
     f'      key === "interactionMode" && entry === {GS}\n        ? "default"\n        : sanitizeOutgoingPeerValue(entry);',
     "      sanitizeOutgoingPeerValue(entry);"),
    ("N23", "n3", "outgoing peer limits carry the mode", PEERC,
     f"        !goldEnabled && input.limits.interactionMode === {GS}\n         {T}\n          : input.limits.interactionMode;",
     "        input.limits.interactionMode;"),
    ("N24", "n3", "thread handoff sends the stored mode to another machine", S + "peer/handoff/ThreadHandoff.ts",
     f"          thread.interactionMode === {GS} && !(yield* isGoldStandardEnabled)\n           {T}\n            : thread.interactionMode,",
     "          thread.interactionMode,"),
    ("N25", "n3", "the provider is told the mode (project-store runtime policy)", S + "orchestration-v2/RuntimePolicy.ts",
     f"        if (resolved.interactionMode === {GS} && !(yield* isGoldStandardEnabled)) {{", "        if (false) {"),
    ("N26", "n3", "delegated child gets no notice saying why", ORCH,
     f"        !delegateGoldEnabled && command.interactionMode === {GS}\n          ? {{ goldStandardDowngraded: true }}\n          : undefined,",
     "        undefined,"),
]
for mid, group, what, path, old, new in NEW:
    MUTATIONS.append((mid, group, what, path, old, new, SERVER_ALL))
MUTATIONS.append(("N27", "e", "client helper shows a stored gold mode while off (new in stage 1)", IM,
    '  if (mode === GOLD_STANDARD_INTERACTION_MODE && !goldStandardEnabled) {\n    return "default";\n  }\n  return mode ?? "default";',
    '  return mode ?? "default";', CLIENTS_ALL))
G = "apps/server/src/goldStandard/"
IMPORT_GATE = 'import * as Gate from "./GoldStandardGate.ts";\n'
MUTATIONS.extend([
    ("E01", "x", "WATCHER: shipped file in a folder named build provides the test layer", S + "build/sr4313f3On.ts", None,
     'import * as Gate from "../goldStandard/GoldStandardGate.ts";\n\nexport const layerOn = Gate.GoldStandardBuildGate.layerTest(true);\n', [SWITCH]),
    ("E02", "x", "WATCHER: shipped file reaches the test layer by a joined name", G + "sr4313f3Joined.ts", None,
     IMPORT_GATE + '\nconst name = ["GoldStandard", "BuildGate"].join("");\n'
     "export const layerOn = (\n  Gate as unknown as Record<string, { layerTest: (enabled: boolean) => unknown }>\n)[name]!.layerTest(true);\n", [SWITCH]),
    ("E03", "x", "WATCHER: shipped file provides a twin service under the same key", G + "sr4313f3Twin.ts", None,
     'import * as Context from "effect/Context";\nimport * as Layer from "effect/Layer";\n\n'
     'class Twin extends Context.Service<Twin, { readonly enabled: boolean }>()(\n  "t3/goldStandard/GoldStandardGate/GoldStandard" + "BuildGate",\n) {}\n'
     "export const layerOn = Layer.succeed(Twin, { enabled: true });\n", [SWITCH]),
    ("E04", "x", "WATCHER: shipped file re-exports an 'on' layer kept under __tests__", G + "sr4313f3Reexport.ts", None,
     {G + "__tests__/sr4313f3On.ts": 'import * as Gate from "../GoldStandardGate.ts";\n\nexport const layerOn = Gate.GoldStandardBuildGate.layerTest(true);\n',
      G + "sr4313f3Reexport.ts": 'export * from "./__tests__/sr4313f3On.ts";\n'}, [SWITCH]),
    ("E05", "x", "WATCHER: shipped .mts file provides the test layer", G + "sr4313f3On.mts", None,
     'import * as Gate from "./GoldStandardGate.ts";\n\nexport const layerOn = Gate.GoldStandardBuildGate.layerTest(true);\n', [SWITCH]),
])
# Server gates are judged against every server test file the builder changed.
MUTATIONS = [
    (mid, group, what, path, old, new, SERVER_ALL if tests is SERVER else tests)
    for mid, group, what, path, old, new, tests in MUTATIONS
]


def run_tests(tests, label):
    os.makedirs(OUT, exist_ok=True)
    report = f"{OUT}/mut-{label}.json"
    if os.path.exists(report):
        os.remove(report)
    proc = subprocess.run(
        [*os.environ.get("SR_VP", "pnpm exec vp").split(), "test", "run", *tests, "--reporter=default", "--reporter=json", f"--outputFile.json={report}"],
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
                file_fails.add(f"{rel.split('/')[-1]} > (file failed to load) {str(file.get('message', '')).splitlines()[0][:160] if file.get('message') else ''}")
    except Exception as error:  # noqa: BLE001
        file_fails.add(f"(no json report: {str(error)[:120]})")
    tests_line = next((line.strip() for line in out.splitlines() if re.match(r"\s*Tests\s", line)), "no Tests line")
    return {"code": proc.returncode, "failed": failed | file_fails, "total": total, "line": tests_line, "parsed": parsed, "tail": " | ".join(out.strip().splitlines()[-4:])[:400]}


def run(groups):
    baselines = {}
    for mid, group, what, path, old, new, tests in MUTATIONS:
        if group not in groups:
            continue
        key = tuple(tests)
        if key not in baselines:
            base = run_tests(tests, f"base-{len(baselines)}")
            baselines[key] = base
            shown = " ".join(arg.split("/")[-1] for arg in tests)
            print(f"BASELINE exit={base['code']} total={base['total']} failing={len(base['failed'])} :: {shown[:300]}", flush=True)
            print(f"    {base['line']}", flush=True)
            for name in sorted(base["failed"])[:12]:
                print(f"    baseline-fail: {name[:230]}", flush=True)
        base = baselines[key]
        if count_matches(path, old) != 1:
            print(f"MUT {mid} NOT-APPLIED (pattern matches {count_matches(path, old)} times) :: {what}", flush=True)
            continue
        original = None if old is None else open(path).read()
        extra_files = new if isinstance(new, dict) else {}
        if extra_files:
            for extra_path, content in extra_files.items():
                os.makedirs(os.path.dirname(extra_path), exist_ok=True)
                open(extra_path, "w").write(content)
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").write(new if old is None else original.replace(old, new))
        try:
            result = run_tests(tests, mid)
        finally:
            if extra_files:
                for extra_path in extra_files:
                    os.remove(extra_path)
                    try:
                        os.rmdir(os.path.dirname(extra_path))
                    except OSError:
                        pass
            elif original is None:
                os.remove(path)
                try:
                    os.rmdir(os.path.dirname(path))
                except OSError:
                    pass
            else:
                open(path, "w").write(original)
        new_fails = sorted(result["failed"] - base["failed"])
        if new_fails:
            verdict = "RED"
        elif result["code"] != 0 and not result["parsed"]:
            verdict = "ERROR"
        else:
            verdict = "GREEN"
        print(f"MUT {mid} {verdict} exit={result['code']} newly-failing={len(new_fails)} :: gate taken out: {what} :: {path}", flush=True)
        print(f"    {result['line']}", flush=True)
        for name in new_fails[:10]:
            print(f"    fails: {name[:230]}", flush=True)
        if len(new_fails) > 10:
            print(f"    (+{len(new_fails) - 10} more)", flush=True)
        if verdict == "ERROR":
            print(f"    (last output) {result['tail']}", flush=True)
    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    print("DONE (red lines above are the expected result of taking a gate out)", flush=True)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(check() if args == ["--check"] else run(set(args)))
