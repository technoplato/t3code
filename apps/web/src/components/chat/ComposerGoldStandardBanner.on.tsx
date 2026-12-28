import {
  buildGoldStandardStatusBadgeForRun,
  type GoldStandardStatusBadgeModel,
} from "@t3tools/client-runtime/interaction-mode.on";
import type {
  GoldStandardRunSummary,
  GoldStandardThreadRunStatus,
} from "@t3tools/contracts/goldStandard.on";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { mSource, msg } from "gt-react";
import { AlertTriangleIcon, BadgeCheckIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

function formatGoldDetails(
  badge: GoldStandardStatusBadgeModel,
  run: GoldStandardRunSummary | null,
): string {
  const parts: Array<string> = [];
  if (badge.phase !== null) {
    parts.push(`Phase: ${badge.phase.replaceAll("_", " ")}`);
  }
  if (badge.cellsLabel !== null) {
    parts.push(`Cells: ${badge.cellsLabel}`);
  }
  if (badge.ideasLabel !== null) {
    parts.push(`Ideas: ${badge.ideasLabel}`);
  }
  if (run !== null && run.receiptsCount > 0) {
    parts.push(`Receipts: ${run.receiptsCount}`);
  }
  if (badge.violationsCount > 0 && run !== null) {
    const firstViolation = run.violations[0];
    parts.push(
      firstViolation
        ? run.violations.length > 1
          ? `Blocking (${run.violations.length}): ${firstViolation}`
          : `Blocking: ${firstViolation}`
        : `Violations: ${badge.violationsCount}`,
    );
  }
  if (badge.questionsCount > 0 && run !== null) {
    const firstQ = run.consensusQuestions[0]?.question;
    parts.push(
      firstQ
        ? run.consensusQuestions.length > 1
          ? `Open question (${run.consensusQuestions.length}): ${firstQ}`
          : `Open question: ${firstQ}`
        : `Questions: ${badge.questionsCount}`,
    );
  }
  return parts.join(" · ");
}

/**
 * Surfaces live Gold Standard phase, cells, ideas, consensus questions, and an
 * unmistakable warning whenever a Gold Standard turn ended without verification (A3).
 */
export function goldStandardBannerItem(
  input: {
    readonly interactionMode: ProviderInteractionMode;
    readonly isRunning: boolean;
    readonly hasAssistantReply: boolean;
    readonly run: GoldStandardRunSummary | null;
    readonly runStatus?: GoldStandardThreadRunStatus | undefined;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  const badge = buildGoldStandardStatusBadgeForRun(input);
  if (!badge.visible) return null;
  if (input.run === null && !badge.unproved) return null;

  if (badge.unproved) {
    return {
      id: "gold-standard-status",
      variant: "warning",
      icon: <AlertTriangleIcon />,
      title: resolve(msg("Gold Standard run not yet verified")),
      description:
        input.run === null
          ? resolve(
              msg(
                "This turn finished without a Gold Standard run. Continue or run t3_gold_standard to verify before trusting the result.",
              ),
            )
          : formatGoldDetails(badge, input.run),
    };
  }

  return {
    id: "gold-standard-status",
    variant: "info",
    icon: <BadgeCheckIcon />,
    title: badge.verified
      ? resolve(msg("Gold Standard verified"))
      : resolve(msg("Gold Standard verification active")),
    description: formatGoldDetails(badge, input.run),
  };
}
