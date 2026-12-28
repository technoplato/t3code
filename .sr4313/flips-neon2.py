#!/usr/bin/env python3
"""Independent Stage 1 review flip tests for #4313 (scratch branch only).

Flip 1:  Set GOLD_STANDARD_BUILD_ENABLED = true in GoldStandardGate.ts, run builder tests.
Flip 2a: Provide GoldStandardBuildGate.layerTest(true) from apps/server/src/server.ts, run builder tests.
Flip 2b: Call isGoldStandardEnabledForSettings(resolved, true) in apps/server/src/serverSettings.ts
         without referencing GoldStandardBuildGate, run GoldStandardSwitch.test.ts.
Restores every modified file cleanly in finally blocks.
"""
import re
import subprocess
import sys

GSG = "apps/server/src/goldStandard/GoldStandardGate.ts"
SERVER = "apps/server/src/server.ts"
SETTINGS = "apps/server/src/serverSettings.ts"

BUILDER_TESTS = [
    "apps/server/src/goldStandard/GoldStandardSwitch.test.ts",
    "apps/server/src/goldStandard/GoldStandardService.test.ts",
    "apps/server/src/goldStandard/GoldStandardRunner.test.ts",
    "apps/server/src/goldStandard/GoldStandardPass3Exploits.test.ts",
    "apps/server/src/orchestration-v2/RuntimePolicy.test.ts",
    "apps/server/src/provider/AgentContextBudget.test.ts",
    "apps/server/src/orchestration-v2/runtimeLayer.test.ts",
]

def run_vitest(args):
    proc = subprocess.run(["pnpm", "exec", "vp", "test", "run", *args], capture_output=True, text=True)
    out = re.sub(r"\x1b\[[0-9;]*m", "", proc.stdout + "\n" + proc.stderr)
    tests_line = next((line.strip() for line in out.splitlines() if re.match(r"\s*Tests\s", line)), "no Tests line")
    fails = sorted({line.strip()[:240] for line in out.splitlines() if re.match(r"\s*(FAIL|×)\s", line)})
    return proc.returncode, tests_line, fails, out

def run_flip(label, path, old, new, test_batches):
    orig = open(path).read()
    assert orig.count(old) == 1, f"{label}: pattern matched {orig.count(old)} times in {path}"
    open(path, "w").write(orig.replace(old, new))
    try:
        print(f"=== {label} ({path}) ===", flush=True)
        any_fail = False
        for batch_name, args in test_batches:
            rc, summary, fails, out = run_vitest(args)
            if rc != 0:
                any_fail = True
            print(f"  [{batch_name}] exit={rc} :: {summary}", flush=True)
            for f in fails:
                print(f"    {f}", flush=True)
            if rc != 0 and not fails:
                print("    (no FAIL line) " + " | ".join(out.strip().splitlines()[-5:])[:400], flush=True)
        print(f"=== {label} VERDICT: {'CAUGHT (RED)' if any_fail else 'MISSED (GREEN)'} ===", flush=True)
    finally:
        open(path, "w").write(orig)

def main():
    # Flip 1: GOLD_STANDARD_BUILD_ENABLED = true
    run_flip(
        "FLIP1_CONSTANT_TRUE",
        GSG,
        "export const GOLD_STANDARD_BUILD_ENABLED = false;",
        "export const GOLD_STANDARD_BUILD_ENABLED = true;",
        [
            ("switch+service+runner+pass3+policy", BUILDER_TESTS[:5]),
            ("AgentContextBudget", [BUILDER_TESTS[5], "-t", "Gold Standard"]),
            ("runtimeLayer", [BUILDER_TESTS[6], "-t", "#4313|Gold Standard"]),
        ],
    )

    # Flip 2a: shipping file provides GoldStandardBuildGate.layerTest(true)
    run_flip(
        "FLIP2A_SHIPPING_PROVIDES_LAYER_TEST",
        SERVER,
        'import * as GoldStandardService from "./goldStandard/GoldStandardService.ts";',
        'import * as GoldStandardGate from "./goldStandard/GoldStandardGate.ts";\n'
        'import * as GoldStandardService from "./goldStandard/GoldStandardService.ts";\n'
        'const _attackLayer = GoldStandardGate.GoldStandardBuildGate.layerTest(true); void _attackLayer;',
        [
            ("GoldStandardSwitch", [BUILDER_TESTS[0]]),
        ],
    )

    # Flip 2b: shipping file calls isGoldStandardEnabledForSettings(resolved, true) without naming GoldStandardBuildGate
    run_flip(
        "FLIP2B_SHIPPING_CALLS_ENABLED_FOR_SETTINGS_TRUE",
        SETTINGS,
        "      goldStandardEnabled: GoldStandardGate.isGoldStandardEnabledForSettings(\n"
        "        resolved,\n"
        "        goldStandardBuildEnabled,\n"
        "      ),",
        "      goldStandardEnabled: GoldStandardGate.isGoldStandardEnabledForSettings(\n"
        "        resolved,\n"
        "        true,\n"
        "      ),",
        [
            ("GoldStandardSwitch", [BUILDER_TESTS[0]]),
        ],
    )

    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if status == "" else f"TREE NOT CLEAN: {status}", flush=True)
    return 0

if __name__ == "__main__":
    sys.exit(main())
