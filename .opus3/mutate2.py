#!/usr/bin/env python3
"""OPUS3 (#4313 review, scratch only): mutate.py from sr4313-fable2-tools,
with patterns that moved on STAGE1 repaired, removed gates mapped to the
store codec, and new gates added. Every builder test file of BASE..STAGE1
runs for every gate.

usage: mutate2.py --check | mutate2.py <group> [<group> ...]
"""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("m", os.path.join(HERE, "mutate.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

S = "apps/server/src/"
SERVER = [S + p for p in [
    "cli/theme.test.ts",
    "goldStandard/GoldStandardPass3Exploits.test.ts",
    "goldStandard/GoldStandardRegistryAudit.test.ts",
    "goldStandard/GoldStandardReview2Attacks.test.ts",
    "goldStandard/GoldStandardRunner.test.ts",
    "goldStandard/GoldStandardService.test.ts",
    "goldStandard/GoldStandardSwitch.test.ts",
    "mcp/OrchestratorMcpService.schedules.test.ts",
    "orchestration-v2/ProviderSwitchService.test.ts",
    "orchestration-v2/RuntimePolicy.test.ts",
    "orchestration-v2/SubagentProjection.test.ts",
    "orchestration-v2/ThreadImportService.test.ts",
    "orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts",
    "orchestration-v2/runtimeLayer.test.ts",
    "peer/PeerMcpClient.test.ts",
    "peer/PeerThreadRelay.test.ts",
    "peer/RemoteDelegation.test.ts",
    "peer/handoff/ThreadHandoff.test.ts",
    "project/AgentSessionImporter.test.ts",
    "project/ProjectService.test.ts",
    "provider/AgentContextBudget.test.ts",
    "scheduledTasks/ScheduledTaskService.test.ts",
]]
CLIENTS = [
    "apps/mobile-nitro/src/state/newChat.test.ts",
    "apps/mobile-nitro/src/state/threadOutbox.logic.test.ts",
    "apps/mobile-nitro/src/state/threads.logic.test.ts",
    "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx",
    "apps/mobile/src/state/thread-outbox.test.ts",
    "apps/mobile/src/state/thread-task-permissions.test.ts",
    "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts",
    "apps/web/src/hooks/useHandleNewThread.test.ts",
    "packages/client-runtime/src/interactionMode.test.ts",
    "packages/client-runtime/src/state/resumeThread.test.ts",
    S + "goldStandard/GoldStandardSwitch.test.ts",
]
EVERY = SERVER + [c for c in CLIENTS if c not in SERVER]

GATE = S + "goldStandard/GoldStandardGate.ts"
SET = S + "serverSettings.ts"
ORCH = S + "orchestration-v2/Orchestrator.ts"
PS = S + "orchestration-v2/ProjectionStore.ts"
EVS = S + "persistence/OrchestrationEventStore.ts"
SCHED = S + "scheduledTasks/ScheduledTaskService.ts"
DEDUPE = S + "scheduledTasks/webhookDedupe.ts"
IM = "packages/client-runtime/src/interactionMode.ts"
BRAND_OLD = ("    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n"
             "      ? gate.value.enabled\n      : GOLD_STANDARD_BUILD_ENABLED,")

REPAIRED = {
    "L02": (GATE, BRAND_OLD, BRAND_OLD.replace(": GOLD_STANDARD_BUILD_ENABLED,", ": true,")),
    "L05": (SET, "    return clampGoldStandard(resolved);\n", "    return resolved;\n"),
    "L06": (SET, "  return yield* GoldStandardGate.clampGoldStandardSettings(locked);\n",
            "  return locked;\n"),
    "L07": (SET, "    return clampGoldStandardTest(resolved);\n", "    return resolved;\n"),
    "L08": (GATE, BRAND_OLD, BRAND_OLD.replace(
        ": GOLD_STANDARD_BUILD_ENABLED,",
        ': GOLD_STANDARD_BUILD_ENABLED || process.env.T3CODE_GOLD_STANDARD_BUILD === "1",')),
    "M12": (ORCH, "    if (!dispatchGoldStandardEnabled && hasRawStoredGold) {",
            "    if (false) {"),
    "M13": (ORCH, "    const goldStandardDowngraded =\n      !dispatchGoldStandardEnabled &&\n"
            "      (hasRawStoredGold || options?.goldStandardDowngraded === true);",
            "    const goldStandardDowngraded = false;"),
    "M23": (IM, "  return goldStandardEnabled === true && mode === GOLD_STANDARD_INTERACTION_MODE\n",
            "  return mode === GOLD_STANDARD_INTERACTION_MODE\n"),
    "M24": (IM, '  if (goldStandardEnabled !== true) return "default";\n', ""),
    "M31": (IM, "  const enabled = isGoldStandardFeatureEnabled(input.settings);\n  return {\n"
            "    enabled,\n    interactionMode: effectiveThreadInteractionMode(",
            "  const enabled = true;\n  return {\n"
            "    enabled,\n    interactionMode: effectiveThreadInteractionMode("),
    "M32": (IM, "  return isGoldStandardFeatureEnabled(input.settings) ? [input.item] : [];",
            "  return [input.item];"),
    "M33": (IM, '    interactionMode: enabled ? (input.interactionMode ?? "default") : "default",\n',
            '    interactionMode: input.interactionMode ?? "default",\n'),
    "M34": (IM, "    showInteractionMode: enabled && canUpdate,", "    showInteractionMode: canUpdate,"),
    "M37": ("apps/mobile/src/state/use-thread-composer-state.ts",
            "            settings: serverConfig?.settings,\n          })\n        : null;",
            "            settings: { goldStandardEnabled: true },\n          })\n        : null;"),
    "M38": ("apps/mobile/src/features/threads/new-task-flow-provider.tsx",
            "      settings: (\n        serverConfigs.get(selectedProject.environmentId) ?? "
            "selectedEnvironmentServerConfig\n      )?.settings,\n    });",
            "      settings: { goldStandardEnabled: true },\n    });"),
    "M39": ("apps/mobile-nitro/src/state/threads.logic.ts",
            "    settings: input.serverSettings,\n", "    settings: { goldStandardEnabled: true },\n"),
    "M40": ("apps/mobile-nitro/src/state/newChat.ts",
            "      input.attachments.length > 0 || (input.mentions?.records.length ?? 0) > 0,\n"
            "    settings: config?.settings,",
            "      input.attachments.length > 0 || (input.mentions?.records.length ?? 0) > 0,\n"
            "    settings: { goldStandardEnabled: true },"),
    "M42": ("apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx",
            "    runStatus: runResult?.status,\n    settings,\n",
            "    runStatus: runResult?.status,\n    settings: { goldStandardEnabled: true },\n"),
    "M43": ("apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx",
            "    runStatus: runResult?.status,\n    settings,\n",
            "    runStatus: runResult?.status,\n    settings: { goldStandardEnabled: true },\n"),
    "M44": (IM, "    desktopToggleProp: enabled ? { toggleGoldStandard: input.onDesktopToggle } : {},",
            "    desktopToggleProp: { toggleGoldStandard: input.onDesktopToggle },"),
    "M45": (IM, "    onInteractionModeChange: enabled ? input.onInteractionModeChange : undefined,",
            "    onInteractionModeChange: input.onInteractionModeChange,"),
}
# Gates that STAGE1 removed; the store codec (C01..C13) now does their job.
REMOVED = {"M11": "C05", "M15": "C05", "M18": "C07", "M19": "C10", "M06": "C05"}

NEW = [
    ("L13", "l2", "settings save no longer scrubs goldStandardEnabled from disk", SET,
     "      const clampedSettings = clampGoldStandard(settings);",
     "      const clampedSettings = settings;", "S"),
    ("L14", "l2", "settings load no longer scrubs a stale true from disk", SET,
     "    const sanitized = hasStaleGoldStandardEnabled ? clampGoldStandard(migrated) : migrated;",
     "    const sanitized = migrated;", "S"),
    ("L15", "l2", "build reader drops the brand check (forged twin service)", GATE,
     "    Option.isSome(gate) && gate.value[BUILD_GATE_BRAND] === true\n",
     "    Option.isSome(gate)\n", "S"),
    ("C01", "c1", "codec maskMode passes gold-standard", GATE,
     '  return buildEnabled !== true && mode === "gold-standard" ? ("default" as T) : mode;',
     "  return mode;", "S"),
    ("C02", "c1", "codec maskThread passes gold-standard", GATE,
     '  if (buildEnabled === true || thread.interactionMode !== "gold-standard") return thread;',
     "  return thread;", "S"),
    ("C03", "c1", "codec maskAttempt passes gold-standard", GATE,
     '  if (buildEnabled === true || attempt.startedModes?.interactionMode !== "gold-standard") {\n'
     "    return attempt;\n  }",
     "  return attempt;", "S"),
    ("C04", "c1", "codec maskEvent passes gold-standard", GATE,
     "  if (buildEnabled === true) return event;\n  const payload",
     "  return event;\n  const payload", "S"),
    ("C05", "c1", "projection thread decode does not mask (fork, turn start, MCP scope)", PS,
     "      return storedModes.maskThread(thread);", "      return thread;", "S"),
    ("C06", "c1", "projection attempt decode does not mask", PS,
     "decodeRunAttemptPayloadRaw(json).pipe(Effect.map(storedModes.maskAttempt))",
     "decodeRunAttemptPayloadRaw(json)", "S"),
    ("C07", "c2", "event store write does not mask (legacy import, every append)", EVS,
     "    const event = storedModes.maskEvent(rawEvent);", "    const event = rawEvent;", "S"),
    ("C08", "c2", "event store application read does not mask", EVS,
     '    "event" in item ? { ...item, event: storedModes.maskEvent(item.event) } : item;',
     "    item;", "S"),
    ("C09", "c2", "event store agent read does not mask", EVS,
     "              Effect.map((stored) => ({ ...stored, event: storedModes.maskEvent(stored.event) })),",
     "              Effect.map((stored) => stored),", "S"),
    ("C10", "c2", "scheduled task row decode does not mask (launch)", SCHED,
     "      interactionMode: yield* GoldStandardGate.maskStoredInteractionMode(row.interaction_mode),",
     "      interactionMode: row.interaction_mode,", "S"),
    ("C11", "c2", "scheduled task save does not mask", SCHED,
     "      GoldStandardGate.maskStoredInteractionMode(task.interactionMode).pipe(",
     "      Effect.succeed(task.interactionMode).pipe(", "S"),
    ("C12", "c2", "webhook pending encode does not mask", DEDUPE,
     "  GoldStandardGate.maskStoredScheduledTask(task).pipe(Effect.flatMap(encodePendingTaskRaw));",
     "  encodePendingTaskRaw(task);", "S"),
    ("C13", "c2", "webhook pending decode does not mask", DEDUPE,
     "  decodePendingTaskRaw(json).pipe(Effect.flatMap(GoldStandardGate.maskStoredScheduledTask));",
     "  decodePendingTaskRaw(json);", "S"),
    ("C14", "c2", "projection store stops tracking raw gold threads (downgrade notice)", PS,
     '      if (thread.interactionMode === "gold-standard") rawGoldThreadIds.add(thread.id);\n',
     "", "S"),
    ("G01", "g", "runtime policy resolve refuses gold while off", S + "orchestration-v2/RuntimePolicy.ts",
     '        if (resolved.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {',
     "        if (false) {", "S"),
    ("G02", "g", "provider switch downgrades a gold thread while off",
     S + "orchestration-v2/ProviderSwitchService.ts",
     '            projection.thread.interactionMode === "gold-standard" && !goldStandardEnabled',
     "            false", "S"),
    ("G03", "g", "thread import stores default while off", S + "orchestration-v2/ThreadImportService.ts",
     '      input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)',
     "      false", "S"),
    ("G04", "g", "peer delegation limit downgraded while off", S + "peer/PeerMcpClient.ts",
     '        !goldEnabled && input.limits.interactionMode === "gold-standard"',
     "        false", "S"),
    ("G05", "g", "outgoing peer values stripped of gold-standard", S + "peer/PeerMcpClient.ts",
     '      key === "interactionMode" && entry === "gold-standard"', "      false", "S"),
    ("G06", "g", "advertised MCP schemas keep gold-standard", S + "mcp/advertisedJsonSchema.ts",
     "  if (GOLD_STANDARD_BUILD_ENABLED) return schema;", "  return schema;", "S"),
    ("G07", "g", "scheduled task save refuses gold while off", SCHED,
     '      if (input.interactionMode === "gold-standard" && !(yield* isGoldStandardEnabled)) {',
     "      if (false) {", "S"),
    ("G08", "g", "delegated inherit of a gold parent becomes default", S + "mcp/delegatedTaskModes.ts",
     '      ? parentMode === "gold-standard"\n        ? "default"\n        : parentMode',
     "      ? parentMode", "S"),
    ("G09", "g", "CLI theme write scrubs goldStandardEnabled", S + "cli/theme.ts",
     '      !buildEnabled && "goldStandardEnabled" in rawUpdated', "      false", "S"),
    ("G10", "g2", "client atom: thread run status forced off while off",
     "packages/client-runtime/src/state/server.ts",
     "      if (!get(goldStandardEnabledAtom(environmentId))) {", "      if (false) {", "C"),
    ("G11", "g2", "client resume masks the mode", "packages/client-runtime/src/state/resumeThread.ts",
     "    input.goldStandardEnabled === true,\n", "    true,\n", "C"),
    ("G12", "g2", "mobile outbox snapshot masks the mode", "apps/mobile/src/state/thread-outbox-model.ts",
     "      goldStandardEnabled,\n    ),\n  };", "      true,\n    ),\n  };", "C"),
    ("G13", "g2", "nitro outbox masks the mode", "apps/mobile-nitro/src/state/threadOutbox.logic.ts",
     "    serverSettings,\n", "    { goldStandardEnabled: true },\n", "C"),
    ("G14", "g2", "web new thread masks a carried mode", "apps/web/src/hooks/useHandleNewThread.ts",
     "        : effectiveThreadInteractionModeForSettings(rawCarryInteractionMode, targetServerSettings);",
     "        : rawCarryInteractionMode;", "C"),
    ("G15", "g2", "client feature flag reads only goldStandardEnabled", IM,
     "  return settings?.goldStandardEnabled === true;", "  return true;", "C"),
]


def build():
    out, seen = [], set()
    for mid, group, what, path, old, new, tests in m.MUTATIONS:
        if mid in REMOVED:
            continue
        if mid in REPAIRED:
            path, old, new = REPAIRED[mid]
            what = what + " [repaired for STAGE1]"
        tests = CLIENTS if tests is m.CLIENTS else (EVERY if tests is m.EVERY else (
            [m.SWITCH] if tests == [m.SWITCH] else SERVER))
        out.append((mid, group, what, path, old, new, tests))
        seen.add((path, old))
    for mid, group, what, path, old, new, kind in NEW:
        if (path, old) in seen:
            print(f"SKIP {mid}: already covered by an existing pattern")
            continue
        out.append((mid, group, what, path, old, new, SERVER if kind == "S" else CLIENTS))
    return out


m.MUTATIONS = build()
if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["--list"]:
        for row in m.MUTATIONS:
            print(row[0], row[1], len(row[6]), row[2])
        for k, v in REMOVED.items():
            print(f"{k} removed on STAGE1 -> covered by {v}")
        sys.exit(0)
    sys.exit(m.check() if args == ["--check"] else m.run(set(args)))
