import { useAtomValue } from "@effect/atom-react";
import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
} from "@t3tools/client-runtime/interaction-mode";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { serverEnvironment } from "../../state/server";
import { useComposerDraftSettings } from "../../state/use-composer-drafts";

interface GoldStandardStatusStripProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
  readonly threadInteractionMode: ProviderInteractionMode;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
}

/** Compact Gold Standard mode & live verification status strip above the Mobile composer (A3, B15). */
export function GoldStandardStatusStrip(props: GoldStandardStatusStripProps) {
  const goldStandardEnabled = useAtomValue(
    serverEnvironment.goldStandardEnabledAtom(props.environmentId),
  );
  if (!goldStandardEnabled) {
    const disabledNotice = goldStandardDisabledFallbackNotice({
      storedInteractionMode: props.threadInteractionMode,
      goldStandardEnabled,
    });
    if (disabledNotice === null) return null;
    return (
      <View className="mx-4 mb-2 px-1">
        <AppText textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
          {disabledNotice}
        </AppText>
      </View>
    );
  }
  return <GoldStandardStatusStripActive {...props} goldStandardEnabled={goldStandardEnabled} />;
}

function GoldStandardStatusStripActive(
  props: GoldStandardStatusStripProps & { readonly goldStandardEnabled: boolean },
) {
  const m = useMessages();
  const draftSettings = useComposerDraftSettings(props.threadKey);
  const interactionMode = draftSettings.interactionMode ?? props.threadInteractionMode;
  const result = useAtomValue(
    serverEnvironment.goldStandardThreadRun({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const runResult = AsyncResult.getOrElse(result, () => null);
  const run = runResult?.summary ?? null;
  const badge = buildGoldStandardStatusBadge({
    interactionMode,
    isRunning: props.isRunning,
    hasAssistantReply: props.hasAssistantReply,
    run,
    runStatus: runResult?.status,
    goldStandardEnabled: props.goldStandardEnabled,
  });
  if (!badge.visible) return null;

  const title = badge.unproved
    ? m(msg("Gold Standard · Unproved"))
    : badge.verified
      ? m(msg("Gold Standard · Verified"))
      : m(msg("Gold Standard · Active"));

  const detailParts: Array<string> = [];
  if (badge.phase !== null) detailParts.push(badge.phase.replaceAll("_", " "));
  if (badge.cellsLabel !== null) detailParts.push(`${badge.cellsLabel} cells`);
  if (badge.ideasLabel !== null) detailParts.push(`${badge.ideasLabel} ideas`);
  if (run?.violations[0]) {
    detailParts.push(
      run.violations.length > 1
        ? `${run.violations[0]} (+${run.violations.length - 1})`
        : run.violations[0],
    );
  } else if (badge.unproved && run === null) {
    detailParts.push(m(msg("Turn ended without a verified Gold Standard run")));
  } else if (run?.consensusQuestions[0]?.question) {
    detailParts.push(`Q: ${run.consensusQuestions[0].question}`);
  }

  return (
    <View
      className={
        badge.unproved
          ? "mx-4 mb-2 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3 py-2"
          : "mx-4 mb-2 rounded-xl border border-border bg-surface-elevated px-3 py-2"
      }
    >
      <AppText
        textRole="caption"
        className={
          badge.unproved ? "font-semibold text-amber-600" : "font-semibold text-foreground"
        }
        numberOfLines={1}
      >
        {title}
      </AppText>
      {detailParts.length > 0 ? (
        <AppText textRole="footnote" className="mt-0.5 text-foreground-muted" numberOfLines={2}>
          {detailParts.join(" · ")}
        </AppText>
      ) : null}
    </View>
  );
}
