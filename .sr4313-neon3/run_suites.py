#!/usr/bin/env python3
"""Run touched Stage 1 test files, touched package suites, and typecheck on a git commit.

Prints concise, machine-readable summaries plus every failing test name so STAGE1 and BASE
can be compared apples-to-apples without guessing.
"""
import json
import os
import re
import subprocess
import sys

OUT = "/tmp/sr-neon3-suites"
ANSI = re.compile(r"\x1b\[[0-9;]*m")

STAGE1_TEST_FILES = [
    "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx",
    "apps/mobile/src/state/thread-task-permissions.test.ts",
    "apps/mobile/src/state/thread-outbox.test.ts",
    "apps/server/src/cli/theme.test.ts",
    "apps/server/src/goldStandard/GoldStandardPass3Exploits.test.ts",
    "apps/server/src/goldStandard/GoldStandardRunner.test.ts",
    "apps/server/src/goldStandard/GoldStandardService.test.ts",
    "apps/server/src/goldStandard/GoldStandardSwitch.test.ts",
    "apps/server/src/mcp/OrchestratorMcpService.schedules.test.ts",
    "apps/server/src/orchestration-v2/ProviderSwitchService.test.ts",
    "apps/server/src/orchestration-v2/RuntimePolicy.test.ts",
    "apps/server/src/orchestration-v2/SubagentProjection.test.ts",
    "apps/server/src/orchestration-v2/ThreadImportService.test.ts",
    "apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts",
    "apps/server/src/orchestration-v2/runtimeLayer.test.ts",
    "apps/server/src/peer/PeerMcpClient.test.ts",
    "apps/server/src/peer/PeerThreadRelay.test.ts",
    "apps/server/src/peer/RemoteDelegation.test.ts",
    "apps/server/src/peer/handoff/ThreadHandoff.test.ts",
    "apps/server/src/project/AgentSessionImporter.test.ts",
    "apps/server/src/project/ProjectService.test.ts",
    "apps/server/src/provider/AgentContextBudget.test.ts",
    "apps/server/src/scheduledTasks/ScheduledTaskService.test.ts",
    "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts",
    "packages/client-runtime/src/interactionMode.test.ts",
    "packages/client-runtime/src/state/resumeThread.test.ts",
]

# Package suites touched by BASE..STAGE1
PACKAGE_SUITES = [
    ("packages/contracts", ["pnpm", "exec", "vp", "test", "run", "packages/contracts"]),
    ("packages/provider-core", ["pnpm", "exec", "vp", "test", "run", "packages/provider-core"]),
    ("packages/client-runtime", ["pnpm", "exec", "vp", "test", "run", "packages/client-runtime"]),
    ("apps/mobile-nitro", ["pnpm", "exec", "vp", "test", "run", "apps/mobile-nitro"]),
    ("apps/mobile", ["pnpm", "exec", "vp", "test", "run", "apps/mobile"]),
    ("apps/web-unit", ["pnpm", "--filter", "@t3tools/web", "exec", "vp", "test", "run", "--project", "unit"]),
    ("apps/server", ["pnpm", "exec", "vp", "test", "run", "apps/server"]),
]


def run_vitest(label, cmd):
    os.makedirs(OUT, exist_ok=True)
    report = f"{OUT}/{label.replace('/', '_')}.json"
    if os.path.exists(report):
        os.remove(report)
    full_cmd = [*cmd, "--reporter=default", "--reporter=json", f"--outputFile.json={report}"]
    proc = subprocess.run(full_cmd, capture_output=True, text=True)
    out = ANSI.sub("", proc.stdout + "\n" + proc.stderr)
    passed = failed_tests = skipped = total = 0
    fails = []
    file_fails = []
    if os.path.exists(report):
        try:
            data = json.load(open(report))
            passed = data.get("numPassedTests", 0)
            failed_tests = data.get("numFailedTests", 0)
            skipped = data.get("numPendingTests", 0)
            total = data.get("numTotalTests", 0)
            root = os.getcwd()
            for tr in data.get("testResults", []):
                rel = os.path.relpath(tr.get("name", ""), root)
                af = [a for a in tr.get("assertionResults", []) if a.get("status") == "failed"]
                for a in af:
                    msg = ""
                    fms = a.get("failureMessages") or []
                    if fms:
                        msg = fms[0].splitlines()[0][:140]
                    fails.append(f"{rel} > {a.get('fullName', '')} :: {msg}")
                if tr.get("status") == "failed" and not af:
                    msg = str(tr.get("message", "")).splitlines()[0][:160] if tr.get("message") else ""
                    file_fails.append(f"{rel} > (file load/suite error) {msg}")
        except Exception as exc:
            file_fails.append(f"(json parse error: {exc})")
    else:
        file_fails.append("(no json report)")
    print(
        f"SUITE {label} exit={proc.returncode} total={total} passed={passed} failed={failed_tests} skipped={skipped} file_errs={len(file_fails)}",
        flush=True,
    )
    for item in fails[:80]:
        print(f"    FAIL {item}", flush=True)
    if len(fails) > 80:
        print(f"    (+{len(fails) - 80} more test fails)", flush=True)
    for item in file_fails[:40]:
        print(f"    FILE_FAIL {item}", flush=True)
    if len(file_fails) > 40:
        print(f"    (+{len(file_fails) - 40} more file fails)", flush=True)


def run_typecheck(save_path=None):
    env = dict(os.environ)
    env["GOMAXPROCS"] = "2"
    env["GOGC"] = "50"
    env["RAYON_NUM_THREADS"] = "2"
    proc = subprocess.run(
        ["pnpm", "exec", "effect-tsgo", "vp", "check"],
        capture_output=True,
        text=True,
        env=env,
    )
    if proc.returncode in (137, -9):
        proc = subprocess.run(
            ["pnpm", "exec", "effect-tsgo", "vp", "check"],
            capture_output=True,
            text=True,
            env={**env, "GOMAXPROCS": "1", "RAYON_NUM_THREADS": "1", "GOGC": "25"},
        )
    out = ANSI.sub("", proc.stdout + "\n" + proc.stderr)
    lines = [l for l in out.splitlines() if l.strip()]
    if save_path:
        with open(save_path, "w") as f:
            f.write("\n".join(lines) + "\n")
    # Print compact diagnostic summary (exclude timing line)
    headers = [
        l.strip()[:220]
        for l in lines
        if re.search(r"Found \d+ error|error TS\d+:|^\s*[×✖x]\s|╭─\[|,-\[|\.tsx?:\d+:\d+", l)
    ]
    print(f"TYPECHECK exit={proc.returncode} total_lines={len(lines)} headers={len(headers)}", flush=True)
    for h in headers[:180]:
        print(f"    TC {h}", flush=True)
    if len(headers) > 180:
        print(f"    (+{len(headers) - 180} more headers)", flush=True)
    if len(headers) <= 2 and proc.returncode != 0:
        for l in lines[:40]:
            print(f"    TC_RAW {l[:220]}", flush=True)
    return lines


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    save_path = sys.argv[2] if len(sys.argv) > 2 else None
    head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    print(f"RUN_SUITES commit={head} mode={mode}", flush=True)

    if mode in ("stage1-files", "all"):
        existing = [f for f in STAGE1_TEST_FILES if os.path.exists(f)]
        missing = [f for f in STAGE1_TEST_FILES if not os.path.exists(f)]
        print(f"STAGE1_FILES present={len(existing)} missing={missing}", flush=True)
        if existing:
            run_vitest("stage1-files", ["pnpm", "exec", "vp", "test", "run", *existing])

    if mode in ("pkgs-fast", "all"):
        for label, cmd in PACKAGE_SUITES[:6]:
            run_vitest(label, cmd)

    if mode in ("server", "all"):
        for label, cmd in PACKAGE_SUITES[6:]:
            run_vitest(label, cmd)

    if mode in ("typecheck", "all"):
        run_typecheck(save_path)

    print("RUN_SUITES_DONE", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
