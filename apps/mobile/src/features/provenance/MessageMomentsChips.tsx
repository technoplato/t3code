import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_MESSAGE_MOMENTS_MAP,
  type SafeMessageMoment,
} from "@t3tools/client-runtime/provenance";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { createContext, useContext, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { provenanceEnvironment } from "../../state/provenance";

export const MessageMomentsContext =
  createContext<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>>(EMPTY_MESSAGE_MOMENTS_MAP);

export function useThreadMessageMoments(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>> {
  const result = useAtomValue(
    provenanceEnvironment.messageMomentsLive({
      environmentId,
      input: { threadId },
    }),
  );
  return AsyncResult.getOrElse(result, () => EMPTY_MESSAGE_MOMENTS_MAP);
}

export function MessageMomentsProvider(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children: ReactNode;
}) {
  const momentsByMessageId = useThreadMessageMoments(props.environmentId, props.threadId);

  return (
    <MessageMomentsContext.Provider value={momentsByMessageId}>
      {props.children}
    </MessageMomentsContext.Provider>
  );
}

/**
 * Compact tappable chips listing every ongoing Tandem recording captured when a message
 * was sent or received. Hidden when a message has zero captured moments.
 */
export function MessageMomentsChips(props: {
  readonly messageId: string;
  readonly align?: "start" | "end";
}) {
  const momentsByMessageId = useContext(MessageMomentsContext);
  const gt = useGT();
  const moments = momentsByMessageId.get(props.messageId);
  if (!moments || moments.length === 0) return null;

  const recordingLabel = gt`Tandem recording`;

  return (
    <View
      className={
        props.align === "end"
          ? "mt-1 flex-row flex-wrap items-center justify-end gap-1.5 pr-0.5"
          : "mt-1.5 flex-row flex-wrap items-center justify-start gap-1.5"
      }
    >
      {moments.map((item) => (
        <Pressable
          key={item.key}
          accessibilityRole="link"
          accessibilityLabel={`${recordingLabel}: ${item.label}`}
          hitSlop={6}
          onPress={() => {
            void tryOpenExternalUrl(item.safeUrl, "external-link");
          }}
          className="flex-row items-center gap-1 rounded-full border border-border bg-grouped-card px-2 py-0.5 active:opacity-70"
        >
          <SymbolView name="waveform" size={11} tintColorClassName="accent-icon-subtle" />
          <AppText className="font-t3-mono text-2xs text-foreground-secondary">
            {item.label}
          </AppText>
        </Pressable>
      ))}
    </View>
  );
}
