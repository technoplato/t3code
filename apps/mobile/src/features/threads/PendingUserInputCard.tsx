import { deriveMobileFocusedFieldScrollOffset } from "@t3tools/client-runtime/mobile-request-dock-layout";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { Button } from "../../components/ui/Button";
import { QuestionAttachments } from "./QuestionAttachments";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  markdownFieldsDirection,
  markdownProseDirection,
  textDirection,
  type TextDirection,
} from "@t3tools/shared/textDirection";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, plural, part } from "gt-react-native";
import { useRef, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListSection } from "../../components/ui/ListSection";
import { cn } from "../../lib/cn";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { appAtomRegistry } from "../../state/atom-registry";
import { useLiveThreadLinkLabels } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import {
  isPendingUserInputOptionSelected,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PendingUserInput } from "@t3tools/client-runtime/work-log/thread-feed";
import { deriveQuestionTextMaxHeight } from "./pendingUserInputLayout";

interface PendingUserInputBodyProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  /** The most room the card around the questions may take. */
  readonly maxHeight: DerivedValue<number>;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly answers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  /** What to do about a question nobody can answer any more. */
  readonly staleNote?: string;
  /** False where a header above the questions already says whose they are. */
  readonly showHeaders?: boolean;
  /** Absent where a header above the questions already offers it. */
  readonly onDismiss?: () => Promise<unknown>;
}

export interface PendingUserInputCardProps extends PendingUserInputBodyProps {
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: () => void;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  /** False when an opaque floating control shelf already draws the top hairline directly above. */
  readonly showTopBorder?: boolean;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
}

function proseDirectionStyle(text: string, setDirection: TextDirection | undefined) {
  const direction = textDirection(text);
  return {
    ...(direction ? { direction, writingDirection: direction } : null),
    textAlign: (direction === "rtl") === (setDirection === "rtl") ? "left" : "right",
  } as const;
}

function QuestionText(props: {
  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly setDirection: TextDirection | undefined;
  readonly preserveSoftBreaks?: boolean;
}) {
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.markdown, props.environmentId);
  const navigation = useNavigation();
  const openPullRequest = useOpenPullRequest();
  const openLink = (href: string) => {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") {
      void openPullRequest(href);
      return;
    }
    const path = resolveFileLinkPath(
      props.workspaceRoot,
      link.path,
      appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory,
    );
    if (path === null) return;
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(
        projectPanelPath(resolveWorkspaceRelativeFilePath(props.workspaceRoot, path) ?? path),
      ),
      ...(link.line ? { line: String(link.line) } : {}),
    });
  };
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={styles.nativeTextStyle}
      writingDirection={markdownProseDirection(markdown)}
      // Android's renderer aligns relative to each paragraph's direction.
      textAlign={
        Platform.OS === "android" ? undefined : props.setDirection === "rtl" ? "right" : "left"
      }
      onLinkPress={openLink}
      preserveSoftBreaks={props.preserveSoftBreaks}
    />
  );
}

function QuestionLayout(props: {
  readonly text: ReactNode;
  readonly cardMaxHeight: DerivedValue<number>;
  readonly footerHeight: SharedValue<number>;
  readonly hasNext: boolean;
  readonly onAnswersLayoutY?: (y: number) => void;
  readonly children: ReactNode;
}) {
  const { cardMaxHeight, footerHeight, hasNext } = props;
  const answersHeight = useSharedValue(0);
  const textStyle = useAnimatedStyle(() => ({
    maxHeight: deriveQuestionTextMaxHeight({
      cardMaxHeight: cardMaxHeight.value,
      footerHeight: footerHeight.value,
      answersHeight: answersHeight.value,
      hasNext,
    }),
  }));
  return (
    <View className="gap-2 pt-1">
      <Animated.ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        style={[{ flexGrow: 0 }, textStyle]}
      >
        {props.text}
      </Animated.ScrollView>
      <View
        className="gap-2"
        onLayout={(event) => {
          const { y, height } = event.nativeEvent.layout;
          answersHeight.set(height);
          props.onAnswersLayoutY?.(y);
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

/** The questions with their options and answer boxes, and the buttons that send or dismiss them. */
export function PendingUserInputBody(
  props: PendingUserInputBodyProps & {
    readonly leading?: ReactNode;
    readonly trailing?: ReactNode;
  },
) {
  const gt = useGT();
  const footerHeight = useSharedValue(0);
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const viewportHeightRef = useRef(0);
  const questionYRef = useRef<Record<string, number>>({});
  const answersYRef = useRef<Record<string, number>>({});
  const inputLayoutRef = useRef<Record<string, { readonly y: number; readonly height: number }>>(
    {},
  );
  const focusedQuestionIdRef = useRef<string | null>(null);
  const scrollFocusedQuestionIntoView = (questionId: string, viewportHeight: number) => {
    const inputLayout = inputLayoutRef.current[questionId];
    if (inputLayout === undefined || viewportHeight <= 0) return;
    const fieldTop =
      (questionYRef.current[questionId] ?? 0) +
      (answersYRef.current[questionId] ?? 0) +
      inputLayout.y;
    const targetY = deriveMobileFocusedFieldScrollOffset({
      fieldTop,
      fieldHeight: inputLayout.height,
      viewportHeight,
      // Submit stays pinned below the ScrollView, so only light bottom breathing room is needed.
      trailingActionHeight: 12,
    });
    if (targetY > 0) {
      scrollViewRef.current?.scrollTo({ y: targetY, animated: true });
    }
  };
  const handleScrollViewLayout = (event: LayoutChangeEvent) => {
    const nextHeight = event.nativeEvent.layout.height;
    viewportHeightRef.current = nextHeight;
    const focusedId = focusedQuestionIdRef.current;
    if (focusedId !== null && nextHeight > 0) {
      scrollFocusedQuestionIntoView(focusedId, nextHeight);
    }
  };
  const canRespond = props.pendingUserInput.responseCapability !== "not_resumable";
  const isResponding = props.respondingUserInputId === props.pendingUserInput.requestId;
  const responseDisabled = !canRespond || isResponding;
  const setDirection = markdownFieldsDirection(
    props.pendingUserInput.questions.flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
    ]),
  );
  return (
    <>
      <ScrollView
        ref={scrollViewRef}
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5 pb-1"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        onLayout={handleScrollViewLayout}
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
      >
        {!canRespond ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {props.staleNote ??
              gt`The provider process for this request is no longer available. Interrupt or restart the run to continue.`}
          </Text>
        ) : null}
        {props.pendingUserInput.questions.map((question, index) => {
          const draft = props.drafts[question.id];
          return (
            <View
              key={question.id}
              onLayout={(event) => {
                questionYRef.current[question.id] = event.nativeEvent.layout.y;
                if (focusedQuestionIdRef.current === question.id && viewportHeightRef.current > 0) {
                  scrollFocusedQuestionIntoView(question.id, viewportHeightRef.current);
                }
              }}
            >
              <QuestionLayout
                cardMaxHeight={props.maxHeight}
                footerHeight={footerHeight}
                hasNext={index < props.pendingUserInput.questions.length - 1}
                onAnswersLayoutY={(y) => {
                  answersYRef.current[question.id] = y;
                  if (
                    focusedQuestionIdRef.current === question.id &&
                    viewportHeightRef.current > 0
                  ) {
                    scrollFocusedQuestionIntoView(question.id, viewportHeightRef.current);
                  }
                }}
                text={
                  <QuestionText
                    markdown={question.question}
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                    workspaceRoot={props.workspaceRoot}
                    setDirection={setDirection}
                    preserveSoftBreaks
                  />
                }
              >
                {props.showHeaders !== false &&
                question.header.trim() &&
                question.header.trim() !== question.question.trim() ? (
                  <Text
                    textRole="footnote"
                    className="font-t3-medium text-foreground-secondary"
                    style={proseDirectionStyle(question.header, setDirection)}
                  >
                    {question.header}
                  </Text>
                ) : null}
                {question.multiSelect ? (
                  <Text textRole="footnote" className="text-foreground-secondary">
                    <T>Select all that apply</T>
                  </Text>
                ) : null}
                <ListSection>
                  {question.options.map((option, index) => {
                    const optionValue = option.value ?? option.label.trim();
                    const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                    const description =
                      option.description !== option.label ? option.description : undefined;
                    return (
                      <View
                        key={optionValue}
                        className={index > 0 ? "border-t border-border-subtle" : undefined}
                      >
                        <Pressable
                          accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                          accessibilityState={{ checked: selected, disabled: responseDisabled }}
                          disabled={responseDisabled}
                          className={cn(
                            "min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-subtle",
                            responseDisabled && "opacity-45",
                          )}
                          onPress={() =>
                            props.onSelectOption(
                              props.pendingUserInput.requestId,
                              question,
                              optionValue,
                            )
                          }
                        >
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text
                              textRole="body"
                              style={proseDirectionStyle(option.label, setDirection)}
                            >
                              {option.label}
                            </Text>
                            {description ? (
                              <Text
                                textRole="footnote"
                                className="text-foreground-secondary"
                                style={proseDirectionStyle(description, setDirection)}
                              >
                                {description}
                              </Text>
                            ) : null}
                          </View>
                          <View
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            className="size-6 items-center justify-center"
                          >
                            {selected ? (
                              <SymbolView
                                name="checkmark"
                                size={18}
                                tintColorClassName="accent-primary-text"
                                type="monochrome"
                                weight="semibold"
                              />
                            ) : null}
                          </View>
                        </Pressable>
                        {option.preview ? (
                          <View className="px-4 pb-3">
                            <QuestionText
                              markdown={option.preview}
                              environmentId={props.environmentId}
                              threadId={props.threadId}
                              workspaceRoot={props.workspaceRoot}
                              setDirection={setDirection}
                              preserveSoftBreaks
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </ListSection>
                {question.allowCustomAnswer !== false ? (
                  <View
                    onLayout={(event) => {
                      const { y, height } = event.nativeEvent.layout;
                      inputLayoutRef.current[question.id] = { y, height };
                      if (
                        focusedQuestionIdRef.current === question.id &&
                        viewportHeightRef.current > 0
                      ) {
                        scrollFocusedQuestionIntoView(question.id, viewportHeightRef.current);
                      }
                    }}
                  >
                    <QuestionAttachments
                      key={`${props.pendingUserInput.requestId}:${question.id}`}
                      environmentId={props.environmentId}
                      threadId={props.threadId}
                      requestId={props.pendingUserInput.requestId}
                      question={question}
                      questions={props.pendingUserInput.questions}
                      disabled={responseDisabled}
                      value={draft?.customAnswer ?? ""}
                      onChangeText={(value) =>
                        props.onChangeCustomAnswer(
                          props.pendingUserInput.requestId,
                          question.id,
                          value,
                        )
                      }
                      onInputFocusChange={(focused) => {
                        focusedQuestionIdRef.current = focused
                          ? question.id
                          : focusedQuestionIdRef.current === question.id
                            ? null
                            : focusedQuestionIdRef.current;
                        if (focused && viewportHeightRef.current > 0) {
                          scrollFocusedQuestionIntoView(question.id, viewportHeightRef.current);
                        }
                        props.onInputFocusChange?.(focused);
                      }}
                    />
                  </View>
                ) : null}
              </QuestionLayout>
            </View>
          );
        })}
      </ScrollView>
      <View
        className="gap-2.5"
        onLayout={(event) => footerHeight.set(event.nativeEvent.layout.height)}
      >
        <View className="flex-row items-center gap-3">
          {props.leading}
          <View className="min-w-0 flex-1">
            <Button
              label={
                props.pendingUserInput.questions.length === 1
                  ? gt`Submit answer`
                  : gt`Submit answers`
              }
              fullWidth
              tone={props.answers ? "primary" : "secondary"}
              disabled={!props.canOperateThread || responseDisabled || props.answers === null}
              onPress={() => void props.onSubmit()}
            />
          </View>
          {props.trailing}
        </View>
        {props.pendingUserInput.dismissible && props.onDismiss ? (
          <Button
            label={gt`Dismiss without answering`}
            tone="text"
            disabled={isResponding}
            onPress={() => void props.onDismiss?.()}
          />
        ) : null}
        {!props.canOperateThread ? (
          <Text className="font-sans text-xs text-foreground-tertiary">
            <T>This connection cannot submit answers.</T>
          </Text>
        ) : null}
      </View>
    </>
  );
}

const TRAY_VERTICAL_PADDING = 12;

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const count = props.pendingUserInput.questions.length;

  const { cardCoverage, cardProgress, maxHeight } = props;
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = Platform.OS === "android" ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value + TRAY_VERTICAL_PADDING,
      opacity:
        Platform.OS === "android"
          ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
          : 1,
      transform: [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({
    height: maxHeight.value + TRAY_VERTICAL_PADDING,
  }));

  const stopButton = (compact: boolean) =>
    props.onStopThread ? (
      <ControlPill
        accessibilityLabel={gt({ context: "verb, stops the thread" })`Stop`}
        icon="stop.fill"
        iconNode={
          compact ? (
            <SymbolView name="stop.fill" size={13} tintColorClassName="accent-danger-foreground" />
          ) : undefined
        }
        variant="danger"
        className={compact ? "bg-transparent" : undefined}
        disabled={!props.canOperateThread}
        onPress={props.onStopThread}
      />
    ) : null;
  const bar = (
    <View
      onLayout={handleBarLayout}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center justify-center gap-2"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${plural(
          { count },
          {
            one: part`Expand user input, ${{ count }} question`,
            other: part`Expand user input, ${{ count }} questions`,
          },
        )}`}
        onPress={props.onToggleCollapsed}
        className="min-h-[44px] shrink justify-center active:opacity-70"
      >
        <Chip
          glass
          colorScheme={colorScheme}
          label={gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`}
          trailingIcon="chevron.up"
        />
      </Pressable>
      {stopButton(true)}
    </View>
  );
  const card = (
    <Animated.View
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className={cn(
        "px-3.5 pt-2 pb-1",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
        props.showTopBorder !== false && "border-t border-border-subtle",
      )}
      style={cardAnimatedStyle}
    >
      <View className="shrink overflow-hidden gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
        <PendingUserInputBody
          {...props}
          leading={
            <ControlPill
              accessibilityLabel={gt`Collapse user input`}
              icon="chevron.down"
              onPress={props.onToggleCollapsed}
            />
          }
          trailing={stopButton(false)}
        />
      </View>
    </Animated.View>
  );
  return (
    <Animated.View
      className="relative"
      style={Platform.OS === "android" ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        className="absolute inset-x-0 bottom-0 justify-end overflow-hidden"
        style={overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}
