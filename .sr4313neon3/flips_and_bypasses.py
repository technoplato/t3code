#!/usr/bin/env python3
"""Flips (Point 3) and lock-guard bypass probe for #4313 Stage 1 (scratch branch only)."""
import json
import os
import re
import subprocess
import sys

GATE = "apps/server/src/goldStandard/GoldStandardGate.ts"
SWITCH = "apps/server/src/goldStandard/GoldStandardSwitch.test.ts"
BUILDER_SERVER_TESTS = [
    SWITCH,
    "apps/server/src/goldStandard/GoldStandardRegistryAudit.test.ts",
    "apps/server/src/goldStandard/GoldStandardReview2Attacks.test.ts",
    "apps/server/src/orchestration-v2/runtimeLayer.test.ts",
    "apps/server/src/orchestration-v2/RuntimePolicy.test.ts",
    "apps/server/src/orchestration-v2/ProviderSwitchService.test.ts",
    "apps/server/src/orchestration-v2/ThreadImportService.test.ts",
    "apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts",
    "apps/server/src/scheduledTasks/ScheduledTaskService.test.ts",
    "apps/server/src/mcp/OrchestratorMcpService.schedules.test.ts",
    "apps/server/src/provider/AgentContextBudget.test.ts",
    "apps/server/src/peer/PeerMcpClient.test.ts",
    "apps/server/src/cli/theme.test.ts",
]

CASES = [
    (
        "FLIP1-CONSTANT-TRUE",
        "Set GOLD_STANDARD_BUILD_ENABLED = true and run builder server tests",
        [(GATE, "export const GOLD_STANDARD_BUILD_ENABLED = false;", "export const GOLD_STANDARD_BUILD_ENABLED = true;")],
        BUILDER_SERVER_TESTS,
    ),
    (
        "FLIP2A-SHIPPED-DIRECT",
        "Shipped file directly calls GoldStandardBuildGate.layerTest(true)",
        [(
            "apps/server/src/goldStandard/shipsDirectOn.ts",
            None,
            'import * as GoldStandardGate from "./GoldStandardGate.ts";\nexport const layerOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);\n',
        )],
        [SWITCH],
    ),
    (
        "FLIP2B-SHIPPED-VIA-TESTKIT",
        "Shipped file imports a .testkit.ts helper that exports GoldStandardBuildGate.layerTest(true)",
        [
            (
                "apps/server/src/goldStandard/bypassHelper.testkit.ts",
                None,
                'import * as GoldStandardGate from "./GoldStandardGate.ts";\nexport const layerOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);\n',
            ),
            (
                "apps/server/src/goldStandard/shipsViaTestkit.ts",
                None,
                'import { layerOn } from "./bypassHelper.testkit.ts";\nexport const shippedEnabledLayer = layerOn;\n',
            ),
        ],
        [SWITCH],
    ),
    (
        "FLIP2C-SHIPPED-INDIRECT-PROP",
        "Shipped file accesses layerTest via namespace indirection without naming BuildGate",
        [(
            "apps/server/src/goldStandard/shipsIndirectOn.ts",
            None,
            'import * as G from "./GoldStandardGate.ts";\nconst tag = (G as Record<string, { readonly layerTest: (b: boolean) => unknown }>)["Gold" + "StandardBuild" + "Gate"]!;\nexport const shippedIndirectLayer = tag.layerTest(true);\n',
        )],
        [SWITCH],
    ),
]


def run_case(cid, desc, edits, tests):
    originals = {}
    created = []
    report = f"/tmp/sr-neon3-flip-{cid}.json"
    if os.path.exists(report):
        os.remove(report)
    try:
        for path, old, new in edits:
            if old is None:
                open(path, "w").write(new)
                created.append(path)
            else:
                orig = open(path).read()
                originals[path] = orig
                assert orig.count(old) == 1
                open(path, "w").write(orig.replace(old, new, 1))
        proc = subprocess.run(
            ["pnpm", "exec", "vp", "test", "run", *tests, "--reporter=default", "--reporter=json", f"--outputFile.json={report}"],
            capture_output=True, text=True,
        )
        fails = []
        if os.path.exists(report):
            data = json.load(open(report))
            for f in data.get("testResults", []):
                rel = os.path.relpath(f.get("name", ""), os.getcwd())
                for a in f.get("assertionResults", []):
                    if a.get("status") == "failed":
                        fails.append(f"{rel.split('/')[-1]} > {a.get('fullName', '')}")
        verdict = "RED" if proc.returncode != 0 else "GREEN"
        print(f"CASE {cid} {verdict} exit={proc.returncode} fails={len(fails)} :: {desc}", flush=True)
        for fn in fails[:20]:
            print(f"  fail: {fn[:200]}", flush=True)
        if len(fails) > 20:
            print(f"  (+{len(fails) - 20} more)", flush=True)
    finally:
        for p in created:
            if os.path.exists(p):
                os.remove(p)
        for p, orig in originals.items():
            open(p, "w").write(orig)


if __name__ == "__main__":
    for case in CASES:
        run_case(*case)
    st = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if st == "" else f"TREE NOT CLEAN: {st}")
