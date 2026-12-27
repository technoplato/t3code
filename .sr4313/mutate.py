#!/usr/bin/env python3
"""Review probe for #4313, point 7 (scratch branch only).

Takes one gate out at a time, runs the builder's test(s) for it, prints RED (a test failed,
the gate is guarded) or GREEN (every test still passed, nothing guards that gate), then puts
the gate back. Usage: mutate.py --check | mutate.py <group> [<group> ...]
"""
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
CLIENT = "packages/client-runtime/src/interactionMode.test.ts"
BANNER = "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts"
CLIENT_SET = [CLIENT, SWITCH, BANNER]
# Every test file the three commits add or change.
ALL = [SWITCH, RUNTIME, BUDGET, SCHED, IMPORT, LEGACY, SUBAGENT, SERVICE, RUNNER, PASS3, CLIENT, BANNER]
T4313 = ["-t", "#4313"]

ORCH = S + "orchestration-v2/Orchestrator.ts"
GSS = S + "goldStandard/GoldStandardService.ts"
MCPHTTP = S + "mcp/McpHttpServer.ts"
IM = "packages/client-runtime/src/interactionMode.ts"

# (id, group, what the gate does, file, old, new, test args)
MUTATIONS = [
    ("M01", "b", "client settings patch omits goldStandardEnabled", "packages/contracts/src/settings.ts",
     '    "rememberCodexMcpToolApproval",\n    "goldStandardEnabled",\n', '    "rememberCodexMcpToolApproval",\n', [SWITCH]),
    ("M02", "b", "setting defaults to off", "packages/contracts/src/settings.ts",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),",
     "goldStandardEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),", [SWITCH]),
    ("M03", "b", "service refuses init/evaluate/... while off", GSS,
     "    (enabled) =>\n      enabled\n        ? Effect.void\n", "    (enabled) =>\n      enabled || true\n        ? Effect.void\n", [SWITCH]),
    ("M04", "b", "service answers status off while off", GSS,
     '    if (!(yield* isGoldStandardEnabled)) {\n      return { threadId, status: "off" as const, summary: null };\n    }\n', "", [SWITCH]),
    ("M05", "b", "no Gold Standard MCP tool registered while off", MCPHTTP,
     "    return enabled\n      ? toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer)\n      : Layer.empty;",
     "    return toolkitRegistration(GoldStandardToolkit, GoldStandardHandlers.layer);", [BUDGET, "-t", "registers zero Gold Standard"]),
    ("M17", "b", "thread import stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n        ? "default"\n        : input.interactionMode;',
     "      input.interactionMode;", [IMPORT]),
    ("M18", "b", "legacy import stores default while off", S + "orchestration-v2/legacy/LegacyV1ThreadImporter.ts",
     '  if (value === "gold-standard" && goldStandardEnabled) return value;', '  if (value === "gold-standard") return value;', [LEGACY]),
    ("M19", "b", "scheduled task launches as default while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '          active.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)\n            ? ("default" as const)\n            : active.interactionMode;',
     "          active.interactionMode;", [SCHED, "-t", "#4313"]),
    ("M20", "b", "scheduled task save naming the mode is refused while off", S + "scheduledTasks/ScheduledTaskService.ts",
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {', "      if (false) {", [SCHED, "-t", "#4313"]),
    ("M21", "b", "sub-agent child never takes the parent's gold mode", "packages/provider-core/src/server/subagentProjection.ts",
     '      input.parentThread.interactionMode === "gold-standard"\n        ? "default"\n        : input.parentThread.interactionMode,',
     "      input.parentThread.interactionMode,", [SUBAGENT]),

    ("M09", "a", "thread.create stores default while off", ORCH,
     '      !settings.goldStandardEnabled && command.interactionMode === "gold-standard";',
     '      false && command.interactionMode === "gold-standard";', [RUNTIME] + T4313),
    ("M10", "a", "thread.interaction-mode.set to gold is refused while off", ORCH,
     '      command.interactionMode === "gold-standard" &&\n      !(yield* serverSettings.getSettings.pipe(Effect.orDie)).goldStandardEnabled\n    ) {',
     '      command.interactionMode === "gold-standard" &&\n      false\n    ) {', [RUNTIME] + T4313),
    ("M11", "a", "fork stores default while off", ORCH,
     '      !forkSettings.goldStandardEnabled && plannedTargetThread.interactionMode === "gold-standard"',
     '      false && plannedTargetThread.interactionMode === "gold-standard"', [RUNTIME] + T4313),
    ("M12", "a", "message dispatch rewrites a stored gold thread to default while off", ORCH,
     '    if (!dispatchGoldStandardEnabled && projection.thread.interactionMode === "gold-standard") {', "    if (false) {", [RUNTIME] + T4313),
    ("M13", "a", "the turn says why (system notice) while off", ORCH,
     '    const goldStandardDowngraded =\n      !dispatchGoldStandardEnabled &&\n      (projection.thread.interactionMode === "gold-standard" ||\n        options?.goldStandardDowngraded === true);',
     "    const goldStandardDowngraded = false;", [RUNTIME] + T4313),
    ("M14", "a", "delegated task child stores default while off", ORCH,
     '          !delegateGoldEnabled && command.interactionMode === "gold-standard"\n            ? "default"\n            : command.interactionMode,',
     "          command.interactionMode,", [RUNTIME] + T4313),

    ("M06", "c", "MCP request scope reads a stored gold thread as default while off", MCPHTTP,
     '              shell?.interactionMode === "gold-standard" && !goldStandard\n                ? ("default" as const)\n                : shell?.interactionMode,',
     "              shell?.interactionMode,", ALL),
    ("M07", "c", "tool visibility needs the switch on", S + "mcp/McpInvocationContext.ts",
     "    scope?.goldStandard === true &&\n    scope?.thread !== undefined &&", "    scope?.thread !== undefined &&", ALL),
    ("M08", "c", "tool handler refuses while off", S + "mcp/toolkits/goldStandard/handlers.ts",
     "      if (scope.goldStandard !== true) {", "      if (false) {", ALL),
    ("M36", "c", "MCP request scope takes the switch from settings", MCPHTTP,
     "      goldStandard: settings.goldStandardEnabled,", "      goldStandard: true,", ALL),

    ("M15", "d", "a started turn records default, not gold, while off", S + "orchestration-v2/ProviderTurnStartService.ts",
     '        projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n          ? ("default" as const)\n          : projection.thread.interactionMode;',
     "        projection.thread.interactionMode;", ALL),
    ("M16", "d", "the provider is told default, not gold, while off (runtime policy)", S + "orchestration-v2/RuntimePolicy.ts",
     '          input.thread.interactionMode === "gold-standard" && !goldStandardEnabled\n            ? ("default" as const)\n            : input.thread.interactionMode;',
     "          input.thread.interactionMode;", ALL + [S + "orchestration-v2/RuntimePolicy.test.ts"]),
    ("M22", "d", "WebSocket status answers off when the service is absent", S + "ws.ts",
     'Effect.succeed({ threadId: input.threadId, status: "off" as const, summary: null }),',
     'Effect.succeed({ threadId: input.threadId, status: "on" as const, summary: null }),', ALL),
    ("M35", "d", "service is off when it cannot read settings", GSS,
     "        : Effect.succeed(false);\n\n  const requireGoldStandardEnabled", "        : Effect.succeed(true);\n\n  const requireGoldStandardEnabled", ALL),

    ("M23", "e", "client send mode falls back to default while off", IM,
     "  return goldStandardEnabled && mode === GOLD_STANDARD_INTERACTION_MODE\n", "  return mode === GOLD_STANDARD_INTERACTION_MODE\n", CLIENT_SET),
    ("M24", "e", "client toggle does nothing while off", IM, '  if (!goldStandardEnabled) return "default";\n', "", CLIENT_SET),
    ("M25", "e", "typed /gold is a plain send while off", IM,
     '  if (!enabled) {\n    return {\n      kind: "send",\n      text: input.text,\n      interactionMode: sendMode,\n      modeChanged: false,\n    };\n  }\n', "", CLIENT_SET),
    ("M26", "e", "no unproved warning while off", IM, "  if (input.goldStandardEnabled !== true) return false;\n", "", CLIENT_SET),
    ("M27", "e", "badge hidden while off", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {\n    return HIDDEN_GOLD_STANDARD_BADGE;\n  }\n', "", CLIENT_SET),
    ("M27b", "e", "badge hidden when the server answers off (stale client setting)", IM,
     '  if (input.goldStandardEnabled !== true || input.runStatus === "off") {', "  if (input.goldStandardEnabled !== true) {", CLIENT_SET),
    ("M28", "e", "clients read the setting (isGoldStandardFeatureEnabled)", IM,
     "  return settings?.goldStandardEnabled === true;", "  return true;", CLIENT_SET),
    ("M29", "e", "clients read the setting (goldStandardEnabledAtom)", "packages/client-runtime/src/state/server.ts",
     "?.goldStandardEnabled === true).pipe(", "?.goldStandardEnabled !== false).pipe(", CLIENT_SET),
    ("M31", "e", "web chat view masks a stored gold mode and hides controls", "apps/web/src/components/ChatView.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),
    ("M32", "e", "web slash menu has no /gold row while off", "apps/web/src/components/chat/useComposerMenuItems.ts",
     '        ...(goldStandardEnabled\n          ? ([\n              {\n                id: "slash:gold",', '        ...(true\n          ? ([\n              {\n                id: "slash:gold",', CLIENT_SET),
    ("M33", "e", "mobile thread settings sheet has no Gold Standard row while off", "apps/mobile/src/features/threads/ThreadSettingsSheet.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),
    ("M34", "e", "mobile-nitro model picker has no Gold Standard row while off", "apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx",
     "  const goldStandardEnabled = isGoldStandardFeatureEnabled(config?.settings);\n", "  const goldStandardEnabled = true;\n", CLIENT_SET),
]


def check():
    bad = 0
    for mid, group, what, path, old, new, tests in MUTATIONS:
        count = open(path).read().count(old)
        if count != 1:
            bad += 1
        print(f"{mid} group={group} matches={count} {path}")
    print("CHECK", "FAILED" if bad else "OK", f"({len(MUTATIONS)} gates)")
    return 1 if bad else 0


def run(groups):
    for mid, group, what, path, old, new, tests in MUTATIONS:
        if group not in groups:
            continue
        original = open(path).read()
        if original.count(old) != 1:
            print(f"MUT {mid} NOT-APPLIED (pattern matches {original.count(old)} times) :: {what}", flush=True)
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
        print(f"MUT {mid} {verdict} exit={proc.returncode} :: gate taken out: {what} :: {path}", flush=True)
        print(f"    ran: {shown[:200]}", flush=True)
        print(f"    {tests_line}", flush=True)
        for line in fails[:8]:
            print(f"    {line}", flush=True)
        if proc.returncode != 0 and not fails:
            print("    (no FAIL line; last output) " + " | ".join(out.strip().splitlines()[-4:])[:400], flush=True)
    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    print("DONE (red lines above are the expected result of taking a gate out)", flush=True)
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(check() if args == ["--check"] else run(set(args)))
