#!/usr/bin/env python3
"""Review runner for #4313 stage 1, reviewer fable3 (scratch branch only, never merge).

usage: run.py <commit|-> <task> [<task> ...]
  changed           the builder's changed test files that exist at this commit
  check             vp run check (format, lint, type check)
  pkg:<dir>[:i/n]   a whole package suite, optionally one shard of it
  files:<a,b,...>   named test files
  mutate:<g1,g2>    mutation groups from mutate.py
  mutcheck          mutate.py --check
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time

ANSI = re.compile(r"\x1b\[[0-9;]*m")
S = "apps/server/src/"
CHANGED = [
    S + "goldStandard/GoldStandardSwitch.test.ts",
    S + "orchestration-v2/runtimeLayer.test.ts",
    S + "provider/AgentContextBudget.test.ts",
    S + "scheduledTasks/ScheduledTaskService.test.ts",
    S + "orchestration-v2/ThreadImportService.test.ts",
    S + "orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts",
    S + "orchestration-v2/SubagentProjection.test.ts",
    S + "goldStandard/GoldStandardService.test.ts",
    S + "goldStandard/GoldStandardRunner.test.ts",
    S + "goldStandard/GoldStandardPass3Exploits.test.ts",
    S + "orchestration-v2/RuntimePolicy.test.ts",
    S + "orchestration-v2/ProviderSwitchService.test.ts",
    S + "cli/theme.test.ts",
    S + "mcp/OrchestratorMcpService.schedules.test.ts",
    S + "peer/PeerMcpClient.test.ts",
    S + "peer/PeerThreadRelay.test.ts",
    S + "peer/RemoteDelegation.test.ts",
    S + "peer/handoff/ThreadHandoff.test.ts",
    S + "project/AgentSessionImporter.test.ts",
    S + "project/ProjectService.test.ts",
    "packages/client-runtime/src/interactionMode.test.ts",
    "packages/client-runtime/src/state/resumeThread.test.ts",
    "apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts",
    "apps/mobile/src/state/thread-outbox.test.ts",
    "apps/mobile/src/features/threads/new-task-flow-provider.test.tsx",
    "apps/mobile/src/state/thread-task-permissions.test.ts",
]
VP = ["vp"]


def sh(cmd, timeout=None, cwd=None):
    print(f"$ {cmd}", flush=True)
    proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout, cwd=cwd)
    return proc.returncode, ANSI.sub("", proc.stdout + "\n" + proc.stderr)


def bootstrap():
    global VP
    os.environ["PATH"] = os.path.expanduser("~/.vite-plus/bin") + ":" + os.environ["PATH"]
    os.environ["ELECTRON_SKIP_BINARY_DOWNLOAD"] = "1"
    os.environ["PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD"] = "1"
    os.environ["CI"] = "1"
    code, out = sh("node -v; npm -v; nproc; free -g | head -2; df -h . | tail -1")
    print(out.strip(), flush=True)
    if shutil.which("vp") is None:
        code, out = sh("curl -fsSL --max-time 180 https://vite.plus | bash", timeout=600)
        print("vite.plus installer exit", code, "::", " | ".join(out.strip().splitlines()[-6:])[:600], flush=True)
    if shutil.which("vp") is None:
        code, out = sh("npm i -g vite-plus@1.9.0", timeout=600)
        print("npm vite-plus exit", code, "::", " | ".join(out.strip().splitlines()[-6:])[:600], flush=True)
    if shutil.which("vp") is not None:
        code, out = sh("vp --version; vp i", timeout=1800)
        print("vp i exit", code, "::", " | ".join(out.strip().splitlines()[-8:])[:900], flush=True)
        if code == 0:
            local = os.path.abspath("node_modules/.bin/vp")
            if os.path.exists(local):
                VP = [local]
            print("tests run with:", " ".join(VP), flush=True)
            return
    code, out = sh("npx -y pnpm@12.26.0 install --frozen-lockfile", timeout=1800)
    print("pnpm install exit", code, "::", " | ".join(out.strip().splitlines()[-8:])[:900], flush=True)
    VP = ["npx", "-y", "pnpm@12.26.0", "exec", "vp"]
    if code != 0:
        print("BOOTSTRAP FAILED", flush=True)
        sys.exit(3)


def run_tests(label, files, cwd=None, extra=()):
    report = f"/tmp/sr4313f3-{label}.json"
    if os.path.exists(report):
        os.remove(report)
    started = time.time()
    proc = subprocess.run(
        [*VP, "test", "run", *files, *extra, "--reporter=default", "--reporter=json", f"--outputFile.json={report}"],
        capture_output=True, text=True, cwd=cwd,
    )
    out = ANSI.sub("", proc.stdout + "\n" + proc.stderr)
    took = int(time.time() - started)
    print(f"=== TESTS {label} exit={proc.returncode} seconds={took}", flush=True)
    for line in out.splitlines():
        if re.match(r"\s*(Test Files|Tests|Errors|Duration)\s", line):
            print("   ", line.strip(), flush=True)
    marks = [line.strip() for line in out.splitlines() if "SR4313F3 " in line and "FAIL" not in line[:12]]
    for line in marks[:400]:
        print("    EV " + line[line.index("SR4313F3 ") + 9:][:1800], flush=True)
    root = os.getcwd()
    try:
        data = json.load(open(report))
    except Exception as error:  # noqa: BLE001
        print(f"    NO JSON REPORT ({str(error)[:160]})", flush=True)
        print("    last output: " + " | ".join(out.strip().splitlines()[-25:])[:3000], flush=True)
        return
    print(f"    json: total={data.get('numTotalTests')} passed={data.get('numPassedTests')} failed={data.get('numFailedTests')} pending={data.get('numPendingTests')} files={data.get('numTotalTestSuites')}", flush=True)
    for file in sorted(data.get("testResults", []), key=lambda f: f.get("name", "")):
        rel = os.path.relpath(file.get("name", ""), root)
        results = file.get("assertionResults", [])
        fails = [a for a in results if a.get("status") == "failed"]
        passed = sum(1 for a in results if a.get("status") == "passed")
        print(f"    FILE {rel} status={file.get('status')} passed={passed} failed={len(fails)} total={len(results)}", flush=True)
        if file.get("status") == "failed" and not fails:
            print(f"      FILEFAIL {str(file.get('message', '')).strip()[:700]}", flush=True)
        for a in fails:
            message = " ".join(str(m) for m in a.get("failureMessages", []))
            print(f"      FAIL {rel} > {a.get('fullName', '')[:300]}", flush=True)
            print(f"           {ANSI.sub('', message).strip()[:900]}", flush=True)
    if os.environ.get("SR_VERBOSE") == "1":
        print(out[-12000:], flush=True)


def task_check():
    started = time.time()
    code, out = sh(" ".join(VP) + " run check", timeout=3000)
    print(f"=== CHECK exit={code} seconds={int(time.time() - started)}", flush=True)
    lines = out.splitlines()
    ts = [line.strip() for line in lines if re.search(r"error\s+TS\d+|\bTS\d{4,5}\b", line)]
    print(f"    lines naming a TS error: {len(ts)}", flush=True)
    for line in ts[:150]:
        print("    TS " + line[:300], flush=True)
    summary = [line.strip() for line in lines if re.search(r"Found \d+|\d+ errors?|\d+ warnings?|problems|✖|×", line)]
    for line in summary[:60]:
        print("    SUM " + line[:300], flush=True)
    print("    tail: " + "\n          ".join(lines[-60:])[:6000], flush=True)


def main():
    commit, tasks = sys.argv[1], sys.argv[2:]
    here = os.path.dirname(os.path.abspath(__file__))
    if commit != "-":
        tools = "/tmp/sr4313f3-tools"
        shutil.rmtree(tools, ignore_errors=True)
        shutil.copytree(here, tools)
        code, out = sh(f"git fetch origin {commit} 2>&1; git checkout --detach {commit} 2>&1 | tail -2; git log -1 --format=%H")
        print(out.strip()[-600:], flush=True)
        here = tools
    code, out = sh("git log -1 --format='HEAD %H %s'; git status --short | head -5")
    print(out.strip(), flush=True)
    bootstrap()
    for task in tasks:
        if task == "changed":
            run_tests("changed", [f for f in CHANGED if os.path.exists(f)])
            missing = [f for f in CHANGED if not os.path.exists(f)]
            print(f"    not present at this commit: {missing}", flush=True)
        elif task == "check":
            task_check()
        elif task == "attack":
            run_tests("attack-lock-client", ["apps/server/src/goldStandard/Sr4313F3Lock.test.ts", "packages/client-runtime/src/Sr4313F3Client.test.ts"])
            run_tests("attack-stored", ["apps/server/src/orchestration-v2/runtimeLayer.test.ts"], extra=["-t", "SR4313F3"])
        elif task == "mobile26":
            run_tests("mobile26", ["apps/mobile/src/features/threads/new-task-flow-provider.test.tsx", "apps/mobile/src/state/thread-task-permissions.test.ts"])
        elif task.startswith("pkg:"):
            parts = task.split(":")
            extra = ["--shard", parts[2]] if len(parts) > 2 else []
            run_tests("pkg-" + parts[1].replace("/", "-") + ("-" + parts[2].replace("/", "of") if len(parts) > 2 else ""), [], cwd=parts[1], extra=extra)
        elif task.startswith("files:"):
            run_tests("files", [f for f in task[6:].split(",") if os.path.exists(f)])
        elif task == "mutcheck":
            code, out = sh(f"python3 {here}/mutate.py --check")
            print(out, flush=True)
        elif task.startswith("mutate:"):
            os.environ["SR_VP"] = " ".join(VP)
            proc = subprocess.run(["python3", f"{here}/mutate.py", *task[7:].split(",")])
            print(f"=== MUTATE {task} exit={proc.returncode}", flush=True)
        else:
            print(f"unknown task {task}", flush=True)
    print("RUN COMPLETE (failures listed above are data, not a runner error)", flush=True)


if __name__ == "__main__":
    main()
