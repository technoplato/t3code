#!/usr/bin/env python3
"""Independent Stage 1 review gate mutation probe for #4313 (scratch branch only).

Starts from all 36 gates in origin/scratch/sr4313-fable-mutate:.sr4313/mutate.py,
repairs the 5 patterns that moved on STAGE1 (M09, M10, M11, M35, M36), and adds
18 additional Stage 1 / previously uncovered gates (G01-G18).

Usage: mutate-neon2.py --check | mutate-neon2.py <group> [<group> ...]
"""
import re
import subprocess
import sys

S = "apps/server/src/"
SWITCH = S + "goldStandard/GoldStandardSwitch.test.ts"
RUNTIME = S + "orchestration-v2/runtimeLayer.test.ts"
RUNTIME_POLICY = S + "orchestration-v2/RuntimePolicy.test.ts"
BUDGET = S + "provider/AgentContextBudget.test.ts"
SCHED = S + "scheduledTasks/ScheduledTaskService.test.ts"
IMPORT = S + "orchestration-v2/ThreadImportService.test.ts"
LEGACY = S + "orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts"
SUBAGENT = S + "orchestration-v2/SubagentProjection.test.ts"
SERVICE = S + "goldStandard/GoldStandardService.test.ts"
RUNNER = S + "goldStandard/GoldStandardRunner.test.ts"
PASS3 = S + "goldStandard/GoldStandardPass3Exploits.test.ts"
CLIENT = "packages/client-runtime/src/interactionMode.test.ts"
BANNER = "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"
MOBILE_NEW = "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx"
MOBILE_PERMS = "apps/mobile/src/state/thread-task-permissions.test.ts"

CLIENT_SET = [CLIENT, SWITCH, BANNER]
CLIENT_MOBILE_SET = [CLIENT, SWITCH, BANNER, MOBILE_NEW, MOBILE_PERMS]
# Every test file the GATE + STAGE1 commits add or change.
ALL = [
    SWITCH,
    RUNTIME,
    RUNTIME_POLICY,
    BUDGET,
    SCHED,
    IMPORT,
    LEGACY,
    SUBAGENT,
    SERVICE,
    RUNNER,
    PASS3,
    CLIENT,
    BANNER,
]
# Filter runtimeLayer.test.ts to every Gold Standard / #4313 test (including Stage 1 two-key tests).
T_GOLD = ["-t", "#4313|Gold Standard"]

ORCH = S + "orchestration-v2/Orchestrator.ts"
GSS = S + "goldStandard/GoldStandardService.ts"
GSG = S + "goldStandard/GoldStandardGate.ts"
SET = S + "serverSettings.ts"
MCPHTTP = S + "mcp/McpHttpServer.ts"
IM = "packages/client-runtime/src/interactionMode.ts"

# (id, group, status_note, what the gate does, file, old, new, test args)
MUTATIONS = [
    # --- Group b: contracts, GoldStandardService, MCP toolkit registration, importers, scheduled tasks, subagent ---
    ("M01", "b", "unchanged", "client settings patch omits goldStandardEnabled", "packages/contracts/src/settings.ts",
     '    "rememberCodexMcpToolApproval",\n    "goldStandardEnabled",\n', '    "rememberCodexMcpToolApproval",\n', [SWITCH]),
    ("M02", "b", "unchanged", "setting defaults to off", "packages/contracts/src/settings.ts",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),", [SWITCH]),
    ("M03", "b", "unchanged", "service refuses init/evaluate/... while off", GSS,
     "    (enabled) =>\n      enabled\n        ? Effect.void\n", "    (enabled) =>\n      enabled || true\n        ? Effect.void\n", [SWITCH]),
    ("M04", "b", "unchanged", "service answers status off while off", GSS,
     '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }\n', "", [SWITCH]),
    ("M05", "b", "unchanged", "no Gold Standard MCP tool registered while off", MCPHTTP,
     "    return enabled\n      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)\n      : Layer.empty;",
     "    return toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer);", [BUDGET, "-t", "registers zero Gold Standard"]),
    ("M17", "b", "unchanged", "thread import stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : input.interactionMode;',
     "      input.interactionMode;", [IMPORT]),
    ("M18", "b", "unchanged", "legacy import stores default while off", S + "orchestration-v2/legacy/LegacyV1ThreadImporter.ts",
     '  if (value === "gold-standard" && goldStandardEnabled) return value;', '  if (value === "gold-standard") return value;', [LEGACY]),
    ("M19", "b", "unchanged", "scheduled task launches as default while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '          active.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n            ? ("default" as const)\n            : active.interactionMode;',
     "          active.interactionMode;", [SCHED, "-t", "#4313"]),
    ("M20", "b", "unchanged", "scheduled task save naming the mode is refused while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {', "      if (false) {", [SCHED, "-t", "#4313"]),
    ("M21", "b", "unchanged", "sub-agent child never takes the parent's gold mode", "packages/provider-core/src/server/subagentProjection.ts",
     '      input.parentThread.interactionMode === "gold-standard"\n        ? "default"\n        : input.parentThread.interactionMode,',
     "      input.parentThread.interactionMode,", [SUBAGENT]),

    # --- Group a: Orchestrator gates (M09, M10, M11 repaired for STAGE1) ---
    ("M09", "a", "repaired", "thread.create stores default while off", ORCH,
     '      command.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled);',
     '      false && command.interactionMode === "gold-standard";', [RUNTIME] + T_GOLD),
    ("M10", "a", "repaired", "thread.interaction-mode.set to gold is refused while off", ORCH,
     '      command.interactionMode === "gold-standard" &&\n      !(yield* isGoldStandardEnabled)\n    ) {',
     '      command.interactionMode === "gold-standard" &&\n      false\n    ) {', [RUNTIME] + T_GOLD),
    ("M11", "a", "repaired", "fork stores default while off", ORCH,
     '      plannedTargetThread.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)',
     '      false && plannedTargetThread.interactionMode === "gold-standard"', [RUNTIME] + T_GOLD),
    ("M12", "a", "unchanged", "message dispatch rewrites a stored gold thread to default while off", ORCH,
     '    if (!dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {', "    if (false) {", [RUNTIME] + T_GOLD),
    ("M13", "a", "unchanged", "the turn says why (system notice) while off", ORCH,
     '    const goldStandardDowngraded =\n      !dispatchGoldStandardEnabled &&\n      (projection.thread.interactionMode === "gold-standard" ||\n        options?.goldStandardDowngraded === true);',
     "    const goldStandardDowngraded = false;", [RUNTIME] + T_GOLD),
    ("M14", "a", "unchanged", "delegated task child stores default while off", ORCH,
     '          !delegateGoldEnabled && command.interactionMode === "gold-standard"\n            ? "default"\n            : command.interactionMode,',
     "          command.interactionMode,", [RUNTIME] + T_GOLD),

    # --- Group c: MCP scope / visibility / handler gates (M36 repaired for STAGE1) ---
    ("M06", "c", "unchanged", "MCP request scope reads a stored gold thread as default while off", MCPHTTP,
     '              shell?.interactionMode === "gold-standard" && !goldStandard\n                ? ("default" as const)\n                : shell?.interactionMode,',
     "              shell?.interactionMode,", ALL),
    ("M07", "c", "unchanged", "tool visibility needs the switch on", S + "mcp/McpInvocationContext.ts",
     "    scope?.goldStandard === true &&\n    scope?.thread !== undefined &&", "    scope?.thread !== undefined &&", ALL),
    ("M08", "c", "unchanged", "tool handler refuses while off", S + "mcp/toolkits/goldStandard/handlers.ts",
     "      if (scope.goldStandard !== true) {", "      if (false) {", ALL),
    ("M36", "c", "repaired", "MCP request scope takes the switch from makeGoldStandardGate", MCPHTTP,
     "    goldStandard: isGoldStandardEnabled,", "    goldStandard: Effect.succeed(true),", ALL),

    # --- Group d: Turn start, runtime policy, ws fallback, gate fallback (M35 repaired for STAGE1) ---
    ("M15", "d", "unchanged", "a started turn records default, not gold, while off", S + "orchestration-v2/ProviderTurnStartService.ts",
     '        projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n          ? ("default" as const)\n          : projection.thread.interactionMode;',
     "        projection.thread.interactionMode;", [RUNTIME] + T_GOLD),
    ("M16", "d", "unchanged", "the provider is told default, not gold, while off (runtime policy)", S + "orchestration-v2/RuntimePolicy.ts",
     '          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n            ? ("default" as const)\n            : input.thread.interactionMode;',
     "          input.thread.interactionMode;", [RUNTIME_POLICY, RUNTIME] + T_GOLD),
    ("M22", "d", "unchanged", "WebSocket getForThread answers off when the service is absent", S + "ws.ts",
     'Effect.succeed({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Effect.succeed({ threadId: input.threadId, status: "on" as const, summary: null }),', ALL),
    ("M35", "d", "repaired", "makeGoldStandardGate is off when settings service is absent", GSG,
     "    if (Option.isNone(settingsService)) return Effect.succeed(false);",
     "    if (Option.isNone(settingsService)) return Effect.succeed(true);", ALL),

    # --- Group e: Client-runtime & UI gates from original mutate.py ---
    ("M23", "e", "unchanged", "client send mode falls back to default while off", IM,
     "  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE\n", "  return mode === GOLD_STANDARD_INTERACTION_MODE\n", CLIENT_SET),
    ("M24", "e", "unchanged", "client toggle does nothing while off", IM, '  if (!goldStandardEnabled) return "default";\n', "", CLIENT_SET),
    ("M25", "e", "unchanged", "typed /gold is a plain send while off", IM,
     '  if (!enabled) {\n    return {\n      kind: "send",\n      text: input.text,\n      interactionMode: sendMode,\n      modeChanged: false,\n    };\n  }\n', "", CLIENT_SET),
    ("M26", "e", "unchanged", "no unproved warning while off", IM, "  if (input.goldStandardEnabled !== true) return false;\n", "", CLIENT_SET),
    ("M27", "e", "unchanged", "badge hidden while off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {\n    return HIDDEN_GOLD_STANDARD_BADGE;\n  }\n', "", CLIENT_SET),
    ("M27b", "e", "unchanged", "badge hidden when the server answers off (stale client setting)", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {', "  if (input.goldStandardEnabled !== true) {", CLIENT_SET),
    ("M28", "e", "unchanged", "clients read the setting (isGoldStandardFeatureEnabled)", IM,
     "  return settings?.goldStandardEnabled === true;", "  return true;", CLIENT_SET),
    ("M29", "e", "unchanged", "clients read the setting (goldStandardEnabledAtom)", "packages/client-runtime/src/state/server.ts",
     "?.goldStandardEnabled === true).pipe(", "?.goldStandardEnabled !== false).pipe(", CLIENT_SET),
    ("M31", "e", "unchanged", "web chat view masks a stored gold mode and hides controls", "apps/web/src/components/ChatView.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),
    ("M32", "e", "unchanged", "web slash menu has no /gold row while off", "apps/web/src/components/chat/useComposerMenuItems.ts",
     '        ...(goldStandardEnabled\n          ? ([\n              {\n                id: "slash:gold",', '        ...(true\n          ? ([\n              {\n                id: "slash:gold",', CLIENT_SET),
    ("M33", "e", "unchanged", "mobile thread settings sheet has no Gold Standard row while off", "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),
    ("M34", "e", "unchanged", "mobile-nitro model picker has no Gold Standard row while off", "apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(config?.settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),

    # --- Group f: NEW Stage 1 two-key lock & serverSettings gates ---
    ("G01", "f", "new-stage1", "compiled constant GOLD_STANDARD_BUILD_ENABLED is false", GSG,
     "export const GOLD_STANDARD_BUILD_ENABLED = false;",
     "export const GOLD_STANDARD_BUILD_ENABLED = true;", [SWITCH, RUNTIME_POLICY, BUDGET, RUNTIME] + T_GOLD),
    ("G02", "f", "new-stage1", "isGoldStandardEnabledForSettings requires buildEnabled === true", GSG,
     "  return buildEnabled === true && settings?.goldStandardEnabled === true;",
     "  return settings?.goldStandardEnabled === true;", [SWITCH, RUNTIME_POLICY, BUDGET, RUNTIME] + T_GOLD),
    ("G03", "f", "new-stage1", "makeGoldStandardGate short-circuits false when !buildEnabled", GSG,
     "    if (!buildEnabled) return Effect.succeed(false);",
     "    if (false && !buildEnabled) return Effect.succeed(false);", [SWITCH, RUNTIME_POLICY, BUDGET, RUNTIME] + T_GOLD),
    ("G04", "f", "new-stage1", "makeGoldStandardGate fails closed on getSettings error", GSG,
     "      Effect.orElseSucceed(() => false),",
     "      Effect.orElseSucceed(() => true),", ALL),
    ("G05", "f", "new-stage1", "ServerSettings.makeTest clamps goldStandardEnabled with build gate", SET,
     "      goldStandardEnabled: GoldStandardGate.isGoldStandardEnabledForSettings(\n        resolved,\n        buildEnabled,\n      ),",
     "      goldStandardEnabled: resolved.goldStandardEnabled,", [SWITCH, RUNTIME_POLICY, BUDGET, RUNTIME] + T_GOLD),
    ("G06", "f", "new-stage1", "ServerSettings.readServerSettingsFromDisk clamps goldStandardEnabled with build gate", SET,
     "    goldStandardEnabled: GoldStandardGate.isGoldStandardEnabledForSettings(locked, buildEnabled),",
     "    goldStandardEnabled: locked.goldStandardEnabled,", [SWITCH]),
    ("G07", "f", "new-stage1", "ServerSettings.make (real service) clamps goldStandardEnabled with build gate", SET,
     "      goldStandardEnabled: GoldStandardGate.isGoldStandardEnabledForSettings(\n        resolved,\n        goldStandardBuildEnabled,\n      ),",
     "      goldStandardEnabled: resolved.goldStandardEnabled,", [SWITCH]),

    # --- Group g: Additional server/client gates omitted from original mutate.py ---
    ("G08", "g", "new-extra", "WebSocket subscribeForThread answers off when service is absent", S + "ws.ts",
     'Stream.make({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Stream.make({ threadId: input.threadId, status: "on" as const, summary: null }),', ALL),
    ("G09", "g", "new-extra", "mobile new-task-flow-provider reads isGoldStandardFeatureEnabled", "apps/mobile/src/features/threads/new-task-flow-provider.tsx",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(\n      (serverConfigs.get(selectedProject.environmentId) ?? selectedEnvironmentServerConfig)\n        ?.settings,\n    );",
     "    const goldStandardEnabled = true;", CLIENT_MOBILE_SET),
    ("G10", "g", "new-extra", "mobile use-thread-composer-state reads isGoldStandardFeatureEnabled", "apps/mobile/src/state/use-thread-composer-state.ts",
     "    const goldStandardEnabled = isGoldStandardFeatureEnabled(serverConfig?.settings);",
     "    const goldStandardEnabled = true;", CLIENT_MOBILE_SET),
    ("G11", "g", "new-extra", "mobile GoldStandardStatusStrip reads goldStandardEnabledAtom", "apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.environmentId),\n  );",
     "  const goldStandardEnabled = true;", CLIENT_SET),
    ("G12", "g", "new-extra", "mobile-nitro GoldStandardStatusCard reads goldStandardEnabledAtom", "apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
     "  const goldStandardEnabled = useAtomValue(\n    serverEnvironment.goldStandardEnabledAtom(props.threadRef.environmentId),\n  );",
     "  const goldStandardEnabled = true;", CLIENT_SET),
    ("G13", "g", "new-extra", "mobile-nitro newChat reads isGoldStandardFeatureEnabled", "apps/mobile-nitro/src/state/newChat.ts",
     "    goldStandardEnabled: isGoldStandardFeatureEnabled(config?.settings),",
     "    goldStandardEnabled: true,", CLIENT_SET),
    ("G14", "g", "new-extra", "mobile-nitro threads reads goldStandardEnabledAtom", "apps/mobile-nitro/src/state/threads.ts",
     "  const goldStandardEnabled = appAtomRegistry.get(\n    serverEnvironment.goldStandardEnabledAtom(input.environmentId),\n  );",
     "  const goldStandardEnabled = true;", CLIENT_SET),
    ("G15", "g", "new-extra", "mobile-nitro NewChatScreen reads goldStandardEnabledAtom", "apps/mobile-nitro/src/features/newChat/NewChatScreen.tsx",
     "        goldStandardEnabled: appAtomRegistry.get(\n          serverEnvironment.goldStandardEnabledAtom(threadRef.environmentId),\n        ),",
     "        goldStandardEnabled: true,", CLIENT_SET),
    ("G16", "g", "new-extra", "web CommandPalette hides Toggle Gold Standard when handle omitted", "apps/web/src/components/CommandPalette.tsx",
     "    if (getDesktopChatControl()?.toggleGoldStandard !== undefined) {",
     "    if (true) {", CLIENT_SET),
    ("G17", "g", "new-extra", "web ChatComposer /gold handler no-ops when handleInteractionModeChange omitted", "apps/web/src/components/chat/ChatComposer.tsx",
     "        if (props.handleInteractionModeChange === undefined) return;",
     "        if (false) return;", CLIENT_SET),
    ("G18", "g", "new-extra", "client fallback notice hides when goldStandardEnabled is true", IM,
     "  if (input.goldStandardEnabled === true) return null;",
     "  if (false) return null;", CLIENT_SET),
]


def check():
    bad = 0
    for mid, group, note, what, path, old, new, tests in MUTATIONS:
        count = open(path).read().count(old)
        if count != 1:
            bad += 1
        print(f"{mid} group={group} note={note} matches={count} {path}")
    print("CHECK", "FAILED" if bad else "OK", f"({len(MUTATIONS)} gates)")
    return 1 if bad else 0


def run(groups):
    for mid, group, note, what, path, old, new, tests in MUTATIONS:
        if group not in groups:
            continue
        original = open(path).read()
        if original.count(old) != 1:
            print(f"MUT {mid} NOT-APPLIED (matches={original.count(old)}) :: {what}", flush=True)
            continue
        open(path, "w").write(original.replace(old, new))
        try:
            proc = subprocess.run(["pnpm", "exec", "vp", "test", "run", *tests], capture_output=True, text=True)
        finally:
            open(path, "w").write(original)
        out = re.sub(r"\x1b\[[0-9;]*m", "", proc.stdout + "\n" + proc.stderr)
        tests_line = next((line.strip() for line in out.splitlines() if re.match(r"\s*Tests\s", line)), "no Tests line")
        fails = sorted({line.strip()[:230] for line in out.splitlines() if re.match(r"\s*(FAIL|×)\s", line)})
        verdict = "RED" if proc.returncode != 0 else "GREEN"
        shown = " ".join(arg.split("/")[-1] for arg in tests)
        print(f"MUT {mid} {verdict} exit={proc.returncode} [{note}] :: {what} :: {path}", flush=True)
        print(f"    ran: {shown[:220]}", flush=True)
        print(f"    {tests_line}", flush=True)
        for line in fails[:8]:
            print(f"    {line}", flush=True)
        if proc.returncode != 0 and not fails:
            print("    (no FAIL line; last output) " + " | ".join(out.strip().splitlines()[-4:])[:400], flush=True)
    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    print("DONE (red lines above mean a builder test caught removing that gate)", flush=True)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(check() if args == ["--check"] else run(set(args)))
