import { useAtomValue } from "@effect/atom-react";
import {
  buildGoldStandardStatusBadge,
  goldStandardDisabledFallbackNotice,
} from "@t3tools/client-runtime/interaction-mode";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { composerSettingsAtom } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

interface GoldStandardStatusCardProps {
  readonly threadRef: ScopedThreadRef;
  readonly shellInteractionMode: ProviderInteractionMode;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
}

/** Compact Gold Standard mode & live verification status strip above the Nitro composer (A3, B15). */
export function GoldStandardStatusCard(props: GoldStandardStatusCardProps) {
  const theme = useTheme();
  const goldStandardEnabled = useAtomValue(
    serverEnvironment.goldStandardEnabledAtom(props.threadRef.environmentId),
  );
  if (!goldStandardEnabled) {
    const disabledNotice = goldStandardDisabledFallbackNotice({
      storedInteractionMode: props.shellInteractionMode,
      goldStandardEnabled,
    });
    if (disabledNotice === null) return null;
    return (
      <View layout={{ paddingHorizontal: 4, paddingVertical: 2 }}>
        <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
          {disabledNotice}
        </Text>
      </View>
    );
  }
  return <GoldStandardStatusCardActive {...props} goldStandardEnabled={goldStandardEnabled} />;
}

function GoldStandardStatusCardActive(
  props: GoldStandardStatusCardProps & { readonly goldStandardEnabled: boolean },
) {
  const m = useMessages();
  const theme = useTheme();
  const draftMode = useAtomValue(composerSettingsAtom(props.threadRef)).interactionMode;
  const interactionMode = draftMode ?? props.shellInteractionMode;
  const result = useAtomValue(
    serverEnvironment.goldStandardThreadRun({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId },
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
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderWidth: 1,
      }}
      style={{
        background: theme.cardAlt,
        borderColor: badge.unproved ? theme.warning : theme.border,
        cornerRadius: 12,
      }}
    >
      <Icon
        name={
          badge.unproved ? "exclamationmark.triangle" : badge.verified ? "checkmark.seal" : "clock"
        }
        size={14}
        color={badge.unproved ? theme.warning : theme.foreground}
      />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text
          fontSize={12}
          color={badge.unproved ? theme.warning : theme.foreground}
          numberOfLines={1}
        >
          {title}
        </Text>
        {detailParts.length > 0 ? (
          <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
            {detailParts.join(" · ")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
