import { useAtomValue } from "@effect/atom-react";
import {
  buildGoldStandardStatusBadge,
  type GoldStandardStatusBadgeModel,
} from "@t3tools/client-runtime/interaction-mode";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  GoldStandardRunSummary,
  GoldStandardThreadRunResult,
  GoldStandardThreadRunStatus,
} from "@t3tools/contracts/goldStandard";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-react";
import { AlertTriangleIcon, BadgeCheckIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const NO_GOLD_RUN_ATOM = Atom.make<AsyncResult.AsyncResult<GoldStandardThreadRunResult, unknown>>(
  AsyncResult.initial(),
).pipe(Atom.withLabel("web-gold-standard-run:empty"));

export function useGoldStandardThreadRun(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): {
  readonly status: GoldStandardThreadRunStatus;
  readonly summary: GoldStandardRunSummary | null;
} {
  const result = useAtomValue(
    threadId === null
      ? NO_GOLD_RUN_ATOM
      : (serverEnvironment.goldStandardThreadRun({
          environmentId,
          input: { threadId },
        }) as Atom.Atom<AsyncResult.AsyncResult<GoldStandardThreadRunResult, unknown>>),
  );
  const value = AsyncResult.getOrElse(result, () => null);
  return {
    status: value?.status ?? "off",
    summary: value?.summary ?? null,
  };
}

export function useGoldStandardThreadRunSummary(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): GoldStandardRunSummary | null {
  return useGoldStandardThreadRun(environmentId, threadId).summary;
}

function formatGoldDetails(
  badge: GoldStandardStatusBadgeModel,
  run: GoldStandardRunSummary | null,
): string {
  const parts: Array<string> = [];
  if (badge.blockingNodeReason !== null) {
    parts.push(badge.blockingNodeReason);
  }
  if (badge.verified && badge.verifiedSummary !== null) {
    parts.push(`Verified: ${badge.verifiedSummary}`);
  }
  if (!badge.invisible && badge.phase !== null) {
    parts.push(`Phase: ${badge.phase.replaceAll("_", " ")}`);
  }
  if (!badge.invisible && badge.cellsLabel !== null) {
    parts.push(`Cells: ${badge.cellsLabel}`);
  }
  if (!badge.invisible && badge.ideasLabel !== null) {
    parts.push(`Ideas: ${badge.ideasLabel}`);
  }
  if (!badge.invisible && run !== null && run.receiptsCount > 0) {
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
    readonly goldStandardEnabled?: boolean | undefined;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  const badge = buildGoldStandardStatusBadge(input);
  if (!badge.visible) return null;
  // Don't clutter an untouched draft before the first Gold run starts unless a run exists or turn ended unproved.
  if (input.run === null && !badge.unproved) return null;

  if (badge.unproved) {
    const details = input.run === null ? "" : formatGoldDetails(badge, input.run);
    return {
      id: "gold-standard-status",
      variant: "warning",
      icon: <AlertTriangleIcon />,
      title: resolve(msg("Gold Standard run not yet verified")),
      description:
        details.length > 0
          ? details
          : input.run === null
            ? resolve(
                msg(
                  "This turn finished without a Gold Standard run. Continue or run t3_gold_standard to verify before trusting the result.",
                ),
              )
            : resolve(
                msg(
                  "Verification did not finish for this turn. Continue or re-verify before relying on the result.",
                ),
              ),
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
