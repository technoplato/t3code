#!/usr/bin/env bash
set -u

echo "=== STEP 1: Builder added/changed tests + policy tests (on GATE) ==="
pnpm exec vp test run \
  apps/server/src/goldStandard/GoldStandardSwitch.test.ts \
  apps/server/src/goldStandard/GoldStandardService.test.ts \
  apps/server/src/goldStandard/GoldStandardRunner.test.ts \
  apps/server/src/goldStandard/GoldStandardPass3Exploits.test.ts \
  apps/server/src/orchestration-v2/SubagentProjection.test.ts \
  apps/server/src/orchestration-v2/ThreadImportService.test.ts \
  apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.test.ts \
  apps/server/src/orchestration-v2/runtimeLayer.test.ts \
  apps/server/src/provider/AgentContextBudget.test.ts \
  apps/server/src/scheduledTasks/ScheduledTaskService.test.ts \
  apps/server/src/policy/ManagedPolicy.test.ts \
  apps/server/src/policy/managedLimits.test.ts \
  apps/server/src/policy/policyTemplates.test.ts \
  apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts \
  packages/client-runtime/src/interactionMode.test.ts
S1=$?
echo "STEP1_EXIT=$S1"

echo "=== STEP 2: i18n:check ==="
node scripts/i18n-check.ts
S2=$?
echo "STEP2_EXIT=$S2"

echo "=== STEP 3: effect-tsgo vp check on all 45 builder-changed files ==="
git fetch origin 94872fe0236 f4cc571179ee46bbc6d88f8c6dc467d6bd62f41c 2>/dev/null || true
CHANGED_FILES=$(git diff --name-only 94872fe0236..f4cc571179ee46bbc6d88f8c6dc467d6bd62f41c 2>/dev/null || echo "")
if [ -n "$CHANGED_FILES" ]; then
  pnpm exec effect-tsgo vp check $CHANGED_FILES
  S3=$?
else
  pnpm exec effect-tsgo vp check \
    packages/contracts/src/goldStandard.ts \
    packages/contracts/src/settings.ts \
    packages/client-runtime/src/interactionMode.ts \
    packages/client-runtime/src/interactionMode.test.ts \
    packages/client-runtime/src/state/server.ts \
    packages/provider-core/src/server/subagentProjection.ts \
    apps/server/src/goldStandard/GoldStandardService.ts \
    apps/server/src/goldStandard/GoldStandardSwitch.test.ts \
    apps/server/src/mcp/McpHttpServer.ts \
    apps/server/src/mcp/McpInvocationContext.ts \
    apps/server/src/mcp/toolkits/goldStandard/handlers.ts \
    apps/server/src/orchestration-v2/Orchestrator.ts \
    apps/server/src/orchestration-v2/ProviderTurnStartService.ts \
    apps/server/src/orchestration-v2/RuntimePolicy.ts \
    apps/server/src/orchestration-v2/ThreadImportService.ts \
    apps/server/src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts \
    apps/server/src/scheduledTasks/ScheduledTaskService.ts \
    apps/server/src/ws.ts \
    apps/web/src/components/ChatView.tsx \
    apps/web/src/components/CommandPalette.tsx \
    apps/web/src/components/ComposerContextPermissions.tsx \
    apps/web/src/components/chat/ChatComposer.tsx \
    apps/web/src/components/chat/ComposerGoldStandardBanner.tsx \
    apps/web/src/components/chat/ComposerGoldStandardBanner.test.ts \
    apps/web/src/components/chat/useComposerMenuItems.ts \
    apps/web/src/components/chat/useComposerSend.ts \
    apps/mobile/src/features/threads/GoldStandardStatusStrip.tsx \
    apps/mobile/src/features/threads/ThreadSettingsSheet.tsx \
    apps/mobile/src/features/threads/new-task-flow-provider.tsx \
    apps/mobile/src/state/use-thread-composer-state.ts \
    apps/mobile-nitro/src/features/modelPicker/ModelPicker.tsx \
    apps/mobile-nitro/src/features/newChat/NewChatScreen.tsx \
    apps/mobile-nitro/src/features/thread/GoldStandardStatusCard.tsx \
    apps/mobile-nitro/src/state/newChat.ts \
    apps/mobile-nitro/src/state/threads.ts
  S3=$?
fi
echo "STEP3_EXIT=$S3"

echo "=== STEP 4: Independent Attack Suite ==="
pnpm exec vp test run apps/server/src/goldStandard/GoldStandardSwitchAuditAttack.test.ts
S4=$?
echo "STEP4_EXIT=$S4"

echo "=== STEP 5: Point 6 — Decode with real 0f9f3695ab4 contracts in sibling worktree ==="
git fetch origin scratch/sr4313-neon-old:refs/remotes/origin/scratch/sr4313-neon-old --depth=1 2>/dev/null || git fetch origin 0f9f3695ab4 --depth=1 2>/dev/null || true
git worktree remove --force ../old-0f9f3695ab4 2>/dev/null || true
git worktree add --detach ../old-0f9f3695ab4 0f9f3695ab4 2>/dev/null || git worktree add --detach ../old-0f9f3695ab4 origin/scratch/sr4313-neon-old
WT_EXIT=$?
echo "WORKTREE_ADD_EXIT=$WT_EXIT"
if [ "$WT_EXIT" -eq 0 ]; then
  ln -s "$(pwd)/node_modules" ../old-0f9f3695ab4/node_modules
  ln -s "$(pwd)/packages/contracts/node_modules" ../old-0f9f3695ab4/packages/contracts/node_modules
  pnpm exec vp test run packages/contracts/src/sr4313Point6OldBuild.test.ts
  S5=$?
  rm -f ../old-0f9f3695ab4/node_modules ../old-0f9f3695ab4/packages/contracts/node_modules
  git worktree remove --force ../old-0f9f3695ab4
else
  S5=99
fi
echo "STEP5_EXIT=$S5"

echo "=== RUN1 SUMMARY: S1=$S1 S2=$S2 S3=$S3 S4=$S4 S5=$S5 ==="
exit 0
