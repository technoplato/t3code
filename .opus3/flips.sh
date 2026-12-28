#!/usr/bin/env bash
# OPUS3 (#4313): the two flips. Each edits, runs, and restores.
set -u
G=apps/server/src/goldStandard/GoldStandardGate.ts
T=(apps/server/src/goldStandard/*.test.ts apps/server/src/orchestration-v2/RuntimePolicy.test.ts apps/server/src/mcp/OrchestratorMcpService.schedules.test.ts apps/server/src/orchestration-v2/SubagentProjection.test.ts)
T=($(printf '%s\n' "${T[@]}" | grep -v Opus3))
run(){ pnpm exec vp test run "$@" 2>&1 | tee /tmp/flip.log | grep -E "Test Files|Tests " | tail -2; grep -E "^ *(FAIL|×) " /tmp/flip.log | sed 's/^ *//' | cut -c1-160 | sort -u | head -40; }
echo "== F1 constant true"; grep -c "GOLD_STANDARD_BUILD_ENABLED = false;" $G
sed -i 's/GOLD_STANDARD_BUILD_ENABLED = false;/GOLD_STANDARD_BUILD_ENABLED = true;/' $G
run "${T[@]}"; git checkout -- $G
echo "== F2 shipping file provides the test layer"
cat > apps/server/src/goldStandard/opus3Ships.ts <<'TS'
import * as GoldStandardGate from "./GoldStandardGate.ts";
export const layerOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);
TS
run apps/server/src/goldStandard/GoldStandardSwitch.test.ts
rm -f apps/server/src/goldStandard/opus3Ships.ts; git status --short | head
