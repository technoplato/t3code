#!/usr/bin/env bash
# Review probe for #4313 (scratch branch only, never merge).
# Runs one slice of the suites in the cloud and prints a short, greppable summary.
# usage: suite.sh focused | server <i/n> | mobile | extra | check
set -u
what="${1:-}"
shard="${2:-}"
out=/tmp/sr
mkdir -p "$out"
root="$(git rev-parse --show-toplevel)"
cd "$root" || exit 2
echo "SR HEAD $(git rev-parse HEAD) what=$what shard=$shard node=$(node -v) cpus=$(nproc)"

pnpm install --frozen-lockfile > "$out/install.log" 2>&1
echo "SR install exit=$?"
tail -n 3 "$out/install.log"

summarize() {
  # $1 label, $2 json, $3 log
  node "$out/summary.cjs" "$1" "$2" "$3" "$root"
}

cat > "$out/summary.cjs" <<'EOF'
const fs = require("node:fs");
const path = require("node:path");
const [label, jsonPath, logPath, root] = process.argv.slice(2);
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
let log = "";
try { log = strip(fs.readFileSync(logPath, "utf8")); } catch {}
for (const line of log.split("\n")) {
  if (/^\s*(Test Files|Tests|Errors|Duration)\s/.test(line)) console.log(`SR ${label} LOG ${line.trim()}`);
}
let report;
try { report = JSON.parse(fs.readFileSync(jsonPath, "utf8")); } catch (error) {
  console.log(`SR ${label} NOJSON ${String(error).slice(0, 160)}`);
  const fails = [...new Set(log.split("\n").filter((l) => /^\s*(FAIL|×)\s/.test(l)).map((l) => l.trim().slice(0, 230)))].sort();
  for (const line of fails) console.log(`SR ${label} LOGFAIL ${line}`);
  console.log(`SR ${label} LOGTAIL ${log.trim().split("\n").slice(-12).join(" | ").slice(0, 1500)}`);
  process.exit(0);
}
console.log(
  `SR ${label} TOTALS suites=${report.numTotalTestSuites} failedSuites=${report.numFailedTestSuites} tests=${report.numTotalTests} passed=${report.numPassedTests} failed=${report.numFailedTests} pending=${report.numPendingTests} todo=${report.numTodoTests} success=${report.success}`,
);
const lines = [];
for (const file of report.testResults ?? []) {
  const rel = path.relative(root, file.name);
  const failed = (file.assertionResults ?? []).filter((a) => a.status === "failed");
  if (file.status === "failed" && failed.length === 0) {
    lines.push(`SR ${label} FILEFAIL ${rel} :: ${String(file.message ?? "").split("\n")[0].slice(0, 220)}`);
  }
  for (const a of failed) {
    const message = strip(String((a.failureMessages ?? [])[0] ?? "")).split("\n");
    const why = process.env.SR_VERBOSE === "1" ? message.slice(0, 14).join(" \\n ").slice(0, 1600) : message[0].slice(0, 170);
    lines.push(`SR ${label} FAIL ${rel} :: ${a.fullName} :: ${why}`);
  }
}
for (const line of lines.sort()) console.log(line);
console.log(`SR ${label} FAILCOUNT ${lines.length}`);
if (process.env.SR_VERBOSE === "1") {
  for (const file of report.testResults ?? []) {
    for (const a of file.assertionResults ?? []) {
      if (a.status !== "pending" && a.status !== "skipped") console.log(`SR ${label} RAN ${a.status} :: ${a.fullName}`);
    }
  }
  for (const line of log.split("\n")) if (/SRF2/.test(line)) console.log(`SR ${label} OUT ${line.trim().slice(0, 900)}`);
}
EOF

run_vitest() {
  # $1 label, $2 dir, rest: args
  local label="$1" dir="$2"
  shift 2
  local json="$out/$label.json" log="$out/$label.log"
  ( cd "$dir" && timeout --signal=KILL 3000 pnpm exec vp test run "$@" \
      --reporter=default --reporter=json --outputFile.json="$json" ) > "$log" 2>&1
  echo "SR $label exit=$?"
  summarize "$label" "$json" "$log"
}

# Test files the #4313 commits add or change (BASE..STAGE1), plus the two mobile suites of point 6.
FOCUSED_SERVER=(
  apps/server/src/goldStandard/GoldStandardPass3Exploits.test.ts
  apps/server/src/goldStandard/GoldStandardRunner.test.ts
  apps/server/src/goldStandard/GoldStandardService.test.ts
  apps/server/src/goldStandard/GoldStandardSwitch.test.ts
  apps/server/src/orchestration-v2/RuntimePolicy.test.ts
  apps/server/src/orchestration-v2/SubagentProjection.test.ts
  apps/server/src/orchestration-v2/ThreadImportService.test.ts
  apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts
  apps/server/src/orchestration-v2/runtimeLayer.test.ts
  apps/server/src/provider/AgentContextBudget.test.ts
  apps/server/src/scheduledTasks/ScheduledTaskService.test.ts
)
FOCUSED_OTHER=(
  apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts
  packages/client-runtime/src/interactionMode.test.ts
)
FOCUSED_MOBILE=(
  apps/mobile/src/features/threads/new-task-flow-provider.test.tsx
  apps/mobile/src/state/thread-task-permissions.test.ts
)
existing() {
  local f
  for f in "$@"; do
    if [ -f "$f" ]; then echo "$f"; else echo "SR MISSING $f" >&2; fi
  done
}

case "$what" in
  focused)
    mapfile -t files < <(existing "${FOCUSED_MOBILE[@]}")
    run_vitest focused-mobile "$root" "${files[@]}"
    mapfile -t files < <(existing "${FOCUSED_OTHER[@]}")
    run_vitest focused-other "$root" "${files[@]}"
    mapfile -t files < <(existing "${FOCUSED_SERVER[@]}")
    run_vitest focused-server "$root" "${files[@]}"
    ;;
  server)
    run_vitest "server-${shard//\//of}" "$root/apps/server" "--shard=$shard"
    ;;
  mobile)
    run_vitest mobile "$root/apps/mobile" --project unit --project react
    ;;
  extra)
    run_vitest client-runtime "$root/packages/client-runtime"
    run_vitest provider-core "$root/packages/provider-core" --config ../../vite.config.ts --dir .
    run_vitest mobile-nitro "$root" apps/mobile-nitro
    ;;
  webunit)
    run_vitest web-unit "$root/apps/web" --project unit
    run_vitest contracts "$root/packages/contracts"
    ;;
  attack)
    export SR_VERBOSE=1
    run_vitest attack "$root" \
      apps/server/src/goldStandard/Sr4313Fable2Lock.test.ts \
      apps/server/src/ws.test.ts \
      apps/server/src/provider/AgentContextBudget.test.ts \
      apps/server/src/orchestration-v2/runtimeLayer.test.ts \
      packages/client-runtime/src/Sr4313Fable2Client.test.ts \
      apps/server/src/project/AgentSessionImporter.test.ts \
      -t sr4313f2
    ;;
  attackimporter)
    export SR_VERBOSE=1
    run_vitest attackimporter "$root" \
      apps/server/src/project/AgentSessionImporter.test.ts \
      -t sr4313f2
    ;;
  check)
    timeout --signal=KILL 2400 pnpm exec effect-tsgo vp check > "$out/check.log" 2>&1
    echo "SR check exit=$?"
    clean="$(sed 's/\x1b\[[0-9;]*m//g' "$out/check.log")"
    echo "SR check lines=$(printf '%s\n' "$clean" | wc -l)"
    echo "SR check TS-errors=$(printf '%s\n' "$clean" | grep -c -E 'error TS[0-9]+' )"
    echo "SR check found-lines:"
    printf '%s\n' "$clean" | grep -E -i 'found [0-9]+ (error|warning)|[0-9]+ errors?|[0-9]+ warnings?|format|Finished|✖|×' | tail -n 40
    echo "SR check per-file TS errors:"
    printf '%s\n' "$clean" | grep -E 'error TS[0-9]+' | sed -E 's/[(:][0-9]+[,:][0-9]+\)?:? .*//' | sort | uniq -c | sort -rn | head -n 60
    echo "SR check first TS errors:"
    printf '%s\n' "$clean" | grep -E 'error TS[0-9]+' | cut -c1-260 | head -n 60
    echo "SR check tail:"
    printf '%s\n' "$clean" | tail -n 40 | cut -c1-260
    ;;
  checklist)
    timeout --signal=KILL 2400 pnpm exec effect-tsgo vp check > "$out/check.log" 2>&1
    echo "SR checklist exit=$?"
    python3 - "$out/check.log" <<'PY'
import re, sys
text = re.sub(r"\x1b\[[0-9;]*m", "", open(sys.argv[1], errors="replace").read())
lines = text.split("\n")
found = [l.strip() for l in lines if re.search(r"Found \d+ errors?", l)]
print("SR checklist found:", found[-1] if found else "none")
rows = []
rule = None
for l in lines:
    m = re.match(r"^\s*\S\s+([A-Za-z0-9_-]+\([^)]+\)):\s*(.*)$", l)
    if m:
        rule = (m.group(1), m.group(2)[:70])
        continue
    m = re.match(r"^\s*,-\[([^\]]+)\]", l)
    if m and rule:
        loc = m.group(1)
        f = re.sub(r":\d+:\d+$", "", loc)
        rows.append((rule[0], f, loc, rule[1]))
        rule = None
print("SR checklist rows=%d" % len(rows))
for r in sorted(rows):
    kind = "TYPE" if re.search(r"\(TS\d+\)", r[0]) else "LINT"
    print("SRC %s %s %s :: %s" % (kind, r[0], r[2], r[3]))
PY
    ;;
  *)
    echo "usage: suite.sh focused | server <i/n> | mobile | extra | check"
    exit 2
    ;;
esac
echo "SR DONE $what $shard"
