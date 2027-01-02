import { useAtomValue } from "@effect/atom-react";
import { MOBILE_REQUEST_DOCK_HEADER_HEIGHT } from "@t3tools/client-runtime/mobile-request-dock-layout";
import {
  captainRequestRow,
  captainRequestText,
  isCaptainsOwn,
  pickCaptainRequest,
  type CaptainRequest,
} from "@t3tools/client-runtime/state/captain";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { dismissUserInput, respondingRequestsAtom } from "../../state/threadRequests.ts";
import { captainRequestsAtom, shownCaptainRequestAtom } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SecretRequestCard } from "./AgentRequestCards.tsx";
import { LinkRequestCard } from "./LinkRequestCard.tsx";
import {
  CardMaxHeightContext,
  PendingApprovalCard,
  PendingUserInputCard,
  useDockedRequestMaxHeight,
} from "./RequestCards.tsx";
import {
  ACTION_BODY_LAYOUT,
  CAPTAIN_HEADER_ROW_LAYOUT,
  CAPTAIN_TITLE_PRESSABLE_LAYOUT,
  CAPTAIN_TITLE_TEXT_LAYOUT,
  CARD_DIVIDER_LAYOUT,
  getRequestDockStyles,
  HEADER_BUTTON_LAYOUT,
  UNIFIED_CARD_LAYOUT,
} from "./requestDockStyles.ts";

const NOOP_SELECT = () => {};
// Composer height below the card plus optional traversal controls above it.
const CAPTAIN_COMPOSER_BELOW_CHROME = 96;
const CAPTAIN_ABOVE_BODY_CHROME = MOBILE_REQUEST_DOCK_HEADER_HEIGHT + 52;

function RequestBody({
  request,
  maxHeight,
}: {
  readonly request: CaptainRequest;
  readonly maxHeight: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, id: threadId } = request.thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threadRef = { environmentId, threadId };
  const staleNote = m(
    msg("Its session ended before you answered. Ask the captain to pick it up again."),
  );
  if (request.kind === "question") {
    return (
      <View layout={{ maxHeight, overflow: "hidden" }}>
        <CardMaxHeightContext value={maxHeight}>
          <PendingUserInputCard
            threadRef={threadRef}
            request={request.question}
            canOperate={canOperate}
            onStop={null}
            composerShowsStop
            embedded
            staleNote={staleNote}
          />
        </CardMaxHeightContext>
      </View>
    );
  }
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="never"
      isNestedScrollingEnabled
      layout={{ flex: undefined, maxHeight }}
    >
      <ScrollViewContent>
        {request.kind === "approval" ? (
          <PendingApprovalCard
            threadRef={threadRef}
            approval={request.approval}
            canOperate={canOperate}
            staleNote={staleNote}
            embedded
          />
        ) : request.kind === "secret" ? (
          <SecretRequestCard
            environmentId={environmentId}
            projectedItem={captainRequestRow(request)}
            embedded
          />
        ) : request.kind === "link" ? (
          <LinkRequestCard
            environmentId={environmentId}
            projectedItem={captainRequestRow(request)}
            embedded
          />
        ) : (
          <View layout={ACTION_BODY_LAYOUT}>
            <Text fontSize={14} lineHeight={20} color={theme.foreground} numberOfLines={0}>
              {captainRequestText(request, m)}
            </Text>
          </View>
        )}
      </ScrollViewContent>
    </ScrollView>
  );
}

function HeaderButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const dockStyles = getRequestDockStyles(useTheme());
  return (
    <View layout={HEADER_BUTTON_LAYOUT}>
      <Icon
        name={props.icon}
        size={14}
        color={props.disabled ? dockStyles.iconSubtle : dockStyles.iconActive}
      />
      {props.disabled ? null : (
        <MenuOverlay
          items={[]}
          onSelect={NOOP_SELECT}
          accessibilityTitle={props.label}
          onPress={props.onPress}
        />
      )}
    </View>
  );
}

function CaptainRequestBodyShell(props: {
  readonly request: CaptainRequest;
  readonly hasTraversalAbove: boolean;
}) {
  const maxHeight = useDockedRequestMaxHeight({
    belowCardChrome: CAPTAIN_COMPOSER_BELOW_CHROME,
    aboveCardChrome: props.hasTraversalAbove
      ? CAPTAIN_ABOVE_BODY_CHROME
      : MOBILE_REQUEST_DOCK_HEADER_HEIGHT,
    absoluteMaxHeight: 520,
  });
  return <RequestBody request={props.request} maxHeight={maxHeight} />;
}

/**
 * apps/mobile's CaptainRequests: what a captain's threads need from the user, one at a time,
 * unified with its header inside one opaque card so scrolled chat text never bleeds behind it.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  readonly hasTraversalAbove?: boolean;
  readonly onOpenThread: (threadRef: ScopedThreadRef, title: string) => void;
}) {
  const theme = useTheme();
  const dockStyles = getRequestDockStyles(theme);
  const m = useMessages();
  const requests = useAtomValue(captainRequestsAtom(props.threadRef));
  const inFlight = useAtomValue(respondingRequestsAtom);
  const { index, request, folded } = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  if (request === undefined) return null;
  const { environmentId, id: threadId } = request.thread;
  const own = isCaptainsOwn(request, props.threadRef);
  const title = own ? m(msg("Captain")) : request.thread.title;
  const responding = request.kind === "question" && inFlight[request.question.requestId] === true;
  const pick = (next: number, fold = false) =>
    pickCaptainRequest(appAtomRegistry, props.threadRef, requests[next]!.key, fold);
  return (
    <View layout={UNIFIED_CARD_LAYOUT} style={dockStyles.unifiedCard}>
      <View layout={CAPTAIN_HEADER_ROW_LAYOUT}>
        <Pressable
          disabled={own}
          onPress={() => props.onOpenThread({ environmentId, threadId }, title)}
          layout={CAPTAIN_TITLE_PRESSABLE_LAYOUT}
        >
          <Icon name="questionmark.circle.fill" size={15} color={theme.warningForeground} />
          <Text
            fontSize={14}
            fontWeight="bold"
            color={theme.foreground}
            numberOfLines={2}
            layout={CAPTAIN_TITLE_TEXT_LAYOUT}
          >
            {title}
          </Text>
        </Pressable>
        {requests.length > 1 ? (
          <>
            <HeaderButton
              icon="chevron.left"
              label={m(msg("Previous request"))}
              disabled={index === 0}
              onPress={() => pick(index - 1)}
            />
            <Text fontSize={13} color={theme.muted}>
              {m(
                msg({
                  context: "position in a list, such as 1 of 3",
                })`${{ position: String(index + 1) }} of ${{ count: String(requests.length) }}`,
              )}
            </Text>
            <HeaderButton
              icon="chevron.right"
              label={m(msg("Next request"))}
              disabled={index === requests.length - 1}
              onPress={() => pick(index + 1)}
            />
          </>
        ) : null}
        <HeaderButton
          icon={folded ? "chevron.up" : "chevron.down"}
          label={folded ? m(msg("Show the request")) : m(msg("Hide the request"))}
          onPress={() => pick(index, !folded)}
        />
        {request.kind === "question" && request.question.dismissible ? (
          <HeaderButton
            icon="xmark"
            label={m(msg("Dismiss without answering"))}
            disabled={responding}
            onPress={() => void dismissUserInput({ environmentId, threadId }, request.question)}
          />
        ) : null}
      </View>
      {folded ? null : (
        <>
          <View layout={CARD_DIVIDER_LAYOUT} style={dockStyles.cardDivider} />
          <CaptainRequestBodyShell
            key={request.key}
            request={request}
            hasTraversalAbove={props.hasTraversalAbove === true}
          />
        </>
      )}
    </View>
  );
}
