#!/usr/bin/env bash
# OPUS3 (#4313): package suites, the changed test files, and the type check, summarised.
set -u
OUT=.opus3/out
mkdir -p "$OUT"
git log -1 --format='HEAD %H %s' | cut -c1-120
CHANGED=(
  apps/mobile-nitro/src/state/newChat.test.ts
  apps/mobile-nitro/src/state/threadOutbox.logic.test.ts
  apps/mobile-nitro/src/state/threads.logic.test.ts
  apps/mobile/src/features/threads/new-task-flow-provider.test.tsx
  apps/mobile/src/state/thread-outbox.test.ts
  apps/mobile/src/state/thread-task-permissions.test.ts
  apps/server/src/cli/theme.test.ts
  apps/server/src/goldStandard/GoldStandardPass3Exploits.test.ts
  apps/server/src/goldStandard/GoldStandardRegistryAudit.test.ts
  apps/server/src/goldStandard/GoldStandardReview2Attacks.test.ts
  apps/server/src/goldStandard/GoldStandardRunner.test.ts
  apps/server/src/goldStandard/GoldStandardService.test.ts
  apps/server/src/goldStandard/GoldStandardSwitch.test.ts
  apps/server/src/mcp/OrchestratorMcpService.schedules.test.ts
  apps/server/src/orchestration-v2/ProviderSwitchService.test.ts
  apps/server/src/orchestration-v2/RuntimePolicy.test.ts
  apps/server/src/orchestration-v2/SubagentProjection.test.ts
  apps/server/src/orchestration-v2/ThreadImportService.test.ts
  apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts
  apps/server/src/orchestration-v2/runtimeLayer.test.ts
  apps/server/src/peer/PeerMcpClient.test.ts
  apps/server/src/peer/PeerThreadRelay.test.ts
  apps/server/src/peer/RemoteDelegation.test.ts
  apps/server/src/peer/handoff/ThreadHandoff.test.ts
  apps/server/src/project/AgentSessionImporter.test.ts
  apps/server/src/project/ProjectService.test.ts
  apps/server/src/provider/AgentContextBudget.test.ts
  apps/server/src/scheduledTasks/ScheduledTaskService.test.ts
  apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts
  apps/web/src/hooks/useHandleNewThread.test.ts
  packages/client-runtime/src/interactionMode.test.ts
  packages/client-runtime/src/state/resumeThread.test.ts
)
present=()
for f in "${CHANGED[@]}"; do if [ -f "$f" ]; then present+=("$f"); else echo "ABSENT $f"; fi; done
pnpm exec vp test run "${present[@]}" --reporter=json --outputFile.json="$OUT/changed.json" \
  > "$OUT/changed.log" 2>&1
echo "CHANGED-FILES exit=$? (${#present[@]} files)"
python3 .opus3/summ.py "$OUT/changed.json"
for d in packages/client-runtime packages/contracts packages/provider-core apps/web apps/mobile \
  apps/mobile-nitro apps/server; do
  n=$(echo "$d" | tr / _)
  pnpm exec vp test run "$d/" --reporter=json --outputFile.json="$OUT/$n.json" > "$OUT/$n.log" 2>&1
  echo "SUITE $d exit=$?"
  python3 .opus3/summ.py "$OUT/$n.json"
done
timeout 2400 pnpm exec effect-tsgo vp check > "$OUT/check.log" 2>&1
echo "TYPECHECK exit=$?"
grep -E "error|✗|×" "$OUT/check.log" | grep -oE "^[^ :(]+\.[cm]?[jt]sx?" | sort | uniq -c | sort -rn | head -60
grep -ciE "error" "$OUT/check.log" | sed 's/^/TYPECHECK error-lines=/'
tail -25 "$OUT/check.log"
exit 0
