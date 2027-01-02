import { useAtomValue } from "@effect/atom-react";
import { deriveMobileFocusedFieldScrollOffset } from "@t3tools/client-runtime/mobile-request-dock-layout";
import {
  captainRequestRow,
  captainRequestText,
  isCaptainsOwn,
  pickCaptainRequest,
  type CaptainRequest,
} from "@t3tools/client-runtime/state/captain";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  View,
  type ColorValue,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentScope } from "../../state/session";
import {
  captainRequestsAtom,
  shownCaptainRequestAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { ChildApproval } from "./ChildThreadApprovals";
import { LinkRequestCard } from "./LinkRequestCard";
import { PendingUserInputBody } from "./PendingUserInputCard";
import { type SecretFieldFocusLayout, SecretRequestCard } from "./SecretRequestCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

type InputFocusChange = (focused: boolean) => void;

function QuestionBody(props: {
  readonly request: Extract<CaptainRequest, { readonly kind: "question" }>;
  readonly maxHeight: DerivedValue<number>;
  readonly staleNote: string;
  readonly onInputFocusChange: InputFocusChange;
}) {
  const { thread, question } = props.request;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const requests = useThreadRequests(thread, { approvals: [], userInputs: [question] });
  return (
    <View className="min-h-0 shrink gap-2.5 p-4">
      <PendingUserInputBody
        environmentId={thread.environmentId}
        threadId={thread.id}
        workspaceRoot={thread.worktreePath}
        canOperateThread={canOperate}
        pendingUserInput={question}
        maxHeight={props.maxHeight}
        showHeaders={false}
        staleNote={props.staleNote}
        onInputFocusChange={props.onInputFocusChange}
        drafts={requests.activePendingUserInputDrafts}
        answers={requests.activePendingUserInputAnswers}
        respondingUserInputId={requests.respondingUserInputId}
        onSelectOption={requests.onSelectUserInputOption}
        onChangeCustomAnswer={requests.onChangeUserInputCustomAnswer}
        onSubmit={requests.onSubmitUserInput}
      />
    </View>
  );
}

function RequestBody(props: {
  readonly request: CaptainRequest;
  readonly maxHeight: DerivedValue<number>;
  readonly iconColor: ColorValue;
  readonly onInputFocusChange: InputFocusChange;
}) {
  const gt = useGT();
  const m = useMessages();
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const viewportHeightRef = useRef(0);
  const focusedFieldRef = useRef<SecretFieldFocusLayout | null>(null);
  const { iconColor } = props;
  const staleNote = gt`Its session ended before you answered. Ask the captain to pick it up again.`;
  const { request } = props;
  const { environmentId, id: threadId } = request.thread;
  const scrollFieldIntoView = (field: SecretFieldFocusLayout, viewportHeight: number) => {
    const targetY = deriveMobileFocusedFieldScrollOffset({
      fieldTop: field.y,
      fieldHeight: field.height,
      viewportHeight,
      trailingActionHeight: 60,
    });
    if (targetY > 0) {
      scrollViewRef.current?.scrollTo({ y: targetY, animated: true });
    }
  };
  const handleScrollViewLayout = (event: LayoutChangeEvent) => {
    const nextHeight = event.nativeEvent.layout.height;
    viewportHeightRef.current = nextHeight;
    if (focusedFieldRef.current !== null && nextHeight > 0) {
      scrollFieldIntoView(focusedFieldRef.current, nextHeight);
    }
  };
  if (request.kind === "question") {
    return (
      <QuestionBody
        request={request}
        maxHeight={props.maxHeight}
        staleNote={staleNote}
        onInputFocusChange={props.onInputFocusChange}
      />
    );
  }
  return (
    <ScrollView
      ref={scrollViewRef}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      onLayout={handleScrollViewLayout}
      showsVerticalScrollIndicator
      style={{ flexShrink: 1 }}
    >
      {request.kind === "approval" ? (
        <ChildApproval
          entry={{ thread: { environmentId, threadId }, approval: request.approval }}
          staleNote={staleNote}
          embedded
        />
      ) : request.kind === "secret" ? (
        <SecretRequestCard
          environmentId={environmentId}
          projectedItem={captainRequestRow(request)}
          iconColor={iconColor}
          embedded
          onInputFocusChange={(focused) => {
            if (!focused) focusedFieldRef.current = null;
            props.onInputFocusChange(focused);
          }}
          onFieldFocus={(layout) => {
            focusedFieldRef.current = layout;
            if (viewportHeightRef.current > 0) {
              scrollFieldIntoView(layout, viewportHeightRef.current);
            }
          }}
        />
      ) : request.kind === "link" ? (
        <LinkRequestCard
          environmentId={environmentId}
          projectedItem={captainRequestRow(request)}
          iconColor={iconColor}
          embedded
        />
      ) : (
        <View className="p-4">
          <Text className="font-sans text-sm leading-5 text-foreground">
            {captainRequestText(request, m)}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

function HeaderButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled === true, expanded: props.expanded }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="size-11 items-center justify-center active:opacity-60"
    >
      <SymbolView
        name={props.icon}
        size={14}
        tintColorClassName={props.disabled ? "accent-icon-subtle" : "accent-icon"}
        type="monochrome"
      />
    </Pressable>
  );
}

function DismissQuestion({
  request,
}: {
  readonly request: Extract<CaptainRequest, { readonly kind: "question" }>;
}) {
  const gt = useGT();
  const { environmentId, id: threadId } = request.thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, "thread user input dismissal");
  const [dismissing, setDismissing] = useState(false);
  return (
    <HeaderButton
      icon="xmark"
      label={gt`Dismiss without answering`}
      disabled={dismissing || !canOperate}
      onPress={() => {
        setDismissing(true);
        void dismiss({
          environmentId,
          input: { threadId, requestId: request.question.requestId },
        }).then(() => setDismissing(false));
      }}
    />
  );
}

/**
 * Everything a captain's threads need from the user, one at a time above its composer, unified
 * with its header inside one opaque card so scrolled chat text never bleeds behind it.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  /** Maximum scrollable height of the expanded request body below the pinned header bar. */
  readonly maxHeight: DerivedValue<number>;
  readonly iconColor: ColorValue;
  readonly onInputFocusChange: InputFocusChange;
}) {
  const gt = useGT();
  const openThread = useOpenLinkedThread();
  const { maxHeight } = props;
  const requests = useAtomValue(captainRequestsAtom(props.threadRef));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: maxHeight.value }));
  const { index, request, folded } = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  if (request === undefined) return null;
  const { environmentId, id } = request.thread;
  const own = isCaptainsOwn(request, props.threadRef);
  const title = own ? gt`Captain` : request.thread.title;
  const pick = (next: number, fold = false) =>
    pickCaptainRequest(appAtomRegistry, props.threadRef, requests[next]!.key, fold);
  return (
    <View className="px-3.5 pt-2 pb-1">
      <View className="overflow-hidden rounded-[20px] border border-border bg-card-alt">
        <View
          className={cn(
            "min-h-11 flex-row items-center pl-3.5 pr-1",
            !folded && "border-b border-border-subtle",
          )}
        >
          <Pressable
            accessibilityRole={own ? "header" : "button"}
            accessibilityLabel={gt`${{ title }} needs you`}
            accessibilityHint={own ? undefined : gt`Opens this agent's thread`}
            disabled={own}
            className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2 py-2 active:opacity-60"
            onPress={() =>
              openThread({ environmentId: String(environmentId), threadId: String(id) })
            }
          >
            <SymbolView
              name="questionmark.circle.fill"
              size={15}
              tintColorClassName="accent-warning-foreground"
              type="monochrome"
            />
            <Text
              numberOfLines={2}
              className="min-w-0 shrink font-t3-bold text-sm leading-tight text-foreground"
            >
              {title}
            </Text>
          </Pressable>
          {requests.length > 1 ? (
            <>
              <HeaderButton
                icon="chevron.left"
                label={gt`Previous request`}
                disabled={index === 0}
                onPress={() => pick(index - 1)}
              />
              <Text className="font-sans text-sm tabular-nums text-foreground-muted">
                {gt({
                  context: "position in a list, such as 1 of 3",
                })`${{ position: String(index + 1) }} of ${{ count: String(requests.length) }}`}
              </Text>
              <HeaderButton
                icon="chevron.right"
                label={gt`Next request`}
                disabled={index === requests.length - 1}
                onPress={() => pick(index + 1)}
              />
            </>
          ) : null}
          <HeaderButton
            icon={folded ? "chevron.up" : "chevron.down"}
            label={folded ? gt`Show the request` : gt`Hide the request`}
            expanded={!folded}
            onPress={() => pick(index, !folded)}
          />
          {request.kind === "question" && request.question.dismissible ? (
            <DismissQuestion key={request.key} request={request} />
          ) : null}
        </View>
        {folded ? null : (
          <Animated.View style={heightStyle} className="overflow-hidden">
            <RequestBody
              key={request.key}
              request={request}
              maxHeight={maxHeight}
              iconColor={props.iconColor}
              onInputFocusChange={props.onInputFocusChange}
            />
          </Animated.View>
        )}
      </View>
    </View>
  );
}
