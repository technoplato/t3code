#!/usr/bin/env bash
set -u

echo "=== STEP 4: Independent Attack Suite (21 attacks) ==="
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
  pnpm exec vp test run --silent=false packages/contracts/src/sr4313Point6OldBuild.test.ts
  S5=$?
  rm -f ../old-0f9f3695ab4/node_modules ../old-0f9f3695ab4/packages/contracts/node_modules
  git worktree remove --force ../old-0f9f3695ab4
else
  S5=99
fi
echo "STEP5_EXIT=$S5"

echo "=== RUN2 SUMMARY: S4=$S4 S5=$S5 ==="
exit 0
