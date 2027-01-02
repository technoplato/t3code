import { updateNewChat } from "../../state/newChat.ts";
import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { useAtomValue } from "@effect/atom-react";
import {
  formatComposerModelMention,
  type ComposerModelMentionOccurrence,
} from "@t3tools/client-runtime/composer-model-mentions";
import {
  type ComposerTriggerSnapshot,
  continueComposerTrigger,
  sameComposerTrigger,
} from "@t3tools/client-runtime/composer-editor/trigger-continuation";
import {
  isProviderSkillUserInvocable,
  providerSkillInstructions,
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import {
  atomCommandFailureMessage,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  extractStoppedTandemDraftForThread,
  markTandemStopDraftConsumed,
  mergeTandemTranscriptIntoDraft,
} from "@t3tools/client-runtime/tandem-listen";
import {
  type ActiveTurnComposerAction,
  composerRunsDraftLocally,
  FORK_UNAVAILABLE,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { isBackgroundWorkRefusal } from "@t3tools/client-runtime/state/thread-execution";
import { parseCodexFeedbackCommand } from "@t3tools/client-runtime/state/threads";
import {
  pastedTextDisposition,
  replaceTextSelection,
  wouldTextPasteExceedLimit,
  PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES,
} from "@t3tools/client-runtime/text-paste";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type {
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PromptSuggestion } from "@t3tools/contracts/orchestrationV2";
import {
  collectAssistantCitations,
  hasAssistantCitation,
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import {
  collectComposerContextReferences,
  isInsideMarkdownCode,
  restoreAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import {
  collectComposerInlineTokens,
  resolveComposerChipRange,
  type ComposerInlineToken,
} from "@t3tools/shared/composerInlineTokens";
import {
  type ComposerTrigger,
  isClearComposerCommand,
  isForkComposerCommand,
  isTriggerAtPromptStart,
  parseCaptainCommand,
  parseSideChatCommand,
  replaceTextRange,
} from "@t3tools/shared/composerTrigger";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";
import { trimMessageText } from "@t3tools/shared/model";
import { msg } from "gt-i18n";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import {
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform } from "nitro-ui-core";
import { LiquidGlassView } from "nitro-ui-glass";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View, type ViewRef } from "nitro-ui-renderer";

import { useIsSplitExpanded } from "../../navigation/splitView.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { useIOSChromePosture, usesLargeIOSComposerControls } from "../../ui/chromePosture.ts";

import { openModelPicker, useModelSummary, useThreadPicks } from "../modelPicker/ModelPicker.tsx";
import { isModelSelectionUnavailable } from "../modelPicker/modelOptions.ts";
import { ProviderInstanceIcon } from "../modelPicker/ProviderIcon.tsx";
import type { DetailRoutes } from "../../routes.ts";
import {
  addPastedImages,
  addPastedTextAttachment,
  addVoiceRecording,
  attachmentSendBlockReason,
  type DraftAttachment,
  draftImportsPending,
  previewDraftAttachments,
  readDraftAttachments,
  removeDraftAttachment,
  restoreDraftAttachments,
  takeDraftAttachments,
  trackDraftImport,
  uploadAttachmentsForSend,
  useAttachmentUploadStatuses,
  useDraftAttachments,
  useDraftImportsPending,
} from "../../state/composerAttachments.ts";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import {
  currentNitroClientId,
  recordNitroClientViewGesture,
} from "../../connection/backgroundActivity.ts";
import { tandemListenEnvironment, useTandemListenState } from "../../state/tandemListen.ts";
import {
  clearComposerDraft,
  composerDraftContext,
  flushComposerDrafts,
  freshSessionAtom,
  keepUnsentMessage,
  queuedEditDraftKey,
  readComposerDraft,
  restoreComposerDraft,
  sentOverSuggestionAtom,
  setComposerDraftText,
  setFreshSessionPending,
  setKeepFullHistory,
  setSentOverSuggestion,
  useComposerDraftsReady,
} from "../../state/composerDrafts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { getNativeVoice } from "../../state/voice.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { declineForSend } from "../../state/threadRequests.ts";
import {
  armLiveActivityForThread,
  composerDraftKey,
  endQueuedRunEdit,
  isCurrentQueuedRunEdit,
  keptQueuedEditAttachments,
  readQueuedEditAttachmentCount,
  removeQueuedRunEditAttachment,
  saveQueuedRunEdit,
  type ThreadRunControls,
  useQueuedRunEdit,
  useQueuedRunEditSaving,
} from "../../state/threadRun.ts";
import { pendingReviewCommentsAtom, takeReviewComments } from "../../state/reviewComments.ts";
import { environmentThreadDetails, sendMessage } from "../../state/threads.ts";
import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorState,
} from "../../ui/ComposerEditor.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { isRunningOnVision, showAlert } from "../../ui/uikit.ts";
import { t3Platform } from "../../platform/native.ts";
import { openAttachment } from "../files/openAttachment.ts";
import { AttachButton, AttachmentStrip, CompactAttachments } from "./AttachmentStrip.tsx";
import { openAttachmentSheet } from "./AttachmentSheet.tsx";
import { confirmSecurePaste, storePastedKeys } from "./composerSecret.ts";
import { openComposerSecretSheet } from "./ComposerSecretSheet.tsx";
import { fillPendingSecretRequest } from "./AgentRequestCards.tsx";
import {
  pastedSecretReferenceFiles,
  pastedSecretsInEdit,
  secretRequestPrivacyNote,
} from "@t3tools/client-runtime/secret-request";
import {
  assistantCitationDraftWithinLimit,
  goToCitedMessage,
  openAssistantCitationSheet,
} from "./AssistantCitationSheet.tsx";
import { CompactBeforeSendControl, useCompactBeforeSend } from "./CompactBeforeSend.tsx";
import { composerChips } from "./composerChips.ts";
import { nextComposerTextSize } from "./composerTextSize.logic.ts";
import {
  ComposerCommandMenu,
  type ComposerMenuEdit,
  type ComposerMenuSettle,
  type ComposerSkillExpand,
  useComposerWorkspace,
} from "./ComposerCommandMenu.tsx";
import {
  sendCodexFeedback,
  startSideChat,
  useComposerLocalCommands,
} from "./composerLocalCommands.ts";
import { ComposerFeedback } from "./ComposerFeedback.tsx";
import { ComposerUsageLimits } from "./ComposerUsageLimits.tsx";
import { useDictation } from "./dictation.ts";
import { SpringMorphView } from "../../ui/SpringMorphView.tsx";
import { DictationMorphDock, DictationOrbTrigger } from "./DictationMorphDock.tsx";
import { TandemListenButton, TandemListenPreviewBar } from "./TandemListenControls.tsx";
import { resolveVoiceComposerPresentation } from "../voice/voiceInputPresentation.ts";
import { globalVoiceSession } from "../voice/voiceSession.ts";
import { draftLoaders, type DraftSelection as Selection } from "./draftLoaders.ts";
import {
  resolveDictationDockMode,
  resolveMobileDictationDockMetrics,
} from "@t3tools/client-runtime/voice-input";
import {
  type ComposerSendPresentation,
  FOLLOW_UP_ACTION_LABEL,
  FOLLOW_UP_ACTION_SUBTITLE,
} from "./sendPresentation.ts";
import { resolveComposerSendPresentation } from "./sendPresentation.ts";
import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import {
  resolveMobileCollapsedComposerInlineLayout,
  resolveMobileComposerTypography,
  resolveMobileFullscreenComposerHeight,
  shouldHideMobileComposerUntilNeeded,
} from "@t3tools/client-runtime/composer-scaling";
import { useScreenSize, useThreadContentInsets } from "./embedWidth.ts";
import { PendingUserInputCard, StopOverlay } from "./RequestCards.tsx";
import { DockedComposerBelowChromeContext, RequestDockTray } from "./RequestDockTray.tsx";
import {
  COMPOSER_CHROME_FULLSCREEN_LAYOUT,
  COMPOSER_CHROME_WRAPPER_LAYOUT,
  DOCK_FLOATING_INNER_LAYOUT,
  DOCK_FULLSCREEN_INNER_LAYOUT,
} from "./requestDockStyles.ts";
import { useBarLineBeside } from "../../ui/bottomInsets.ts";
import { useKeyboardInsetHeight } from "../../ui/KeyboardInset.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import type { HardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands.logic.ts";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands.ts";

// apps/mobile's composer: a 44 pt row in a pill (48 pt on phone, 62 pt / r31 on iPad split).
const BUTTON = 44;
// About six lines before the draft scrolls inside the composer.
const MAX_INPUT_HEIGHT = 140;
// apps/mobile's body role; dampened at large text scales so the composer never crowds the screen.
const FONT_SIZE = 16;
const LINE_HEIGHT = 23;
// An expanded draft's text clears the pill's rounded edge.
const EXPANDED_TEXT_INSET = 14;
const EDITOR_FILL_LAYOUT = { flex: 1 } as const;
const TOP_SAFE_EDGE = ["top"] as const;
const NO_SAFE_EDGES = [] as const;
const FULLSCREEN_TOGGLE_GUTTER = 44;

function triggerAt(
  text: string,
  selection: Selection | null,
  previous: ComposerTriggerSnapshot | null,
): ComposerTrigger | null {
  if (selection === null || selection.start !== selection.end) return null;
  const trigger = continueComposerTrigger({ previous, text, cursor: selection.end });
  return trigger !== null && !isInsideMarkdownCode(text, selection.end) ? trigger : null;
}

function RoundButton(props: {
  readonly icon: string;
  readonly title: string;
  readonly onPress: () => void;
  readonly filled: boolean;
  readonly large?: boolean;
  readonly enabled?: boolean;
  /** A spinner in place of the icon; presses do nothing. */
  readonly busy?: boolean;
  readonly tone?: "danger" | "secondary";
  /** A native menu over the button, opened by a long press. It takes the taps: give it `onPress`. */
  readonly menu?: React.ReactNode;
}) {
  const theme = useTheme();
  const busy = props.busy === true;
  const enabled = (props.enabled ?? true) && !busy;
  const danger = props.tone === "danger";
  const secondary = props.tone === "secondary";
  const sendSize = props.large ? 42 : 30;
  const sendIconSize = props.large ? 19 : 15;
  const iconSize = props.large ? 20 : 18;
  const layout = {
    width: props.filled && props.large ? 52 : BUTTON,
    height: BUTTON,
    justifyContent: "center",
    alignItems: "center",
  } as const;
  const content = (
    <>
      {props.filled || (secondary && !busy) ? (
        <View
          layout={{
            width: sendSize,
            height: sendSize,
            justifyContent: "center",
            alignItems: "center",
            ...(secondary ? { borderWidth: 1 } : {}),
          }}
          style={{
            ...(secondary ? { borderColor: theme.secondaryFillBorder } : {}),
            background:
              !enabled && !busy
                ? theme.composerSendDisabled
                : danger
                  ? theme.dangerBackground
                  : secondary
                    ? theme.secondaryFill
                    : theme.primary,
            cornerRadius: sendSize / 2,
          }}
        >
          {busy ? (
            <ActivityIndicator layout={{ width: sendIconSize, height: sendIconSize }} />
          ) : (
            <Icon
              name={props.icon}
              size={sendIconSize}
              color={
                !enabled
                  ? theme.tertiary
                  : danger
                    ? theme.danger
                    : secondary
                      ? theme.secondaryFillForeground
                      : theme.primaryForeground
              }
            />
          )}
        </View>
      ) : busy ? (
        <ActivityIndicator layout={{ width: iconSize, height: iconSize }} />
      ) : (
        <Icon
          name={props.icon}
          size={iconSize}
          color={enabled ? theme.foreground : theme.tertiary}
        />
      )}
    </>
  );
  // The menu's native button covers this one and takes its taps. Android shows a parent's
  // recognizer every touch its children take, so a Pressable here would press a second time.
  if (props.menu) {
    return (
      <View layout={layout}>
        {content}
        {props.menu}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => {
        if (enabled) props.onPress();
      }}
      accessibilityTitle={props.title}
      layout={layout}
    >
      {content}
    </Pressable>
  );
}

/** Send, with apps/mobile's long-press menu of follow-up modes while a turn runs. */
function SendButton(props: {
  readonly presentation: ComposerSendPresentation;
  readonly large?: boolean;
  readonly enabled: boolean;
  readonly busy?: boolean;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
}) {
  const m = useMessages();
  const { presentation } = props;
  const actions = [presentation.action, presentation.alternate].filter(
    (action): action is ActiveTurnComposerAction => action !== null,
  );
  return (
    <RoundButton
      icon={presentation.icon}
      title={presentation.label}
      onPress={() => props.onSend()}
      filled
      large={props.large}
      enabled={props.enabled}
      busy={props.busy}
      menu={
        props.enabled && props.busy !== true && presentation.alternate !== null ? (
          <MenuOverlay
            accessibilityTitle={m(msg("Choose how to send this message"))}
            items={actions.map((action) => ({
              id: action,
              title: m(FOLLOW_UP_ACTION_LABEL[action]),
              subtitle: m(FOLLOW_UP_ACTION_SUBTITLE[action]),
              group: "",
              on: action === presentation.action,
            }))}
            onSelect={(id) => props.onSend(id as ActiveTurnComposerAction)}
            onPress={() => props.onSend()}
          />
        ) : null
      }
    />
  );
}

/** apps/mobile's surface: untinted glass on iOS; elevated card surface + border on Android. */
function ComposerSurface(props: {
  readonly radius: number;
  readonly fill?: boolean;
  readonly children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      layout={props.fill ? { flex: 1, minHeight: 0 } : undefined}
      style={{
        cornerRadius: props.radius,
        ...(Platform.OS === "android"
          ? {
              background: theme.composerSurface,
              borderWidth: 1,
              borderColor: theme.composerBorder,
            }
          : {
              boxShadow: [{ offsetX: 0, offsetY: 6, blurRadius: 28, color: theme.composerShadow }],
            }),
      }}
    >
      <View
        style={{ cornerRadius: props.radius }}
        layout={props.fill ? { overflow: "hidden", flex: 1 } : { overflow: "hidden" }}
      >
        {/* Rounded itself so UIKit draws the glass rim along the pill; a square glass
            clipped by its parent loses the rim and reads as a flat fill. */}
        {Platform.OS === "android" ? null : (
          <LiquidGlassView
            interactive={false}
            isUserInteractionEnabled={false}
            style={{ cornerRadius: props.radius }}
            layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          />
        )}
        {props.children}
      </View>
    </View>
  );
}

/** A line above the composer, as apps/mobile's floating notices; `onDismiss` adds its close button. */
function ComposerNotice(props: {
  readonly icon: string;
  readonly text: string;
  readonly detail?: string;
  readonly tone?: "danger";
  readonly onDismiss?: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const color = props.tone === "danger" ? theme.danger : theme.muted;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 16,
        paddingRight: props.onDismiss ? 4 : 16,
      }}
    >
      <Icon name={props.icon} size={12} color={color} />
      <View layout={{ flex: 1, gap: 2, paddingTop: 4, paddingBottom: 4 }}>
        <Text fontSize={12} color={color}>
          {props.text}
        </Text>
        {props.detail ? (
          <Text fontSize={11} color={theme.tertiary} numberOfLines={2}>
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.onDismiss ? (
        <Pressable
          onPress={props.onDismiss}
          accessibilityTitle={m(msg("Dismiss message"))}
          layout={{ width: 32, height: 32, justifyContent: "center", alignItems: "center" }}
        >
          <Icon name="xmark" size={11} color={theme.secondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

function ModelChip(props: {
  readonly threadRef: ScopedThreadRef;
  readonly compact: boolean;
  readonly summary: ReturnType<typeof useModelSummary>;
}) {
  const theme = useTheme();
  const { summary } = props;
  const title = summary.effortLabel ? `${summary.label} · ${summary.effortLabel}` : summary.label;
  return (
    <Pressable
      onPress={() => openModelPicker(props.threadRef)}
      accessibilityTitle={
        !props.compact
          ? undefined
          : summary.badge?.showBadge
            ? `${title}, ${summary.badge.displayName}`
            : title
      }
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: BUTTON,
        paddingLeft: 6,
        paddingRight: 6,
        // Only the spelled-out label truncates; shrinking the icon-only chip would clip it.
        flexShrink: props.compact ? 0 : 1,
        minWidth: 0,
      }}
    >
      {summary.driver === null ? null : (
        <ProviderInstanceIcon
          driver={summary.driver}
          iconUrl={summary.iconUrl}
          displayName={summary.badge?.displayName ?? ""}
          accentColor={summary.badge?.accentColor}
          badgeText={summary.badge?.initials}
          showBadge={summary.badge?.showBadge === true}
          surfaceColor={theme.composerSurface}
          size={16}
        />
      )}
      {props.compact ? null : (
        <Text
          fontSize={13}
          color={theme.foreground}
          numberOfLines={1}
          iosRenderer="core-text"
          ellipsizeMode="tail"
          layout={{ flexShrink: 1 }}
        >
          {title}
        </Text>
      )}
      <Icon name="chevron.down" size={10} color={theme.secondary} />
    </Pressable>
  );
}

const citationInserters = new Map<string, (citation: AssistantCitation) => boolean>();

const draftKeyOf = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;

/** Puts `text` in the thread's composer if that shows the draft now, else in the saved draft. */
function writeDraft(composerKey: string, draftKey: string, text: string) {
  const loader = draftLoaders.get(composerKey);
  if (loader?.draftKey === draftKey) loader.replace(text);
  else setComposerDraftText(draftKey, text);
}

function hasQueuedDictationSend(key: string) {
  return globalVoiceSession.getSnapshot().pendingSend?.ownerKey === key;
}

export function useComposerQuoteLocked(ref: ScopedThreadRef) {
  const key = draftKeyOf(ref);
  return useSyncExternalStore(globalVoiceSession.subscribe, () => hasQueuedDictationSend(key));
}

/** Puts `text` in the thread's composer now if it is on screen, else its saved draft. */
export function queueComposerDraft(
  ref: ScopedThreadRef,
  text: string,
  mode: "replace" | "append" = "replace",
): void {
  const key = draftKeyOf(ref);
  // Callers build `text` from the thread's draft, which a composer editing a queued message is not showing.
  if (composerDraftKey(ref) !== key) {
    setComposerDraftText(key, text);
    return;
  }
  if (mode === "replace") globalVoiceSession.cancel(key);
  writeDraft(key, key, text);
}

/** Inserts an assistant citation chip into the thread's composer and focuses it. */
export function insertComposerCitation(ref: ScopedThreadRef, citation: AssistantCitation): boolean {
  const key = draftKeyOf(ref);
  if (hasQueuedDictationSend(key)) return false;
  const inserter = citationInserters.get(key);
  if (inserter) return inserter(citation);
  const current = readComposerDraft(key).text;
  const prefix = leadingBoundary(current, current.length);
  const next = `${current}${prefix}${serializeAssistantCitation(citation)} `;
  if (!assistantCitationDraftWithinLimit(next)) return false;
  setComposerDraftText(key, next);
  return true;
}

/** The thread's glass composer: a growing multi-line draft, dictation and send. */
export const Composer = memo(function Composer(props: {
  readonly threadRef: ScopedThreadRef;
  readonly bottomInset: number;
  /**
   * Sends somewhere other than the thread (a new-thread draft); resolves an error or null. The
   * attachments are not uploaded yet, and on null their files belong to the receiver.
   */
  readonly onSend?: (
    text: string,
    attachments: ReadonlyArray<DraftAttachment>,
    /** The records the text's mention chips name. */
    context: OrchestrationMessageContext | undefined,
  ) => Promise<string | null>;
  readonly placeholder?: string;
  /** True when the thread already has messages (new/empty threads keep the composer open). */
  readonly hasMessages?: boolean;
  /** True when the thread's workspace folder is missing; blocks sending new messages. */
  readonly workspaceMissing?: boolean;
  /** Shown above the draft, like apps/mobile's new-task context controls. */
  readonly accessory?: React.ReactNode;
  /** Whether `accessory` currently holds a blocking prompt or error that should keep the composer open instead of tucking into an orb. */
  readonly hasBlockingAccessory?: boolean;
  /** True when pending requests are docked above the composer and need an opaque screen-surface tray down to the bottom edge. */
  readonly showOpaqueTrayBackdrop?: boolean;
  /** True when any pending request card is mounted in or above the composer and needs live below-card chrome measurement. */
  readonly hasDockedRequest?: boolean;
  /** Controlled collapsed state for standalone PendingUserInputCard (owned by the parent dock). */
  readonly userInputCollapsed?: boolean;
  /** Reports collapse/expand transitions of standalone PendingUserInputCard so the dock can toggle its opaque tray backdrop. */
  readonly onUserInputCollapsedChange?: (collapsed: boolean) => void;
  readonly onFocusChange?: (focused: boolean) => void;
  /** Runs on each edit of the message. */
  readonly onEdit?: () => void;
  /** An existing thread's run: Stop, Resume, the send-mode menu and approvals a send declines. */
  readonly run?: {
    readonly controls: ThreadRunControls;
    readonly userInput: ThreadPendingUserInput | null;
    /** Approvals a send declines first (none while a question is open). */
    readonly approvals: ReadonlyArray<ThreadPendingApproval>;
    readonly onStop: () => void;
    readonly onResume: () => Promise<void>;
    /** Background work refused a send, whose error says to press Stop. */
    readonly onBackgroundWorkRefusal: () => void;
    /** The provider's predicted next prompt; a space typed into the empty composer inserts it. */
    readonly promptSuggestion: OrchestrationV2PromptSuggestion | null;
  };
}) {
  const theme = useTheme();
  const { appearance, uiFonts } = useAppearanceTypography();
  const { height: screenHeight } = useScreenSize();
  const composerTypography = resolveMobileComposerTypography({
    baseFontSize: appearance.baseFontSize,
    fontScale: 1,
    os: Platform.OS,
    defaultFontSize: FONT_SIZE,
    defaultLineHeight: LINE_HEIGHT,
  });
  const fontSize = composerTypography.fontSize;
  const lineHeight = composerTypography.lineHeight;
  const textInset = Math.max(4, Math.floor((BUTTON - lineHeight) / 2));
  const maxInputHeight = Math.min(
    MAX_INPUT_HEIGHT,
    lineHeight * composerTypography.maxLines + 2 * textInset,
  );
  const minMeasurableWidth = 3 * fontSize;
  const m = useMessages();
  const sides = useThreadContentInsets();
  const splitExpanded = useIsSplitExpanded();
  const barLine = useBarLineBeside();
  const chromePosture = useIOSChromePosture();
  const usesLargeControls =
    Platform.OS === "ios" && usesLargeIOSComposerControls(chromePosture, splitExpanded);
  // apps/mobile's useComposerChrome: 9 pt around the large row, 2 pt above and below the regular one.
  const minHeight = usesLargeControls ? 62 : 48;
  const rowPadding = usesLargeControls ? 9 : 0;
  const rowPaddingVertical = usesLargeControls ? 9 : 2;
  const pillRadius = minHeight / 2;
  // Matches apps/mobile's ComposerSurface: align large controls with iPad/Duo portrait sidebar picker.
  const duoPortraitOffset = chromePosture === "duo-unfolded-portrait" ? -3 : 0;
  const composerBottom =
    Platform.OS === "ios"
      ? Math.max(
          0,
          (usesLargeControls
            ? Math.max(props.bottomInset, 12) + 2
            : // apps/mobile's COMPOSER_BOTTOM_GUTTER. The folded Duo's native inset still drops the resting
              // composer level with its rail, so there this only shows above the keyboard.
              Math.max(props.bottomInset, 12) +
              (chromePosture === "phone" || chromePosture === "duo-folded" ? 6 : 0)) +
            duoPortraitOffset,
        )
      : barLine !== undefined
        ? // Level with the tab bar at the bottom of the split's sidebar: both 48 dp tall around one center.
          barLine + 2
        : props.bottomInset + 8;
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const editor = useRef<ComposerEditorHandle | null>(null);
  const pillRow = useRef<ViewRef | null>(null);
  const composerChromeRef = useRef<ViewRef | null>(null);
  const [measuredComposerChromeHeight, setMeasuredComposerChromeHeight] = useState(0);
  const composerKey = draftKeyOf(props.threadRef);
  const queuedEdit = useQueuedRunEdit(props.run ? props.threadRef : null);
  // A queued message is edited in a draft of its own, so the thread's unsent one comes back after.
  const draftKey =
    queuedEdit === null ? composerKey : queuedEditDraftKey(composerKey, queuedEdit.runId);
  const [draft, setDraft] = useState(() => readComposerDraft(draftKey).text);
  const draftRef = useRef(draft);
  // Null once this composer unmounts, so a save that finishes later leaves the draft alone.
  const latestDraftKey = useRef<string | null>(draftKey);
  useLayoutEffect(() => {
    latestDraftKey.current = draftKey;
    return () => {
      latestDraftKey.current = null;
    };
  });
  const selection = useRef<Selection | null>(null);
  const trackedTrigger = useRef<{
    readonly draftKey: string;
    readonly snapshot: ComposerTriggerSnapshot;
  } | null>(null);
  // Changes only when the `/`, `$` or `@` word under the caret does, not on every keystroke.
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usageOpenedAt, setUsageOpenedAt] = useState<number | null>(null);
  const [resuming, setResuming] = useState(false);
  const [uploading, setUploading] = useState(false);
  // The handed-off text stays visible; this keeps it from being sent again or edited into the
  // stored draft, which the opened thread's composer reads.
  const [handingOff, setHandingOff] = useState(false);
  const [sendInFlight, setSendInFlight] = useState(false);
  const sendInFlightRef = useRef(false);
  const [summonedKey, setSummonedKey] = useState<string | null>(null);
  const [fullscreenKey, setFullscreenKey] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const pendingOrbActionRef = useRef<"focus" | "dictate" | null>(null);
  const summoned = summonedKey === composerKey;
  const { followUpBehavior, composerEnterBehavior, rawAudioEnabled, dictationEnabled } =
    useAtomValue(preferencesAtom);
  // The draft's fitted text height, whether it has its own row above the controls (apps/mobile's
  // expanded editor), and the width it had inline, so a draft that fits there collapses again.
  const [textSize, setTextSize] = useState({
    height: lineHeight,
    expanded: false,
    inlineWidth: 0,
  });
  const savingEdit = useQueuedRunEditSaving(props.threadRef);
  // Resolved once and shared, so the command menu and its hooks don't each subscribe again.
  const picks = useThreadPicks(props.threadRef);
  const local = useComposerLocalCommands(props.threadRef, props.run !== undefined, picks);
  const { project, cwd } = useComposerWorkspace(props.threadRef, props.run !== undefined, picks);
  // What the draft's `$skill` and `model:` mentions chip as.
  const skillLabels = useMemo(
    () =>
      new Map(
        (local.provider ? resolveProviderSkillsForCwd(local.provider, cwd) : [])
          .filter(isProviderSkillUserInvocable)
          .map((skill) => [skill.name, skill.displayName?.trim() || skill.name] as const),
      ),
    [local.provider, cwd],
  );
  const modelLabels = useMemo(
    () =>
      new Map(
        picks.options.map(
          (option) =>
            [
              formatComposerModelMention(option.selection.instanceId, option.selection.model),
              option.label,
            ] as const,
        ),
      ),
    [picks.options],
  );
  const locale = useFormattingLocale();
  const inlineTokens = useRef<ReadonlyArray<ComposerInlineToken>>([]);
  const modelTokens = useRef<ReadonlyArray<ComposerModelMentionOccurrence>>([]);
  const chipsFor = (text: string) => {
    const result = composerChips({
      text,
      records: readComposerDraft(draftKey).records,
      skillLabels,
      modelLabels,
      theme,
      previous: inlineTokens.current,
      previousModels: modelTokens.current,
      resolve: m,
      locale,
    });
    inlineTokens.current = result.inlineTokens;
    modelTokens.current = result.models;
    return result.chips;
  };
  const chipInputsKey = useMemo(
    () => `${[...skillLabels].join()}\u0000${[...modelLabels].join()}`,
    [skillLabels, modelLabels],
  );
  const latestChipsFor = useRef(chipsFor);
  useLayoutEffect(() => {
    latestChipsFor.current = chipsFor;
  });
  // The native editor holds chips drawn from labels and colors that can load after its text.
  useEffect(() => {
    const text = draftRef.current;
    if (text === "" && inlineTokens.current.length === 0 && modelTokens.current.length === 0) {
      return;
    }
    editor.current?.setChips(text, latestChipsFor.current(text));
  }, [chipInputsKey, theme, m, locale]);

  const track = (text: string, range: Selection | null) => {
    selection.current = range;
    const previous =
      trackedTrigger.current?.draftKey === draftKey ? trackedTrigger.current.snapshot : null;
    const next = triggerAt(text, range, previous);
    trackedTrigger.current = {
      draftKey,
      snapshot: { text, cursor: range?.end ?? 0, trigger: next },
    };
    setTrigger((current) => (sameComposerTrigger(current, next) ? current : next));
  };

  const showDraft = (text: string, selectionStart = text.length, selectionEnd = selectionStart) => {
    draftRef.current = text;
    track(text, { start: selectionStart, end: selectionEnd });
    setDraft(text);
    setComposerDraftText(draftKey, text);
    if (text === "") setTextSize((size) => ({ ...size, expanded: false }));
    editor.current?.setDocument({ text, selectionStart, selectionEnd }, chipsFor(text));
  };
  // A send can end after this composer closed, or while it shows another draft, such as a queued
  // message being edited. Then the text goes where the draft is now.
  const replaceDraft: typeof showDraft = (text, ...range) => {
    if (latestDraftKey.current === draftKey) showDraft(text, ...range);
    else writeDraft(composerKey, draftKey, text);
  };
  // The text and the mention records it named both leave with a send.
  const clearDraft = () => {
    replaceDraft("");
    clearComposerDraft(draftKey);
  };
  // Restore records before replacing the draft so chip sync resolves them instead of marking them unavailable.
  const restoreDraft = (
    text: string,
    records: ReadonlyArray<ComposerContextRecord>,
    attachmentsToRestore: ReadonlyArray<DraftAttachment> = [],
    restoreReviewComments?: () => void,
  ) => {
    Atom.batch(() => {
      restoreComposerDraft(draftKey, text, records);
      if (attachmentsToRestore.length > 0) {
        restoreDraftAttachments(draftKey, environmentId, attachmentsToRestore);
      }
      restoreReviewComments?.();
    });
    replaceDraft(readComposerDraft(draftKey).text);
  };

  const latestMenuEdit = useRef<ComposerMenuEdit>(() => false);
  useLayoutEffect(() => {
    latestMenuEdit.current = (menuTrigger, replacement, expectedDraftKey) => {
      if (
        expectedDraftKey !== undefined &&
        (draftKey !== expectedDraftKey ||
          !navigation.isFocused() ||
          menuTrigger !== trigger ||
          !sameComposerTrigger(
            triggerAt(
              draftRef.current,
              selection.current,
              trackedTrigger.current?.draftKey === draftKey
                ? trackedTrigger.current.snapshot
                : null,
            ),
            menuTrigger,
          ))
      )
        return false;
      const result = replaceTextRange(
        draftRef.current,
        menuTrigger.rangeStart,
        menuTrigger.rangeEnd,
        replacement,
      );
      replaceDraft(result.text, result.cursor);
      return true;
    };
  });
  const [menuEdit] = useState(() => {
    const edit: ComposerMenuEdit = (...args) => latestMenuEdit.current(...args);
    return edit;
  });

  const [menuSettle] = useState(() => {
    const settle: ComposerMenuSettle = (from, to) => {
      const tracked = trackedTrigger.current;
      if (tracked === null || !sameComposerTrigger(tracked.snapshot.trigger, from)) return;
      trackedTrigger.current = { ...tracked, snapshot: { ...tracked.snapshot, trigger: to } };
      setTrigger(to);
    };
    return settle;
  });

  const latestReplaceDraft = useRef(replaceDraft);
  useLayoutEffect(() => {
    latestReplaceDraft.current = replaceDraft;
  });

  // A composer that opened before the saved drafts were read takes its own once they are.
  const draftsReady = useComposerDraftsReady();
  useEffect(() => {
    if (!draftsReady || draftRef.current !== "") return;
    const saved = readComposerDraft(draftKey).text;
    if (saved !== "") latestReplaceDraft.current(saved);
  }, [draftsReady, draftKey]);
  // The native editor holds its own text, so it takes the other draft's when an edit opens or ends.
  const shownDraftKey = useRef(draftKey);
  useLayoutEffect(() => {
    if (shownDraftKey.current === draftKey) return;
    shownDraftKey.current = draftKey;
    latestReplaceDraft.current(readComposerDraft(draftKey).text);
  }, [draftKey]);
  const environmentId = props.threadRef.environmentId;
  const freshSession = useAtomValue(freshSessionAtom(composerKey));
  const sentOverSuggestionRunId = useAtomValue(sentOverSuggestionAtom(composerKey));
  const connected = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.connection.phase === "connected",
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const operateDenied = connected && !canOperate;
  const modelUnavailable =
    connected && isModelSelectionUnavailable(picks.config, picks.selection, picks.projectId);
  const attachments = useDraftAttachments(draftKey);
  const [loadingPaste, setLoadingPaste] = useState(false);
  const loadingPasteRef = useRef(false);
  const importsPending = useDraftImportsPending(draftKey) || loadingPaste;
  // A keyboard submit can arrive before React sees an import start or the new attachments.
  const attachmentsCurrent = () =>
    !loadingPasteRef.current &&
    !draftImportsPending(draftKey) &&
    readDraftAttachments(draftKey) === attachments;
  const uploadStatuses = useAttachmentUploadStatuses();
  const supportsFiles = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fileAttachments !== undefined,
  );
  const supportsPastedSecretFiles = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.pastedSecretFiles === true,
  );
  const mayStorePastedSecret = useAtomValue(
    serverEnvironment.storePastedSecret.permissionAtom(environmentId),
  );
  const canAddSecret = canOperate && mayStorePastedSecret && supportsPastedSecretFiles;
  const latestAddSecret = useRef(() => {});
  useLayoutEffect(() => {
    // The sheet is async; the reference goes where the caret was if the draft is unchanged.
    latestAddSecret.current = () => {
      const key = draftKey;
      const captured = draftRef.current;
      const at = Math.min(selection.current?.start ?? captured.length, captured.length);
      openComposerSecretSheet({
        environmentId,
        threadId: props.threadRef.threadId,
        takenNames: pastedSecretReferenceFiles(captured).map((ref) => ref.name),
        onAdded: (reference) => {
          if (latestDraftKey.current !== key) return;
          const current = draftRef.current;
          const position = current === captured ? at : current.length;
          const text = `${leadingBoundary(current, position)}${reference} `;
          latestReplaceDraft.current(
            current.slice(0, position) + text + current.slice(position),
            position + text.length,
          );
        },
      });
    };
  });
  const [addSecret] = useState(() => () => latestAddSecret.current());
  const securingPaste = useRef(false);
  // While pasted keys save, the draft holds neither the key nor its reference; sending waits.
  const [savingPaste, setSavingPaste] = useState(false);
  const offerToSecurePastedKeys = (previous: string, next: string) => {
    if ((!canAddSecret && !canOperate) || securingPaste.current) return;
    const paste = pastedSecretsInEdit(previous, next);
    if (paste === null) return;
    const key = draftKey;
    const [only] = paste.secrets;
    // A lone key answers the agent's pending request, as on web, and leaves the draft as it was.
    if (
      canOperate &&
      only !== undefined &&
      paste.secrets.length === 1 &&
      paste.text === "" &&
      fillPendingSecretRequest(environmentId, props.threadRef.threadId, only.value, () => {
        // Taken only once the request is confirmed; a cancelled one leaves the paste as typed.
        if (latestDraftKey.current !== key || draftRef.current !== next) return;
        latestReplaceDraft.current(next.slice(0, paste.start) + next.slice(paste.end), paste.start);
      })
    ) {
      return;
    }
    if (!canAddSecret) return;
    securingPaste.current = true;
    void confirmSecurePaste(paste)
      .then(async (confirmed) => {
        // An edit made while the alert was up leaves the paste as typed.
        if (!confirmed || latestDraftKey.current !== key || draftRef.current !== next) return;
        const removed = next.slice(0, paste.start) + paste.text + next.slice(paste.end);
        const caret = paste.start + paste.text.length;
        latestReplaceDraft.current(removed, caret);
        setSavingPaste(true);
        const references = await storePastedKeys({
          environmentId,
          threadId: props.threadRef.threadId,
          paste,
          draft: removed,
        }).finally(() => setSavingPaste(false));
        if (references.length === 0 || latestDraftKey.current !== key) return;
        const current = draftRef.current;
        const position = current === removed ? caret : current.length;
        const text = `${leadingBoundary(current, position)}${references.join(" ")} `;
        latestReplaceDraft.current(
          current.slice(0, position) + text + current.slice(position),
          position + text.length,
        );
      })
      .finally(() => {
        securingPaste.current = false;
      });
  };

  const keptAttachments = queuedEdit === null ? [] : keptQueuedEditAttachments(queuedEdit, draft);
  const maxAudioBytes = picks.config?.environment.capabilities.fileAttachments?.maxUploadBytes;
  const summary = useModelSummary(picks.current, picks.selection);
  const acceptsAudio =
    dictationEnabled && maxAudioBytes !== undefined && picks.current?.supportsAudioInput === true;
  const canEdit = !uploading && !savingEdit && !handingOff;
  const dictation = useDictation({
    disabled: !canEdit,
    ownerKey: composerKey,
    recordingHandler:
      acceptsAudio && rawAudioEnabled
        ? (path, { signal, durationMillis }) =>
            addVoiceRecording({
              key: composerDraftKey(props.threadRef),
              environmentId,
              path,
              driver: picks.current?.driver,
              durationMillis,
              capabilities: picks.config?.environment.capabilities,
              selectableModels: picks.options,
              decode: () => getNativeVoice().decodeRecording(path),
              signal,
              maxBytes: maxAudioBytes,
              existingCount: keptAttachments.length,
            })
        : null,
    label: props.run !== undefined ? m(msg("Thread")) : m(msg("New thread")),
    readDraft: () => {
      const loader = draftLoaders.get(composerKey);
      const live = loader?.editor.current?.readDocument();
      const text = live?.text ?? readComposerDraft(composerDraftKey(props.threadRef)).text;
      return {
        ownerKey: composerKey,
        text,
        selection: live
          ? { start: live.selectionStart, end: live.selectionEnd }
          : (loader?.selection.current ?? {
              start: text.length,
              end: text.length,
            }),
      };
    },
    commitDraft: (text, nextSelection) => {
      const loader = draftLoaders.get(composerKey);
      if (loader) {
        loader.replace(text, nextSelection.start, nextSelection.end);
      } else {
        setComposerDraftText(composerDraftKey(props.threadRef), text);
      }
    },
  });
  const editable = canEdit && !dictation.sendQueued && !savingPaste;

  const latestSkillExpand = useRef<ComposerSkillExpand>(() => {});
  const latestSkillInsert = useRef<
    (input: {
      readonly key: string;
      readonly cwd: string;
      readonly text: string;
      readonly trigger: ComposerTrigger;
      readonly instructions: string | null;
    }) => void
  >(() => {});
  useLayoutEffect(() => {
    latestSkillExpand.current = (menuTrigger, skillPath) => {
      if (cwd === null || draftImportsPending(draftKey)) return;
      const key = draftKey;
      const text = draftRef.current;
      void trackDraftImport(key, async () => {
        const result = await executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.readFile({
            environmentId,
            input: { cwd, relativePath: skillPath },
          }),
          { refresh: true, signal: AbortSignal.timeout(15_000) },
        );
        latestSkillInsert.current({
          key,
          cwd,
          text,
          trigger: menuTrigger,
          instructions: result._tag === "Success" ? providerSkillInstructions(result.value) : null,
        });
      });
    };
    // Only the draft, caret and checkout the read started from take its result.
    latestSkillInsert.current = (input) => {
      const range = selection.current;
      if (
        !editable ||
        draftLoaders.get(composerKey)?.selection !== selection ||
        input.key !== draftKey ||
        input.cwd !== cwd ||
        draftRef.current !== input.text ||
        range?.start !== input.trigger.rangeEnd ||
        range.end !== input.trigger.rangeEnd
      )
        return;
      if (input.instructions === null) {
        void showAlert(
          m(
            msg(
              "Couldn't insert skill instructions. Choose a complete, readable local skill file.",
            ),
          ),
          "",
        );
        return;
      }
      const result = replaceTextRange(
        input.text,
        input.trigger.rangeStart,
        input.trigger.rangeEnd,
        `${input.instructions}\n`,
      );
      if (!assistantCitationDraftWithinLimit(result.text)) {
        void showAlert(
          m(
            msg(
              "These skill instructions would make the message too long to send. Shorten the draft or choose a shorter skill.",
            ),
          ),
          "",
        );
        return;
      }
      replaceDraft(result.text, result.cursor);
    };
  });
  const [menuExpandSkill] = useState(() => {
    const expand: ComposerSkillExpand = (menuTrigger, skillPath) =>
      latestSkillExpand.current(menuTrigger, skillPath);
    return expand;
  });
  const showingAudioHint = useRef(false);
  const startVoiceInput = async () => {
    recordNitroClientViewGesture();
    if (showingAudioHint.current) return;
    if (!acceptsAudio || rawAudioEnabled !== null) return dictation.start();
    showingAudioHint.current = true;
    try {
      void savePreferences({ rawAudioEnabled: false }).catch(() => {});
      const choice = await showAlert(
        m(msg("Raw audio")),
        m(msg("This model accepts audio. You can turn on raw audio in Voice settings.")),
        [
          { title: m(msg("Cancel")), style: "cancel" },
          { title: m(msg("Voice settings")) },
          { title: m(msg("Start dictation")) },
        ],
      );
      if (choice === 1) openAppLink({ kind: "settings", screen: { name: "Voice" } });
      if (choice === 2) dictation.start();
    } finally {
      showingAudioHint.current = false;
    }
  };
  const phase = dictation.state.phase;
  const recording = phase === "recording";
  const transcribing = phase === "transcribing" || phase === "post-processing";
  const dictating = phase === "preparing" || phase === "recording" || transcribing;
  const voicePresentation = resolveVoiceComposerPresentation(dictation.state, m);
  const voiceStatusLabel =
    dictation.rawAudio && phase === "transcribing"
      ? m(msg("Saving…"))
      : voicePresentation.statusLabel;
  const attachmentBlock = attachmentSendBlockReason(
    environmentId,
    [...keptAttachments.map(({ id }) => ({ id })), ...attachments],
    uploadStatuses,
  );
  const reviewCommentCount = useAtomValue(pendingReviewCommentsAtom(props.threadRef), (comments) =>
    props.run === undefined ? 0 : comments.length,
  );
  const hasContent =
    draft.trim() !== "" ||
    attachments.length > 0 ||
    keptAttachments.length > 0 ||
    (queuedEdit === null && reviewCommentCount > 0);
  const workspaceBlocked = props.workspaceMissing === true && queuedEdit === null;
  const sendBlocked =
    workspaceBlocked || attachmentBlock !== null || operateDenied || modelUnavailable;
  const sendOpen = !sendBlocked && !importsPending && canEdit && !sendInFlight && !savingPaste;
  const canSend = hasContent && sendOpen && !dictating;
  // Send stops the microphone. Check the draft again once the recording or transcript lands.
  const canSendDictation =
    sendOpen && (recording || (transcribing && !dictation.rawAudio)) && !dictation.sendQueued;
  const controls = props.run?.controls;
  const redirectsApproval = (props.run?.approvals.length ?? 0) > 0;
  // Local commands never queue or steer.
  const draftRunsLocally = composerRunsDraftLocally({
    text: draft,
    holdsOnlyText: attachments.length === 0,
    sideChat: props.run !== undefined && props.onSend === undefined && !redirectsApproval,
    usageLimits: local.offersUsageLimits,
    codexFeedback: local.codexFeedback && !redirectsApproval,
    fork: local.handlesFork,
    freshSession: local.offersFreshSession && !redirectsApproval,
    captain: local.becomeCaptain !== undefined,
  });
  const presentation = resolveComposerSendPresentation(
    {
      editingQueuedMessage: queuedEdit !== null,
      running: controls?.busy === true && !draftRunsLocally,
      canSteer: controls?.canSteer === true,
      followUpBehavior: redirectsApproval ? "steer" : followUpBehavior,
      deliveryDeferred: !draftRunsLocally && (!connected || (controls?.queuedCount ?? 0) > 0),
    },
    m,
  );
  const empty = !hasContent;
  const onStop = props.run?.controls.interruptibleRunId != null ? props.run.onStop : null;
  const showStop = empty && onStop !== null && queuedEdit === null && !dictating;
  const showResume =
    empty && !showStop && !workspaceBlocked && queuedEdit === null && controls?.canResume === true;
  const compaction = useCompactBeforeSend(props.threadRef, composerKey, {
    enabled:
      props.run !== undefined &&
      props.onSend === undefined &&
      connected &&
      queuedEdit === null &&
      !showResume &&
      !(freshSession && local.offersFreshSession),
    selection: picks.selection,
    config: picks.config,
    idle: controls?.busy !== true && (controls?.queuedCount ?? 0) === 0,
  });

  // Attachments upload with their progress in the strip, then leave the draft with the text.
  const performSend = async (
    followUp: ActiveTurnComposerAction | undefined,
    sending: typeof attachments,
    typed: string,
    text: string,
    records: ReturnType<typeof composerDraftContext>,
    sendingReviewCommentIds: NonNullable<Parameters<typeof takeReviewComments>[2]>,
  ) => {
    setError(null);
    const approvals = props.run?.approvals ?? [];
    // A redirect's text answers its approval, so a command there is that text.
    const threadCommand =
      props.run !== undefined &&
      props.onSend === undefined &&
      queuedEdit === null &&
      approvals.length === 0;
    if (queuedEdit !== null && parseSideChatCommand(text)) {
      void showAlert(
        "Queued message not updated",
        "A queued message can't move to a side chat. Remove /side or /btw to save it.",
      );
      return;
    }
    if (local.offersUsageLimits && sending.length === 0 && isUsageLimitsCommand(text)) {
      clearDraft();
      setUsageOpenedAt(Date.now());
      return;
    }
    if (
      local.handlesFork &&
      sending.length === 0 &&
      records.length === 0 &&
      isForkComposerCommand(text)
    ) {
      if (!local.forkLatest) {
        setError(m(FORK_UNAVAILABLE));
        return;
      }
      await local.forkLatest(() => {
        if (
          !navigation.isFocused() ||
          shownDraftKey.current !== draftKey ||
          trimMessageText(draftRef.current) !== text ||
          !attachmentsCurrent()
        )
          return false;
        clearDraft();
        return true;
      });
      return;
    }
    const sideChat = threadCommand ? parseSideChatCommand(text) : null;
    if (sideChat) {
      if (local.sideChatUnavailableReason !== null) {
        void showAlert("Side chat not started", local.sideChatUnavailableReason);
        return;
      }
      if (
        sideChat.prompt === "" &&
        sending.length === 0 &&
        records.length === 0 &&
        sendingReviewCommentIds.size === 0
      ) {
        void showAlert("Ask a side question", "Type the question after /side, then send it.");
        return;
      }
    }
    if (
      threadCommand &&
      local.offersFreshSession &&
      sending.length === 0 &&
      records.length === 0 &&
      isClearComposerCommand(text)
    ) {
      setFreshSessionPending(composerKey, true);
      clearDraft();
      return;
    }
    const feedbackCommand =
      threadCommand && local.codexFeedback && sending.length === 0
        ? parseCodexFeedbackCommand(text)
        : null;
    if (feedbackCommand) {
      if (local.activeProviderThreadId === null) {
        void showAlert("Start a Codex thread first", "Send a message before you submit feedback.");
        return;
      }
      void sendCodexFeedback({
        threadRef: props.threadRef,
        key: composerKey,
        command: text,
        reason: feedbackCommand,
        clearDraft,
      });
      return;
    }
    if (queuedEdit !== null) {
      if (!isCurrentQueuedRunEdit(props.threadRef, queuedEdit)) return;
      const failure = await saveQueuedRunEdit(props.threadRef, text, sending, records);
      if (failure !== null) setError(failure);
      else setFullscreenKey(null);
      return;
    }
    let references: ReadonlyArray<ChatAttachment> = [];
    if (sending.length > 0 && props.onSend === undefined) {
      setUploading(true);
      const uploaded = await uploadAttachmentsForSend(environmentId, sending);
      setUploading(false);
      if (uploaded._tag === "Failed") {
        setError(uploaded.message);
        return;
      }
      references = uploaded.references;
    }
    const releaseAttachments = takeDraftAttachments(draftKey, environmentId, sending);
    // Only a message can wait. The outbox keeps a new chat, and a side chat fails at once.
    let messageSent =
      props.onSend || sideChat ? () => {} : keepUnsentMessage(draftKey, text, records);
    const release = () => {
      messageSent();
      releaseAttachments();
    };
    const settle = (failure: string | null, restoreReviewComments?: () => void) => {
      release();
      // A message can wait while its server is removed, which cleared the drafts of its threads.
      const serverRemoved =
        appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId)) === null;
      if (failure === null || serverRemoved) {
        setFullscreenKey(null);
        discardAttachmentFiles(sending);
        // A kill before the delayed save would bring the sent message back as a draft.
        void flushComposerDrafts();
        return;
      }
      setError(failure);
      restoreDraft(text, records, sending, restoreReviewComments);
    };
    const context: OrchestrationMessageContext | undefined =
      records.length > 0 ? { version: 1, records } : undefined;
    if (props.onSend) {
      // The text stays until the receiver leaves this screen; the thread's composer reads the
      // stored draft, so only that clears. Held until it answers, so a running upload finishes.
      clearComposerDraft(draftKey);
      setHandingOff(true);
      const failure = await props.onSend(text, sending, context).catch((error: unknown) => {
        // A failed save may follow the chat's queueing, so the text is not restored as a draft.
        setHandingOff(false);
        release();
        setError(error instanceof Error ? error.message : String(error));
        return undefined;
      });
      if (failure === undefined) return;
      if (failure === null) {
        setFullscreenKey(null);
        release();
        return true;
      }
      setHandingOff(false);
      settle(failure);
      return;
    }
    // A composer reopened during the upload, or text shared to this thread, may have saved a newer draft.
    if (readComposerDraft(draftKey).text === typed) clearDraft();
    editor.current?.blur();
    if (sideChat) {
      const reviewComments = takeReviewComments(
        props.threadRef,
        sideChat.prompt,
        sendingReviewCommentIds,
        records.length,
      );
      const sideRecords = [...records, ...(reviewComments.context?.records ?? [])];
      const started = await startSideChat({
        source: props.threadRef,
        prompt: restoreAttachmentOnlyBootstrapPrompt(reviewComments.text, references.length > 0),
        attachments: references,
        draftAttachments: sending,
        context: sideRecords.length > 0 ? { version: 1, records: sideRecords } : undefined,
        modelSelection: picks.selection,
        runtimeMode: picks.runtimeMode,
      });
      if (started._tag === "Failed") {
        settle(started.message ?? "Could not start a side chat.", reviewComments.restore);
        return;
      }
      reviewComments.commit();
      settle(null);
      navigation.push("Thread", {
        ...started.ref,
        title: m(msg("Side chat")),
        subtitle: "",
      });
      return;
    }
    if (approvals.length > 0) {
      const declined = await declineForSend(props.threadRef, approvals, text);
      // Feedback answered the request with the text alone, so the attachments stay for later.
      if (declined === "responded") {
        release();
        restoreDraftAttachments(draftKey, environmentId, sending);
        return;
      }
      if (!declined) {
        release();
        restoreDraft(text, records, sending);
        return;
      }
    }
    // Review comments ride on a send to the thread, after its text, like apps/mobile's draft chips.
    const reviewComments = takeReviewComments(
      props.threadRef,
      text,
      sendingReviewCommentIds,
      records.length,
    );
    const mergedRecords = [...records, ...(reviewComments.context?.records ?? [])];
    // The comments just left their own file, so the saved message carries them from here.
    messageSent();
    messageSent = keepUnsentMessage(draftKey, reviewComments.text, mergedRecords);
    if (reviewComments.context !== undefined) void flushComposerDrafts();
    if (reviewComments.text.length === 0 && references.length === 0) {
      settle(null);
      return;
    }
    // A redirect belongs to the approval it answers; the armed session waits for the next message.
    const freshContext = freshSession && local.offersFreshSession && approvals.length === 0;
    const keptFullHistory = compaction.readKeepFullHistory();
    // A fresh session drops what a compaction would summarize; a picked follow-up mode sends as is.
    const compactFirst =
      !freshContext &&
      approvals.length === 0 &&
      followUp === undefined &&
      compaction.compactsOnSend(reviewComments.text, keptFullHistory);
    setSentOverSuggestion(composerKey, props.run?.promptSuggestion?.runId ?? null);
    const result = await sendMessage({
      ...props.threadRef,
      text: reviewComments.text,
      attachments: references,
      ...(mergedRecords.length > 0 ? { context: { version: 1, records: mergedRecords } } : {}),
      ...(approvals.length > 0 ? { followUp: "steer" as const } : followUp ? { followUp } : {}),
      ...(controls ? { canSteer: controls.canSteer } : {}),
      ...(freshContext ? { freshContext: true } : {}),
      ...(compactFirst ? { compactFirst: true } : {}),
      modelSelection: picks.selection,
      onSent: messageSent,
    });
    const failure =
      result === null
        ? appAtomRegistry.get(environmentThreadDetails.errorAtom(props.threadRef)) === null
          ? "This thread is still loading."
          : m(msg("Could not load conversation"))
        : result._tag === "Failure"
          ? atomCommandFailureMessage(result, m)
          : null;
    if (result?._tag === "Failure" && isBackgroundWorkRefusal(Cause.squash(result.cause))) {
      props.run?.onBackgroundWorkRefusal();
    }
    if (failure !== null) {
      setSentOverSuggestion(composerKey, null);
    } else {
      reviewComments.commit();
      if (freshContext) setFreshSessionPending(composerKey, false);
      // A toggle made while this send was in flight belongs to the next message.
      if (keptFullHistory) setKeepFullHistory(composerKey, false);
      armLiveActivityForThread(
        props.threadRef,
        reviewComments.text.split("\n")[0]?.slice(0, 60) ?? "",
      );
      if (composerTypography.isLargeTextScale) {
        setSummonedKey(null);
      }
    }
    settle(failure, failure !== null ? reviewComments.restore : undefined);
  };
  const send = async (followUp?: ActiveTurnComposerAction) => {
    recordNitroClientViewGesture();
    if (!canSend || sendInFlightRef.current || !attachmentsCurrent()) return;
    const sending = attachments;
    let typed = draftRef.current;
    let text = trimMessageText(typed);
    const records = composerDraftContext(draftKey, text);
    const sendingReviewCommentIds = new Set(
      appAtomRegistry
        .get(pendingReviewCommentsAtom(props.threadRef))
        .map((comment) => comment.record.contextId),
    );
    if (
      text.length === 0 &&
      sending.length === 0 &&
      keptAttachments.length === 0 &&
      (props.run === undefined || queuedEdit !== null || sendingReviewCommentIds.size === 0)
    ) {
      return;
    }
    sendInFlightRef.current = true;
    setSendInFlight(true);
    let handOffSucceeded = false;
    try {
      const captainCommand = local.becomeCaptain ? parseCaptainCommand(text) : null;
      if (captainCommand && local.becomeCaptain) {
        const became = await local.becomeCaptain();
        if (!became || draftRef.current !== typed || !attachmentsCurrent()) return;
        // The role is set, so only the words after the command are left to send, now or on a retry.
        typed = captainCommand.prompt;
        text = captainCommand.prompt;
        replaceDraft(text);
        if (
          text === "" &&
          sending.length === 0 &&
          records.length === 0 &&
          sendingReviewCommentIds.size === 0
        ) {
          return;
        }
      }
      handOffSucceeded =
        (await performSend(followUp, sending, typed, text, records, sendingReviewCommentIds)) ===
        true;
    } finally {
      if (!handOffSucceeded) {
        sendInFlightRef.current = false;
        setSendInFlight(false);
      }
    }
  };

  const queuedFollowUp = useRef<{
    readonly draftKey: string;
    readonly followUp: ActiveTurnComposerAction | undefined;
  } | null>(null);
  const sendDictation = (followUp?: ActiveTurnComposerAction) => {
    recordNitroClientViewGesture();
    if (canSendDictation && attachmentsCurrent() && dictation.queueSend()) {
      queuedFollowUp.current = { draftKey, followUp };
    }
  };
  // Cancel only the queued send so the transcript can still reach the editable draft.
  useEffect(() => {
    if (dictation.sendQueued && sendBlocked) {
      queuedFollowUp.current = null;
      globalVoiceSession.cancelPendingSend(composerKey);
    }
  }, [dictation.sendQueued, sendBlocked, composerKey]);
  const sendAfterDictation = useEffectEvent(() => {
    if (!sendOpen || sendInFlightRef.current || !attachmentsCurrent()) return;
    const queued = queuedFollowUp.current;
    if (!dictation.takeQueuedSend()) return;
    queuedFollowUp.current = null;
    if (queued !== null && queued.draftKey !== draftKey) return;
    void send(queued?.followUp);
  });
  // Wait until the render includes both the voice result and any late imports.
  useEffect(() => {
    if (
      dictation.sendReady &&
      sendOpen &&
      !importsPending &&
      attachments === readDraftAttachments(draftKey)
    ) {
      sendAfterDictation();
    }
  }, [dictation.sendReady, sendOpen, importsPending, attachments, draftKey]);

  const resume = async () => {
    recordNitroClientViewGesture();
    if (resuming || props.run === undefined) return;
    setResuming(true);
    await props.run.onResume();
    setResuming(false);
  };

  const placeholder = redirectsApproval
    ? props.run?.approvals[0]?.supportsFeedback
      ? m(msg("Send feedback to decline this request"))
      : m(msg("Send a message to decline and redirect the agent"))
    : (props.placeholder ?? m(msg("Ask anything")));
  const message = error ?? attachmentBlock;
  const compatibility = local.provider?.compatibilityAdvisory;
  const advisory =
    compatibility?.message &&
    (compatibility.status === "unsupported" || compatibility.status === "broken")
      ? { message: compatibility.message, broken: compatibility.status === "broken" }
      : null;
  const offeredPromptSuggestion =
    draft.length === 0 &&
    editable &&
    controls?.busy !== true &&
    queuedEdit === null &&
    !freshSession &&
    props.run?.promptSuggestion?.runId !== sentOverSuggestionRunId
      ? (props.run?.promptSuggestion?.text ?? null)
      : null;
  const isFullscreen = editable && props.run?.userInput == null && fullscreenKey === composerKey;
  const onVision = isRunningOnVision();
  const dictationPosture = onVision ? "vision" : chromePosture;
  const hasDraftForDictation = hasContent || (dictating && dictation.draftHadText);
  const dictationDockMode = resolveDictationDockMode({
    phase,
    errorCode: dictation.state.errorCode,
    errorAction: dictation.state.errorAction,
    isAvailable: dictation.isDestinationAvailable,
    busyElsewhere: dictation.busyElsewhere,
    disabled: !editable,
    hasDraftText: hasDraftForDictation,
    isFullscreen,
    rawAudio: acceptsAudio && rawAudioEnabled === true,
    sendPending: dictation.sendQueued,
    canSendAfterDictation: canSendDictation,
    supportsSkipPostProcessing: true,
  });
  const dictationMetrics = resolveMobileDictationDockMetrics({
    posture: dictationPosture,
    emphasis:
      dictationDockMode.kind === "trigger"
        ? dictationDockMode.emphasis
        : hasDraftForDictation
          ? "compact-beside-draft"
          : "oversized-primary",
    usesLargeControls,
  });
  const isMorphedWaveform = dictationDockMode.kind === "morphed-waveform";
  const isReplacingComposer =
    isMorphedWaveform && dictationDockMode.placement === "replace-composer";
  const isDockedBelowDraft =
    isMorphedWaveform && dictationDockMode.placement === "dock-with-visible-draft";
  const fullscreenDictationReserve =
    isFullscreen && dictationDockMode.kind !== "hidden"
      ? (isMorphedWaveform ? dictationMetrics.morphedHeight : dictationMetrics.triggerHeight) + 8
      : 0;
  const openVoiceSettings = () => {
    if (dictation.state.errorAction === "settings") {
      dictation.cancel();
      t3Platform().openAppSettings();
      return;
    }
    openAppLink({ kind: "settings", screen: { name: "Voice" } });
  };
  const opaqueTray = props.showOpaqueTrayBackdrop === true && !isFullscreen;
  const hasMeasuredDockChrome =
    props.hasDockedRequest === true || opaqueTray || props.run?.userInput != null;
  const topSafeInset = useSafeArea(...(isFullscreen ? TOP_SAFE_EDGE : NO_SAFE_EDGES)).top;
  const keyboardHeight = useKeyboardInsetHeight(isFullscreen || opaqueTray);
  const fullscreenHeight = isFullscreen
    ? resolveMobileFullscreenComposerHeight({
        viewportHeight: screenHeight,
        topInset: topSafeInset + 8,
        keyboardHeight,
        bottomInset: composerBottom,
        minHeight: 160,
      })
    : undefined;
  const fullscreenCommandMenuMaxHeight =
    fullscreenHeight !== undefined ? Math.max(0, Math.min(180, fullscreenHeight - 120)) : undefined;
  const toggleFullscreen = () => {
    if (!editable) return;
    const next = !isFullscreen;
    setFullscreenKey(next ? composerKey : null);
    if (next) {
      setSummonedKey(composerKey);
    }
    if (editor.current !== null) {
      requestAnimationFrame(() => editor.current?.focus());
    } else if (next) {
      pendingOrbActionRef.current = "focus";
    }
  };
  const {
    state: tandemListenState,
    latestEvent: tandemListenEvent,
    autoSend: tandemListenAutoSend,
  } = useTandemListenState(environmentId, props.threadRef.threadId);
  const [tandemListenBusy, setTandemListenBusy] = useState(false);

  const handleStartTandemListen = async () => {
    if (!canOperate || tandemListenBusy) return;
    setTandemListenBusy(true);
    const clientId = currentNitroClientId();
    const result = await runAtomCommand(appAtomRegistry, tandemListenEnvironment.start, {
      environmentId,
      input: {
        threadId: props.threadRef.threadId,
        ...(clientId ? { clientId } : {}),
        autoSend: tandemListenAutoSend,
      },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      void showAlert(
        m(msg("Failed to start Tandem Listen")),
        atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
      );
    }
  };

  const handleStopTandemListen = async (send: boolean) => {
    if (tandemListenBusy) return;
    setTandemListenBusy(true);
    const clientId = currentNitroClientId();
    const result = await runAtomCommand(appAtomRegistry, tandemListenEnvironment.stop, {
      environmentId,
      input: {
        threadId: props.threadRef.threadId,
        ...(clientId ? { clientId } : {}),
        send,
      },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      void showAlert(
        m(msg("Failed to stop Tandem Listen")),
        atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
      );
    }
  };

  const handleCancelTandemListen = async () => {
    if (tandemListenBusy) return;
    setTandemListenBusy(true);
    const result = await runAtomCommand(appAtomRegistry, tandemListenEnvironment.cancel, {
      environmentId,
      input: { threadId: props.threadRef.threadId },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      void showAlert(
        m(msg("Failed to cancel Tandem Listen")),
        atomCommandFailureMessage(result, m) ?? m(msg("Please try again.")),
      );
    }
  };

  const toggleTandemListen = () => {
    if (!tandemListenState.visible || !canOperate) return;
    recordNitroClientViewGesture();
    if (tandemListenState.listeningHere) {
      void handleStopTandemListen(tandemListenState.autoSend);
    } else {
      void handleStartTandemListen();
    }
  };

  const stoppedTandemDraft = extractStoppedTandemDraftForThread(
    tandemListenEvent,
    props.threadRef.threadId,
    currentNitroClientId(),
  );
  useEffect(() => {
    if (stoppedTandemDraft === null) return;
    markTandemStopDraftConsumed(stoppedTandemDraft.eventKey);
    const nextText = mergeTandemTranscriptIntoDraft(draftRef.current, stoppedTandemDraft.text);
    replaceDraft(nextText, nextText.length);
    setSummonedKey(composerKey);
  }, [stoppedTandemDraft, composerKey]);

  const fullscreenKeyboardCommands = useMemo((): ReadonlyArray<HardwareKeyboardCommand> => {
    const commands: Array<HardwareKeyboardCommand> = [];
    if (editable) {
      commands.push("toggleFullscreenComposer");
      if (isFullscreen) commands.push("exitFullscreenComposer");
    }
    if (tandemListenState.visible && canOperate) {
      commands.push("toggleTandemListen");
    }
    return commands;
  }, [canOperate, editable, isFullscreen, tandemListenState.visible]);
  useHardwareKeyboardCommand(fullscreenKeyboardCommands, (command) => {
    if (command === "exitFullscreenComposer") {
      if (!isFullscreen) return false;
      if (trigger !== null) {
        setTrigger(null);
        return true;
      }
      setFullscreenKey(null);
      return true;
    }
    if (command === "toggleFullscreenComposer") {
      if (!editable) return false;
      toggleFullscreen();
      return true;
    }
    if (command === "toggleTandemListen") {
      if (!tandemListenState.visible || !canOperate) return false;
      toggleTandemListen();
      return true;
    }
    return false;
  });
  const composerReserveRight =
    !isFullscreen && (dictationDockMode.kind === "trigger" || isReplacingComposer)
      ? dictationMetrics.triggerWidth + dictationMetrics.gap
      : 0;
  const emptyDraftDictationMetrics = resolveMobileDictationDockMetrics({
    posture: dictationPosture,
    emphasis: "oversized-primary",
    usesLargeControls,
  });
  const emptyDraftComposerReserveRight =
    !isFullscreen && (dictationDockMode.kind === "trigger" || isReplacingComposer)
      ? emptyDraftDictationMetrics.triggerWidth + emptyDraftDictationMetrics.gap
      : 0;
  const effectiveRowWidth = Math.max(0, sides.contentWidth - 24);
  const availableComposerWidth = Math.max(0, effectiveRowWidth - composerReserveRight);
  const emptyDraftAvailableComposerWidth = Math.max(
    0,
    effectiveRowWidth - emptyDraftComposerReserveRight,
  );
  const inlineCollapsedLayout = resolveMobileCollapsedComposerInlineLayout({
    availableComposerWidth,
    emptyDraftAvailableComposerWidth,
    usesLargeControls,
    isSpatialVision: onVision,
    hasTandemListen: tandemListenState.visible,
    hasCompactControl: compaction.tokens !== null,
    hasProviderBadge: summary.badge?.showBadge === true,
    hasCompactAttachments: attachments.length > 0,
    canShowFullscreenToggle: editable && !isFullscreen,
  });
  const hasDraftCitations = hasAssistantCitation(draft);
  const forceExpanded =
    isFullscreen || hasDraftCitations || inlineCollapsedLayout.forceExpandedForInlineOverflow;
  const forceExpandedRef = useRef(forceExpanded);
  useLayoutEffect(() => {
    forceExpandedRef.current = forceExpanded;
  });
  // apps/mobile's expanded editor: multi-line drafts, quote citations, crowded chrome, or fullscreen take the row above controls.
  const expanded =
    forceExpanded || (textSize.expanded && (draft !== "" || offeredPromptSuggestion !== null));
  const suggestionHint = m(msg("Space to use"));
  // A new offer is sized from a native measure before it draws. The editor's own report lands
  // frames later, so the offer would wrap in the one-row composer, then grow and shrink.
  useLayoutEffect(() => {
    const handle = editor.current;
    const row = pillRow.current;
    if (offeredPromptSuggestion === null || handle === null || row === null) return;
    if (textSize.inlineWidth === 0) return;
    const inline = handle.measurePlaceholder(
      offeredPromptSuggestion,
      suggestionHint,
      textSize.inlineWidth,
    );
    const fitsInline = inline.height <= lineHeight * 1.5;
    // Expanded, the editor spans the row between its insets.
    const measured = fitsInline
      ? inline
      : handle.measurePlaceholder(
          offeredPromptSuggestion,
          suggestionHint,
          row.getFrame().width - 2 * EXPANDED_TEXT_INSET,
        );
    setTextSize((size) =>
      size.height === measured.height && size.expanded === !fitsInline
        ? size
        : { height: measured.height, expanded: !fitsInline, inlineWidth: size.inlineWidth },
    );
  }, [offeredPromptSuggestion, suggestionHint, textSize.inlineWidth, lineHeight]);
  const showAttachmentStrip =
    keptAttachments.length > 0 ||
    (expanded && attachments.length > 0) ||
    attachments.some((attachment) => voiceMessageDuration(attachment) !== null);
  const editorHeight = Math.min(maxInputHeight, Math.max(BUTTON, textSize.height + 2 * textInset));
  const editorScrolls = isFullscreen || textSize.height + 2 * textInset > maxInputHeight;

  // apps/mobile's onPasteText: a paste too long for the draft becomes a text attachment.
  const pasteText = async (text: string, state: ComposerEditorState) => {
    if (!editable) return;
    const range = { start: state.selectionStart, end: state.selectionEnd };
    const insert = () => {
      const insertion = replaceTextSelection({ value: state.text, selection: range, text });
      replaceDraft(insertion.value, insertion.cursor);
    };
    const wouldExceedInputLimit = wouldTextPasteExceedLimit({
      valueLength: state.text.length,
      selection: range,
      textLength: text.length,
      maxLength: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    });
    if (pastedTextDisposition({ text, canAttach: true, wouldExceedInputLimit }) === "inline") {
      insert();
      return;
    }
    const existingAttachmentNames = keptAttachments.map(({ name }) => name);
    if (
      await addPastedTextAttachment({
        key: draftKey,
        environmentId,
        text,
        existingAttachmentNames,
      })
    )
      return;
    if (!wouldExceedInputLimit) insert();
    else {
      void showAlert(
        "Pasted text is too large for this message",
        "Remove some text or an attachment, then paste again.",
      );
    }
  };

  const insertCitation = (citation: AssistantCitation) => {
    if (!editable) {
      void showAlert(m(msg("Could not add quote")), m(msg("Try again in a moment.")));
      return false;
    }
    const current = draftRef.current;
    const range = selection.current ?? { start: current.length, end: current.length };
    const prefix = leadingBoundary(current, range.start);
    const inserted = `${prefix}${serializeAssistantCitation(citation)} `;
    const next = current.slice(0, range.start) + inserted + current.slice(range.end);
    if (!assistantCitationDraftWithinLimit(next)) {
      void showAlert(
        m(msg("Could not add quote")),
        m(
          msg(
            "This quote would make the message too long to send. Shorten the draft or select less text.",
          ),
        ),
      );
      return false;
    }
    replaceDraft(next, range.start + inserted.length);
    if (editor.current !== null) {
      editor.current.focus();
    } else {
      pendingOrbActionRef.current = "focus";
      setSummonedKey(composerKey);
    }
    return true;
  };
  const latestInsertCitation = useRef(insertCitation);
  useLayoutEffect(() => {
    latestInsertCitation.current = insertCitation;
  });

  // A citation chip opens AssistantCitationSheet; file/thread chips open their target.
  const openChip = (source: string, start: number, end: number) => {
    recordNitroClientViewGesture();
    const [secret] = pastedSecretReferenceFiles(source);
    if (secret !== undefined) {
      void showAlert(secret.name, secretRequestPrivacyNote({ delivery: "file" }, m));
      return;
    }
    const cited = collectAssistantCitations(source)[0];
    if (cited !== undefined) {
      const citation = cited.citation;
      const original = draftRef.current;
      const liveRange = () => {
        if (
          !editable ||
          hasQueuedDictationSend(composerKey) ||
          draftLoaders.get(composerKey)?.selection !== selection
        )
          return null;
        return resolveComposerChipRange(original, draftRef.current, { source, start, end });
      };
      const withComment = (comment: string) => {
        const range = liveRange();
        if (!range) return null;
        const updated = serializeAssistantCitation(withAssistantCitationComment(citation, comment));
        const hasTrailingSpace = range.current[range.end] === " ";
        const next = range.current.slice(0, range.start) + updated + range.current.slice(range.end);
        return assistantCitationDraftWithinLimit(next)
          ? { next, caret: range.start + updated.length + (hasTrailingSpace ? 1 : 0) }
          : null;
      };
      openAssistantCitationSheet({
        citation,
        onRemove: () => {
          const range = liveRange();
          if (!range) return;
          const after = range.current[range.end] === " " ? range.end + 1 : range.end;
          replaceDraft(
            range.current.slice(0, range.start) + range.current.slice(after),
            range.start,
          );
        },
        onCommentChange: (comment) => {
          const change = withComment(comment);
          if (change) replaceDraft(change.next, change.caret);
        },
        canChangeComment: (comment) => withComment(comment) !== null,
        onOpenThread: (target) => goToCitedMessage(navigation, props.threadRef, target),
      });
      return;
    }
    const reference = collectComposerContextReferences(source)[0];
    const found = reference
      ? readComposerDraft(draftKey).records.find((entry) => entry.contextId === reference.contextId)
      : undefined;
    const record = found === undefined || "payload" in found ? undefined : found;
    if (record?.kind === "thread") {
      navigation.push("Thread", {
        environmentId: record.environmentId,
        threadId: record.threadId,
        title: record.title,
        subtitle: "",
      });
      return;
    }
    const token = reference ? undefined : collectComposerInlineTokens(`${source} `)[0];
    const path =
      record?.kind === "mention" ? record.path : token?.type === "mention" ? token.value : null;
    if (path !== null && props.run !== undefined) {
      navigation.push("ThreadFile", { ...props.threadRef, path });
    }
  };

  const attachButton = (
    <AttachButton
      size={BUTTON}
      enabled={editable}
      onPress={() =>
        openAttachmentSheet({
          draftKey,
          environmentId,
          supportsFiles,
          readExistingCount: () => readQueuedEditAttachmentCount(props.threadRef, draftKey),
          ...(canAddSecret ? { onAddSecret: addSecret } : {}),
        })
      }
    />
  );
  const compactControl =
    compaction.tokens === null ? null : (
      <CompactBeforeSendControl
        composerKey={composerKey}
        tokens={compaction.tokens}
        keepFullHistory={compaction.keepFullHistory}
        enabled={canOperate}
      />
    );
  const trailingControls = (
    <>
      {compactControl}
      {/* The expanded row spells out the model, as apps/mobile's expanded toolbar does. */}
      <ModelChip threadRef={props.threadRef} compact={!expanded} summary={summary} />
      {expanded ? <View layout={{ flex: 1 }} /> : null}
      {!expanded && inlineCollapsedLayout.showInlineFullscreenToggle ? (
        <Pressable
          onPress={toggleFullscreen}
          accessibilityTitle={m(msg("Expand composer to full screen"))}
          layout={{
            width: BUTTON,
            height: BUTTON,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <Icon name="arrow.up.left.and.arrow.down.right" size={15} color={theme.secondary} />
        </Pressable>
      ) : null}
      <TandemListenButton
        state={tandemListenState}
        large={usesLargeControls}
        disabled={!canOperate}
        busy={tandemListenBusy}
        onToggle={toggleTandemListen}
      />
      {dictating ? (
        <SendButton
          presentation={presentation}
          large={usesLargeControls}
          enabled={canSendDictation}
          busy={dictation.sendQueued}
          onSend={sendDictation}
        />
      ) : showStop ? (
        <RoundButton
          icon="stop.fill"
          title={m(msg("Stop agent"))}
          onPress={onStop}
          enabled={canOperate}
          filled
          large={usesLargeControls}
          tone="danger"
          menu={canOperate ? <StopOverlay onStop={onStop} /> : null}
        />
      ) : showResume ? (
        <RoundButton
          icon="play"
          title={m(msg("Resume thread"))}
          onPress={() => void resume()}
          filled
          large={usesLargeControls}
          enabled={!resuming}
        />
      ) : (
        <SendButton
          presentation={presentation}
          large={usesLargeControls}
          enabled={canSend}
          busy={dictation.sendQueued || sendInFlight}
          onSend={(followUp) => void send(followUp)}
        />
      )}
    </>
  );
  const outerLayout = useMemo(
    () =>
      opaqueTray
        ? {
            position: "absolute" as const,
            left: 0,
            right: 0,
            bottom: 0,
          }
        : {
            position: "absolute" as const,
            left: sides.left + 12,
            right: sides.right + 12,
            bottom: composerBottom,
            ...(fullscreenHeight !== undefined && fullscreenHeight > 0
              ? { height: fullscreenHeight, justifyContent: "flex-end" as const }
              : {}),
          },
    [opaqueTray, sides.left, sides.right, composerBottom, fullscreenHeight],
  );
  const trayInnerLayout = useMemo(
    () => ({
      paddingLeft: sides.left + 12,
      paddingRight: sides.right + 12,
      paddingTop: 8,
      paddingBottom: Platform.OS === "android" && keyboardHeight > 0 ? 8 : composerBottom,
      gap: 6,
    }),
    [sides.left, sides.right, keyboardHeight, composerBottom],
  );
  const innerLayout = opaqueTray
    ? trayInnerLayout
    : isFullscreen
      ? DOCK_FULLSCREEN_INNER_LAYOUT
      : DOCK_FLOATING_INNER_LAYOUT;
  const pillContainerLayout = useMemo(
    () => ({
      minHeight: isFullscreen ? 0 : minHeight,
      paddingLeft: rowPadding,
      paddingRight: rowPadding,
      paddingTop: rowPaddingVertical,
      paddingBottom: rowPaddingVertical,
      ...(isFullscreen ? { flex: 1 } : {}),
    }),
    [minHeight, rowPadding, rowPaddingVertical, isFullscreen],
  );
  const textLayout = useMemo(
    () => ({
      flex: 1,
      minWidth: expanded ? 0 : inlineCollapsedLayout.editorMinWidth,
      ...(isFullscreen ? { alignSelf: "stretch" as const } : { height: editorHeight }),
      // apps/mobile's inline editor starts 4 pt after the attach button.
      marginLeft: expanded ? EXPANDED_TEXT_INSET - rowPadding : 2,
      marginRight: expanded
        ? EXPANDED_TEXT_INSET - rowPadding + (editable ? FULLSCREEN_TOGGLE_GUTTER : 0)
        : 0,
    }),
    [
      expanded,
      inlineCollapsedLayout.editorMinWidth,
      isFullscreen,
      editorHeight,
      rowPadding,
      editable,
    ],
  );
  const isHiddenAsOrb = shouldHideMobileComposerUntilNeeded({
    effectiveTextScale: composerTypography.effectiveTextScale,
    viewportHeight: screenHeight,
    summoned,
    focused,
    isFullscreen,
    hasDraftContent:
      draft.trim().length > 0 ||
      attachments.length > 0 ||
      keptAttachments.length > 0 ||
      queuedEdit !== null,
    dictationActive: dictating || dictation.sendQueued || dictation.state.error !== null,
    hasActivePromptOrNotice:
      props.run?.userInput != null ||
      (props.run?.approvals.length ?? 0) > 0 ||
      freshSession ||
      local.startsAsCaptain ||
      usageOpenedAt !== null ||
      modelUnavailable ||
      advisory !== null ||
      message !== null ||
      (props.hasBlockingAccessory ?? props.accessory !== undefined),
    isEmptyOrDraftThread: props.run === undefined || props.hasMessages !== true,
  });

  const runPendingOrbAction = useEffectEvent(() => {
    const action = pendingOrbActionRef.current;
    if (action === null) return;
    if (action === "focus" && editor.current === null) return;
    pendingOrbActionRef.current = null;
    if (action === "focus") {
      editor.current?.focus();
    } else {
      void startVoiceInput();
    }
  });

  useEffect(() => {
    if (!isHiddenAsOrb) runPendingOrbAction();
  }, [isHiddenAsOrb]);

  // Measure the real native height of composer chrome below docked request cards only while a
  // request is docked so multi-line drafts, attachments, or the dictation bar never push card
  // headers under the navigation bar.
  useEffect(() => {
    if (!hasMeasuredDockChrome) return;
    const frame = requestAnimationFrame(() => {
      const measured = composerChromeRef.current?.getFrame().height ?? 0;
      if (measured <= 0) return;
      const rounded = Math.ceil(measured);
      setMeasuredComposerChromeHeight((current) =>
        Math.abs(current - rounded) < 1 ? current : rounded,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [
    hasMeasuredDockChrome,
    isHiddenAsOrb,
    isFullscreen,
    editorHeight,
    expanded,
    minHeight,
    rowPaddingVertical,
    showAttachmentStrip,
    attachments.length,
    keptAttachments.length,
    dictationDockMode.kind,
    isDockedBelowDraft,
    dictationMetrics.morphedHeight,
    dictationMetrics.triggerHeight,
    queuedEdit !== null,
    advisory !== null,
    modelUnavailable,
    freshSession,
    local.startsAsCaptain,
    usageOpenedAt !== null,
    dictation.state.error !== null,
    message !== null,
    tandemListenState.visible,
    tandemListenState.listeningHere,
    operateDenied,
    composerBottom,
  ]);

  const estimatedComposerChromeHeight = isHiddenAsOrb
    ? 56
    : Math.max(minHeight, editorHeight + rowPaddingVertical * 2 + (expanded ? BUTTON : 0)) +
      (showAttachmentStrip ? 68 : 0) +
      (isDockedBelowDraft ? dictationMetrics.morphedHeight + 8 : 0);
  const belowCardChromeHeight = hasMeasuredDockChrome
    ? composerBottom +
      (measuredComposerChromeHeight > 0
        ? measuredComposerChromeHeight
        : estimatedComposerChromeHeight) +
      6
    : 0;

  const registerComposerRef = (view: ViewRef | null) => {
    if (view === null) return;
    draftLoaders.set(composerKey, { draftKey, replace: showDraft, selection, editor });
    citationInserters.set(composerKey, (citation) => latestInsertCitation.current(citation));
    return () => {
      draftLoaders.delete(composerKey);
      citationInserters.delete(composerKey);
    };
  };

  if (isHiddenAsOrb) {
    const orbBody = (
      <>
        {props.accessory}
        <View ref={composerChromeRef} layout={COMPOSER_CHROME_WRAPPER_LAYOUT}>
          <TandemListenPreviewBar
            state={tandemListenState}
            busy={tandemListenBusy}
            onStopAndSend={() => void handleStopTandemListen(true)}
            onStopToDraft={() => void handleStopTandemListen(false)}
            onCancel={() => void handleCancelTandemListen()}
          />
          <View
            layout={{
              alignSelf: "flex-end",
              flexDirection: "row",
              alignItems: "center",
              gap: dictationMetrics.gap,
            }}
          >
            <ComposerSurface radius={26}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 2,
                  paddingLeft: 4,
                  paddingRight: 4,
                  paddingTop: 4,
                  paddingBottom: 4,
                }}
              >
                <TandemListenButton
                  state={tandemListenState}
                  large={usesLargeControls}
                  disabled={!canOperate}
                  busy={tandemListenBusy}
                  onToggle={toggleTandemListen}
                />
                {showStop ? (
                  <RoundButton
                    icon="stop.fill"
                    title={m(msg("Stop agent"))}
                    onPress={onStop}
                    enabled={canOperate}
                    filled
                    tone="danger"
                    menu={canOperate ? <StopOverlay onStop={onStop} /> : null}
                  />
                ) : showResume ? (
                  <RoundButton
                    icon="play"
                    title={m(msg("Resume thread"))}
                    onPress={() => void resume()}
                    filled
                    enabled={!resuming}
                  />
                ) : null}
                <RoundButton
                  icon="square.and.pencil"
                  title={m(msg("Ask anything"))}
                  onPress={() => {
                    recordNitroClientViewGesture();
                    pendingOrbActionRef.current = "focus";
                    setSummonedKey(composerKey);
                  }}
                  filled
                  enabled={editable}
                />
              </View>
            </ComposerSurface>
            {dictationDockMode.kind === "trigger" ? (
              <DictationOrbTrigger
                mode={dictationDockMode}
                metrics={dictationMetrics}
                rawAudio={acceptsAudio && rawAudioEnabled === true}
                onStart={() => void startVoiceInput()}
                onOpenSettings={openVoiceSettings}
              />
            ) : null}
          </View>
        </View>
      </>
    );
    return (
      <DockedComposerBelowChromeContext value={belowCardChromeHeight}>
        <RequestDockTray
          opaque={opaqueTray}
          outerRef={registerComposerRef}
          outerLayout={outerLayout}
          innerLayout={innerLayout}
        >
          {orbBody}
        </RequestDockTray>
      </DockedComposerBelowChromeContext>
    );
  }

  const composerBody = (
    <>
      <ComposerCommandMenu
        threadRef={props.threadRef}
        draftKey={draftKey}
        trigger={
          editable && (!isFullscreen || (fullscreenCommandMenuMaxHeight ?? 0) >= 48)
            ? trigger
            : null
        }
        maxListHeight={fullscreenCommandMenuMaxHeight}
        atPromptStart={trigger !== null && isTriggerAtPromptStart(draft, trigger)}
        expandsSkillText={trigger?.kind === "skill" && draft[trigger.rangeStart] === ":"}
        hasThread={props.run !== undefined}
        picks={picks}
        local={local}
        project={project}
        cwd={cwd}
        onEdit={menuEdit}
        onSettle={menuSettle}
        onExpandSkill={menuExpandSkill}
        onAddSecret={canAddSecret ? addSecret : null}
      />
      {isFullscreen ? null : props.accessory}
      {props.run?.userInput ? (
        <PendingUserInputCard
          key={props.run.userInput.requestId}
          threadRef={props.threadRef}
          request={props.run.userInput}
          canOperate={canOperate}
          onStop={onStop}
          composerShowsStop={showStop}
          collapsed={props.userInputCollapsed}
          onCollapsedChange={props.onUserInputCollapsedChange}
        />
      ) : null}
      <View
        ref={composerChromeRef}
        layout={isFullscreen ? COMPOSER_CHROME_FULLSCREEN_LAYOUT : COMPOSER_CHROME_WRAPPER_LAYOUT}
      >
        {queuedEdit === null ? null : (
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingLeft: 16,
              paddingRight: 8,
            }}
          >
            <Icon name="pencil" size={12} color={theme.muted} />
            <Text
              fontSize={12}
              color={theme.muted}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flex: 1 }}
            >
              {m(msg("Editing queued message"))}
            </Text>
            <Pressable
              onPress={() => {
                if (savingEdit) return;
                dictation.cancel();
                endQueuedRunEdit(props.threadRef);
              }}
              layout={{ height: 36, justifyContent: "center", paddingLeft: 8, paddingRight: 8 }}
            >
              <Text
                fontSize={15}
                fontWeight="medium"
                color={savingEdit ? theme.muted : theme.primaryText}
              >
                {m(msg("Cancel"))}
              </Text>
            </Pressable>
          </View>
        )}
        {advisory ? (
          <Text
            fontSize={12}
            color={advisory.broken ? theme.danger : theme.foreground}
            layout={{ paddingLeft: 16, paddingRight: 16 }}
          >
            {advisory.message}
          </Text>
        ) : null}
        {modelUnavailable ? (
          <Pressable
            onPress={() => openModelPicker(props.threadRef)}
            layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 4, paddingBottom: 4 }}
          >
            <Text fontSize={13} fontWeight="medium" color={theme.primaryText}>
              {m(msg("Model unavailable. Open model settings."))}
            </Text>
          </Pressable>
        ) : null}
        {freshSession && local.offersFreshSession && queuedEdit === null && !redirectsApproval ? (
          <ComposerNotice
            icon="arrow.clockwise"
            text={m(
              msg(
                "Your next message starts a fresh session. The agent won't see earlier messages in this thread.",
              ),
            )}
            onDismiss={() => setFreshSessionPending(composerKey, false)}
          />
        ) : null}
        {local.startsAsCaptain ? (
          <ComposerNotice
            icon="square.stack.3d.up"
            text={m(
              msg(
                "This thread starts as a captain. It runs other threads for you and messages you when it matters.",
              ),
            )}
            onDismiss={() => updateNewChat({ captain: false })}
          />
        ) : null}
        {usageOpenedAt === null ? null : (
          <ComposerUsageLimits
            threadRef={props.threadRef}
            openedAt={usageOpenedAt}
            maxHeight={
              fullscreenHeight !== undefined
                ? Math.max(80, Math.min(280, fullscreenHeight - 120))
                : 280
            }
            onClose={() => setUsageOpenedAt(null)}
          />
        )}
        <ComposerFeedback composerKey={composerKey} />
        <TandemListenPreviewBar
          state={tandemListenState}
          busy={tandemListenBusy}
          onStopAndSend={() => void handleStopTandemListen(true)}
          onStopToDraft={() => void handleStopTandemListen(false)}
          onCancel={() => void handleCancelTandemListen()}
        />
        {dictation.state.error !== null ? (
          dictation.state.errorCode === "no-speech" ? (
            <ComposerNotice icon="mic" text={dictation.state.error} />
          ) : (
            <ComposerNotice
              icon="exclamationmark.circle"
              text={dictation.state.error}
              tone="danger"
              onDismiss={dictation.cancel}
            />
          )
        ) : message === null ? null : (
          <Text
            fontSize={13}
            color={theme.danger}
            numberOfLines={3}
            layout={{ paddingLeft: 16, paddingRight: 16 }}
          >
            {message}
          </Text>
        )}
        <View
          layout={{
            position: "relative",
            ...(isFullscreen
              ? { flex: 1, minHeight: 0 }
              : {
                  minHeight:
                    dictationDockMode.kind === "trigger"
                      ? dictationMetrics.triggerHeight
                      : isReplacingComposer
                        ? dictationMetrics.morphedHeight
                        : undefined,
                  justifyContent: "flex-end",
                }),
          }}
        >
          <SpringMorphView
            animateMorph={false}
            accessibilityHidden={isReplacingComposer}
            isUserInteractionEnabled={!isReplacingComposer}
            style={isReplacingComposer ? { opacity: 0 } : undefined}
            layout={{
              ...(isFullscreen ? { flex: 1, minHeight: 0 } : {}),
              marginRight: composerReserveRight,
              marginBottom: isDockedBelowDraft
                ? dictationMetrics.morphedHeight + 8
                : fullscreenDictationReserve,
            }}
          >
            <ComposerSurface radius={pillRadius} fill={isFullscreen}>
              {showAttachmentStrip ? (
                <View
                  layout={{ paddingLeft: 14, paddingRight: 14, paddingTop: 12, paddingBottom: 2 }}
                >
                  <AttachmentStrip
                    environmentId={environmentId}
                    attachments={attachments}
                    queued={keptAttachments}
                    enabled={editable}
                    onRemove={(id) => removeDraftAttachment(draftKey, environmentId, id)}
                    onRemoveQueued={(id) => {
                      removeQueuedRunEditAttachment(props.threadRef, id);
                      // The native editor holds its own text, so it takes the draft without that chip.
                      const text = readComposerDraft(draftKey).text;
                      if (text !== draftRef.current) replaceDraft(text);
                    }}
                    onPreview={(id) => {
                      if (editable) void previewDraftAttachments(attachments, id);
                    }}
                    onPreviewQueued={(attachment) => {
                      if (editable) openAttachment(navigation, props.threadRef, attachment);
                    }}
                  />
                </View>
              ) : null}
              <View ref={pillRow} layout={pillContainerLayout}>
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: isFullscreen ? "stretch" : "flex-end",
                    gap: 2,
                    ...(isFullscreen ? { flex: 1 } : {}),
                  }}
                >
                  {expanded ? null : attachButton}
                  <View layout={textLayout}>
                    <ComposerEditor
                      placeholder={offeredPromptSuggestion ?? placeholder}
                      placeholderHint={
                        offeredPromptSuggestion === null ? undefined : suggestionHint
                      }
                      textColor={theme.foreground}
                      placeholderColor={theme.secondary}
                      fontSize={fontSize}
                      font={uiFonts.regular}
                      lineHeight={lineHeight}
                      contentInsetVertical={textInset}
                      editable={editable}
                      scrollEnabled={editorScrolls}
                      enterBehavior={composerEnterBehavior}
                      submitTitle={presentation.label}
                      alternateSubmitTitle={
                        presentation.alternate === null
                          ? presentation.label
                          : m(FOLLOW_UP_ACTION_LABEL[presentation.alternate])
                      }
                      textPasteThresholdBytes={PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES}
                      maxInputChars={PROVIDER_SEND_TURN_MAX_INPUT_CHARS}
                      onFocusChange={(nextFocused) => {
                        if (nextFocused) recordNitroClientViewGesture();
                        setFocused(nextFocused);
                        props.onFocusChange?.(nextFocused);
                        if (
                          !nextFocused &&
                          draftRef.current.trim().length === 0 &&
                          attachments.length === 0 &&
                          keptAttachments.length === 0 &&
                          queuedEdit === null &&
                          !recording &&
                          !transcribing
                        ) {
                          setSummonedKey(null);
                        }
                      }}
                      onAttach={(handle) => {
                        editor.current = handle;
                        const text = draftRef.current;
                        handle.setDocument(
                          {
                            text,
                            selectionStart: selection.current?.start ?? text.length,
                            selectionEnd: selection.current?.end ?? text.length,
                          },
                          chipsFor(text),
                        );
                        if (pendingOrbActionRef.current === "focus") {
                          pendingOrbActionRef.current = null;
                          handle.focus();
                        }
                        return () => {
                          if (editor.current === handle) editor.current = null;
                          setFocused(false);
                          props.onFocusChange?.(false);
                        };
                      }}
                      onChange={(state) => {
                        recordNitroClientViewGesture();
                        // Mobile has no Tab key; a leading space has no other use in an empty draft.
                        if (
                          offeredPromptSuggestion !== null &&
                          (state.text === " " || state.text === "\u3000")
                        ) {
                          const end = offeredPromptSuggestion.length;
                          replaceDraft(offeredPromptSuggestion);
                          // UIKit places its caret after the typed space once this edit returns.
                          requestAnimationFrame(() => editor.current?.setSelection(end, end));
                          return;
                        }
                        const previous = draftRef.current;
                        draftRef.current = state.text;
                        setDraft(state.text);
                        setComposerDraftText(draftKey, state.text);
                        props.onEdit?.();
                        track(state.text, { start: state.selectionStart, end: state.selectionEnd });
                        editor.current?.setChips(state.text, chipsFor(state.text));
                        offerToSecurePastedKeys(previous, state.text);
                      }}
                      onSelectionChange={(state) =>
                        track(state.text, { start: state.selectionStart, end: state.selectionEnd })
                      }
                      onSubmit={(alternate) =>
                        void (dictating ? sendDictation : send)(
                          alternate && presentation.alternate !== null
                            ? presentation.alternate
                            : undefined,
                        )
                      }
                      onPasteImages={(fileURLs, loading, providerFailed) => {
                        recordNitroClientViewGesture();
                        if (
                          (editable || dictation.sendQueued) &&
                          (fileURLs.length > 0 || providerFailed)
                        ) {
                          void addPastedImages({
                            key: draftKey,
                            environmentId,
                            existingCount: keptAttachments.length,
                            fileURLs,
                            providerFailed,
                            onFailure: () => globalVoiceSession.cancelPendingSend(composerKey),
                          });
                        }
                        loadingPasteRef.current = loading;
                        setLoadingPaste(loading);
                      }}
                      onPasteText={(text, state) => {
                        recordNitroClientViewGesture();
                        void pasteText(text, state);
                      }}
                      onChipPress={openChip}
                      onContentSizeChange={(width, height, viewWidth) => {
                        setTextSize((size) =>
                          nextComposerTextSize(
                            size,
                            { width, height, viewWidth },
                            draftRef.current || (offeredPromptSuggestion ?? ""),
                            {
                              lineHeight,
                              minMeasurableWidth,
                            },
                            forceExpandedRef.current,
                          ),
                        );
                      }}
                      layout={EDITOR_FILL_LAYOUT}
                    />
                  </View>
                  {expanded ? null : (
                    <>
                      {attachments.length > 0 && !showAttachmentStrip ? (
                        <CompactAttachments
                          attachments={attachments}
                          environmentId={environmentId}
                          limit={splitExpanded ? 3 : 1}
                          {...(editable
                            ? {
                                onRemove: (id) =>
                                  removeDraftAttachment(draftKey, environmentId, id),
                              }
                            : {})}
                          onPreview={(id) => {
                            if (editable) void previewDraftAttachments(attachments, id);
                          }}
                        />
                      ) : null}
                      {trailingControls}
                    </>
                  )}
                </View>
                {expanded ? (
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                    {attachButton}
                    {trailingControls}
                  </View>
                ) : null}
                {editable && expanded ? (
                  <Pressable
                    onPress={toggleFullscreen}
                    accessibilityTitle={
                      isFullscreen
                        ? m(msg("Exit full-screen composer"))
                        : m(msg("Expand composer to full screen"))
                    }
                    layout={{
                      position: "absolute",
                      top: rowPaddingVertical,
                      right: rowPadding + 2,
                      width: 44,
                      height: 44,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <Icon
                      name={
                        isFullscreen
                          ? "arrow.down.right.and.arrow.up.left"
                          : "arrow.up.left.and.arrow.down.right"
                      }
                      size={15}
                      color={theme.secondary}
                    />
                  </Pressable>
                ) : null}
              </View>
            </ComposerSurface>
          </SpringMorphView>
          {dictationDockMode.kind !== "hidden" ? (
            <DictationMorphDock
              mode={dictationDockMode}
              metrics={dictationMetrics}
              rowWidth={effectiveRowWidth}
              getLevels={dictation.getLevels}
              subscribeLevels={dictation.subscribeLevels}
              elapsedSeconds={dictation.elapsedSeconds}
              statusLabel={voiceStatusLabel}
              rawAudio={acceptsAudio && rawAudioEnabled === true}
              sendPresentation={presentation}
              onStart={() => void startVoiceInput()}
              onStop={dictation.stop}
              onCancel={dictation.cancel}
              onSend={sendDictation}
              onSkipPostProcessing={dictation.skipPostProcessing}
              onOpenSettings={openVoiceSettings}
            />
          ) : null}
        </View>
        {operateDenied ? (
          <Text fontSize={12} color={theme.muted} layout={{ paddingLeft: 16, paddingRight: 16 }}>
            {m(msg("This connection cannot control this task. You can still edit your draft."))}
          </Text>
        ) : null}
      </View>
    </>
  );

  return (
    <DockedComposerBelowChromeContext value={belowCardChromeHeight}>
      <RequestDockTray
        opaque={opaqueTray}
        outerRef={registerComposerRef}
        outerLayout={outerLayout}
        innerLayout={innerLayout}
      >
        {composerBody}
      </RequestDockTray>
    </DockedComposerBelowChromeContext>
  );
});
