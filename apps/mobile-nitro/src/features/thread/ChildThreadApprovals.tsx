import { useAtomValue } from "@effect/atom-react";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { childThreadApprovalsAtom } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";
import { PendingApprovalCard, useDockedRequestMaxHeight } from "./RequestCards.tsx";
import {
  APPROVAL_LIST_CONTENT_LAYOUT,
  CARD_DIVIDER_LAYOUT,
  CHILD_APPROVAL_HEADER_LAYOUT,
  getRequestDockStyles,
  UNIFIED_CARD_LAYOUT,
} from "./requestDockStyles.ts";

const CHILD_APPROVAL_COMPOSER_BELOW_CHROME = 96;

function ChildApproval(props: { readonly entry: ChildThreadApproval }) {
  const theme = useTheme();
  const dockStyles = getRequestDockStyles(theme);
  const m = useMessages();
  const { entry } = props;
  const canOperate = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  return (
    <View layout={UNIFIED_CARD_LAYOUT} style={dockStyles.unifiedCard}>
      <View layout={CHILD_APPROVAL_HEADER_LAYOUT}>
        <Text fontSize={14} fontWeight="bold" color={theme.foreground} numberOfLines={2}>
          {m(msg`Approval from ${{ title: entry.title }}`)}
        </Text>
      </View>
      <View layout={CARD_DIVIDER_LAYOUT} style={dockStyles.cardDivider} />
      <PendingApprovalCard
        threadRef={entry.thread}
        approval={entry.approval}
        canOperate={canOperate}
        embedded
      />
    </View>
  );
}

function BoundedChildApprovalsList(props: {
  readonly approvals: ReadonlyArray<ChildThreadApproval>;
  readonly hasTraversalAbove: boolean;
}) {
  const maxHeight = useDockedRequestMaxHeight({
    belowCardChrome: CHILD_APPROVAL_COMPOSER_BELOW_CHROME,
    aboveCardChrome: props.hasTraversalAbove ? 52 : 0,
    absoluteMaxHeight: 460,
  });
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="never"
      isNestedScrollingEnabled
      layout={{ flex: undefined, maxHeight }}
    >
      <ScrollViewContent layout={APPROVAL_LIST_CONTENT_LAYOUT}>
        {props.approvals.map((entry) => (
          <ChildApproval
            key={`${entry.thread.environmentId}:${entry.thread.threadId}:${entry.approval.requestId}`}
            entry={entry}
          />
        ))}
      </ScrollViewContent>
    </ScrollView>
  );
}

/**
 * apps/mobile's ChildThreadApprovals: bubbles pending approval requests from child/subagent
 * threads into the parent thread above its composer inside unified opaque cards.
 */
export function ChildThreadApprovals(props: {
  readonly threadRef: ScopedThreadRef;
  readonly hasTraversalAbove?: boolean;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(props.threadRef));
  if (approvals.length === 0) return null;
  return (
    <BoundedChildApprovalsList
      approvals={approvals}
      hasTraversalAbove={props.hasTraversalAbove === true}
    />
  );
}
