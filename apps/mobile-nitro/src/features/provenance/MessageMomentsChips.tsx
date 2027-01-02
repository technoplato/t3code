import {
  EMPTY_MESSAGE_MOMENTS_MAP,
  groupMessageMomentsByMessageId,
  type SafeMessageMoment,
} from "@t3tools/client-runtime/provenance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { createContext, useContext, type ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import { provenanceEnvironment } from "../../state/provenance.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export const MessageMomentsContext =
  createContext<ReadonlyMap<string, ReadonlyArray<SafeMessageMoment>>>(EMPTY_MESSAGE_MOMENTS_MAP);

const CHIPS_ROW_START = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "flex-start",
  gap: 6,
  marginTop: 4,
} as const;

const CHIPS_ROW_END = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 6,
  marginTop: 4,
} as const;

const CHIP_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 4,
  paddingLeft: 8,
  paddingRight: 8,
  paddingTop: 3,
  paddingBottom: 3,
} as const;

export function MessageMomentsProvider(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageIds: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  const result = useOptionalAtomValue(
    props.threadRef !== null && props.messageIds.length > 0
      ? provenanceEnvironment.messageMoments({
          environmentId: props.threadRef.environmentId,
          input: {
            threadId: props.threadRef.threadId,
            messageIds: props.messageIds,
          },
        })
      : null,
  );
  const data = result === null ? null : AsyncResult.getOrElse(result, () => null);
  const momentsByMessageId = groupMessageMomentsByMessageId(data?.moments);

  return (
    <MessageMomentsContext.Provider value={momentsByMessageId}>
      {props.children}
    </MessageMomentsContext.Provider>
  );
}

/**
 * Compact tappable chips listing every ongoing Tandem recording captured when a message
 * was sent or received (`#5205`). Hidden when a message has zero captured moments.
 */
export function MessageMomentsChips(props: {
  readonly messageId: string;
  readonly align?: "start" | "end";
}) {
  const momentsByMessageId = useContext(MessageMomentsContext);
  const m = useMessages();
  const theme = useTheme();
  const moments = momentsByMessageId.get(props.messageId);
  if (!moments || moments.length === 0) return null;

  const recordingLabel = m(msg("Tandem recording"));

  return (
    <View layout={props.align === "end" ? CHIPS_ROW_END : CHIPS_ROW_START}>
      {moments.map((item) => (
        <Pressable
          key={item.key}
          onPress={() => openUrl(item.safeUrl)}
          accessibilityTitle={`${recordingLabel}: ${item.label}`}
          layout={CHIP_LAYOUT}
          style={{
            background: theme.subtle,
            cornerRadius: 10,
          }}
        >
          <Icon name="waveform" size={11} color={theme.secondary} />
          <Text
            fontSize={11}
            fontWeight="medium"
            color={theme.secondary}
            numberOfLines={1}
            iosRenderer="label"
          >
            {item.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
