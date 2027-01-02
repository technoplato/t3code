import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import type { ComposerTextPaste } from "../../native/T3ComposerEditor.types";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { isSkillReloadCommand } from "@t3tools/client-runtime/providerSkills";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { environmentFileUploadLimit } from "@t3tools/client-runtime/state/attachments";
import { pastedTextDisposition, replaceTextSelection } from "@t3tools/client-runtime/text-paste";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import type { ServerConfig as T3ServerConfig } from "@t3tools/contracts/server";
import {
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  isUsageLimitsCommand,
} from "@t3tools/shared/usageLimits";
import { isForkComposerCommand } from "@t3tools/shared/composerTrigger";
import { hasAssistantCitation } from "@t3tools/shared/assistantCitations";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import type { ComponentProps, ReactNode } from "react";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Keyboard, Linking, Platform, Pressable, useWindowDimensions, View } from "react-native";
import {
  resolveDictationDockMode,
  resolveMobileDictationDockMetrics,
} from "@t3tools/client-runtime/voice-input";
import {
  resolveMobileCollapsedComposerInlineLayout,
  resolveMobileFullscreenComposerHeight,
  shouldHideMobileComposerUntilNeeded,
} from "@t3tools/client-runtime/composer-scaling";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import { composerImageGallery } from "../../lib/composerImageGallery";
import { filePreviewGallery } from "../../lib/filePreviewGallery";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
  composerAttachmentUploadsAtom,
} from "../../state/composer-attachment-uploads";
import { usePreparedConnection } from "../../state/session";
import Animated, {
  type AnimatedRef,
  FadeIn,
  FadeOut,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
} from "react-native-reanimated";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  type ComposerDraftInsertion,
  captureComposerDraftInsertion,
  insertComposerDraftText,
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  setComposerDraftText,
  composerContextImportsAtom,
  getComposerDraftAfterSelection,
  useComposerDraft,
  useComposerDraftResetGeneration,
  waitForComposerContextImport,
} from "../../state/use-composer-drafts";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getQueuedRunEdit,
  keptQueuedEditAttachments,
  type QueuedRunEdit,
} from "../../state/queued-run-edit";
import type { ComposerDocumentAttachment } from "../../lib/composerContext";
import { useProject, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useMentionableEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentScopeDenied } from "../../state/session";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { HoverEffect } from "../../components/ui/HoverEffect";
import {
  COMPACT_COMPOSER_ATTACHMENT_BOTTOM,
  COMPACT_COMPOSER_EXPANDED_BOTTOM,
} from "./compactEditorInsets";
import {
  type HardwareKeyboardCommand,
  useHardwareKeyboardCommand,
} from "../keyboard/hardwareKeyboardCommands";
import { ComposerAttachmentButton } from "./ComposerAttachmentButton";
import { ComposerAddSecretSheet } from "./ComposerAddSecretSheet";
import { useSecurePastedKeys } from "./useSecurePastedKeys";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { ComposerEditor, type ComposerEditorHandle } from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  COMPOSER_TRANSITION_DURATION_MS,
  ComposerSurface,
  useComposerChrome,
  useCompactComposerEditor,
} from "../../components/ComposerSurface";
import { fileRoutePathSegments } from "../files/filePath";
import { ComposerActionButton, ComposerInlineControl } from "../../components/ComposerToolbar";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { ComposerModelControl } from "../../components/ComposerModelControl";
import {
  composerStripAttachments,
  type DraftComposerFileAttachment,
  type ComposerMediaSource,
} from "../../lib/composerImages";
import { composerAttachmentUploadKey } from "../../lib/composerAttachmentUploadQueue";
import {
  buildModelOptions,
  findSelectedModel,
  isModelSelectionUnavailable,
  serverConfigForCwd,
} from "../../lib/modelOptions";
import { useComposerTextMetrics } from "../settings/appearance/useScaledTextRole";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { Menu } from "../../components/ui/Menu";
import {
  composerRunsDraftLocally,
  FORK_UNAVAILABLE,
  type ActiveTurnComposerAction,
  type ForkLatest,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type { FollowUpBehavior } from "../../lib/followUpBehavior";
import {
  resolveComposerSendPresentation,
  type ComposerSendPresentation,
} from "./composerSendPresentation";
import { useSubmitAfterNativeImages } from "./useSubmitAfterNativeImages";
import { ComposerCommandPopover } from "./ComposerCommandPopover";
import { ComposerPopoverAnchor } from "./ComposerPopoverAnchor";
import { ComposerQueuedEditAttachments } from "./ComposerQueuedEdit";
import { watchShownPage } from "./threadForkNavigation";
import { useComposerCommandMenu } from "./use-composer-command-menu";
import type { ComposerEnvironmentCandidate } from "@t3tools/client-runtime/composerThreadItems";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { ComposerDictationError } from "../voice-input/ComposerDictationControl";
import { DictationMorphDock, DictationOrbTrigger } from "../voice-input/DictationMorphDock";
import {
  ComposerTandemListenButton,
  TandemListenPreviewCard,
} from "../voice-input/TandemListenControls";
import {
  extractStoppedTandemDraftForThread,
  markTandemStopDraftConsumed,
  mergeTandemTranscriptIntoDraft,
} from "@t3tools/client-runtime/tandem-listen";
import { getCurrentMobileClientId } from "../../connection/background-activity";
import { tandemListenEnvironment, useTandemListenState } from "../../state/tandemListen";
import { IS_RUNNING_ON_VISION } from "../../native/vision";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { rawAudioChoiceAtom } from "../voice-input/VoiceInputProvider";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { attachVoiceRecording } from "../voice-input/rawAudio";
import { hasEnvironmentVoiceCapture } from "../voice-input/voiceDestination";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import type { ExistingThreadSettingsRouteParams } from "./ThreadSettingsSheet";
import { perfProbe } from "../development/perf-probe-hooks";
import {
  useThreadSettingsSheetPresentation,
  type NavigationWithFinishTransitioning,
} from "./use-thread-settings-sheet-presentation";

export const COMPOSER_COLLAPSED_CHROME = 68;
export const THREAD_COMPOSER_BOTTOM_GUTTER = COMPOSER_BOTTOM_GUTTER;

const NO_MACHINES: ReadonlyArray<ComposerEnvironmentCandidate> = [];

export interface ThreadComposerProps {
  readonly isDraft?: boolean;
  readonly canOperateThread: boolean;
  readonly placeholder: string;
  /** The provider's predicted next prompt; a space typed into the empty composer inserts it. */
  readonly promptSuggestion?: string | null;
  readonly contentMaxWidth?: number;
  readonly draftControls?: ReactNode;
  readonly commandMenuStyle?: ComponentProps<typeof Animated.View>["style"];
  readonly bottomInset?: number;
  /** The editor row, and its height on the UI thread, which leads the row's layout while it animates. */
  readonly rowRef?: AnimatedRef<Animated.View>;
  readonly rowHeight?: SharedValue<number | null>;
  readonly connectionState: RemoteClientConnectionState;
  readonly environmentLabel: string | null;
  readonly selectedThread: EnvironmentThreadShell;
  readonly reportedModelSelection?: ModelSelection | null;
  readonly hasCompactableConversation: boolean;
  /** Set while the next send compacts the thread first. */
  readonly compactBeforeSend?: {
    readonly tokens: number;
    readonly keepFullHistory: boolean;
    readonly toggleKeepFullHistory: () => void;
  } | null;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  readonly onFreshSession?: () => void;
  /** Makes this thread or draft a captain; absent where `/captain` is unavailable. */
  readonly onBecomeCaptain?: (() => void) | undefined;
  readonly onForkLatest?: ForkLatest | undefined;
  readonly offersSideChat?: boolean;
  readonly serverConfig: T3ServerConfig | null;
  readonly queueCount: number;
  readonly activeThreadBusy: boolean;
  /** Sending declines a pending approval and redirects the agent, so `/side` is plain text. */
  readonly redirectsApproval: boolean;
  readonly canStopThread: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectCwd: string | null;
  readonly sendBlockedReason?: string | null;
  readonly interactionLocked?: boolean;
  readonly draftKey?: string;
  readonly queuedEdit?: {
    readonly edit: QueuedRunEdit;
    readonly saving: boolean;
    readonly onRemoveExistingAttachment: (attachmentId: string) => void;
  } | null;
  readonly followUpBehavior: FollowUpBehavior;
  readonly canSteerActiveTurn: boolean;
  readonly hidden: boolean;
  readonly editorRef?: RefObject<ComposerEditorHandle | null>;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickDraftFiles: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<boolean>;
  readonly onNativePasteText: (paste: ComposerTextPaste) => Promise<boolean>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  /** Present while the thread's queue is held. */
  readonly onResumeQueue: (() => Promise<void>) | null;
  /** `stillSendable` reports whether the draft is unchanged after any wait before sending. */
  readonly onSendMessage: (
    followUp?: ActiveTurnComposerAction,
    stillSendable?: () => boolean,
  ) => Promise<MessageId | null>;
  readonly onShowUsageLimits: (report: UsageLimitsReport | null) => void;
  readonly canSwitchProvider: boolean;
  readonly hasThreadMessages?: boolean;
  readonly summoned?: boolean;
  readonly onSummonedChange?: (summoned: boolean) => void;
  readonly isFullscreen?: boolean;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
  readonly fullscreenAvailableHeight?: number;
  /** True when rendered inside ThreadDetailScreen's solid opaque docked request tray. */
  readonly dockedInOpaqueTray?: boolean;
  /** True when a docked pending request sits above the composer (prevents auto-hiding as an orb). */
  readonly hasDockedRequest?: boolean;
  readonly onHeightChange?: (height: number) => void;
  readonly onEditorFocusChange?: (focused: boolean) => void;
}

const COMPOSER_ATTACHMENT_ENTERING =
  Platform.OS === "android"
    ? FadeIn.duration(160)
    : FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS).duration(160).reduceMotion(ReduceMotion.System);

const FOLLOW_UP_ACTION_LABEL = {
  queue: msg({ context: "verb, send after the current turn" })`Queue`,
  steer: msg("Steer now"),
  restart: msg("Restart turn"),
} as const;

const FOLLOW_UP_ACTION_SUBTITLE = {
  queue: msg("Run after the current turn"),
  steer: msg("Interrupt what the agent is doing"),
  restart: msg("Start the turn over with this message"),
} as const;

function SendActionButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly presentation: ComposerSendPresentation;
  readonly disabled: boolean;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
}) {
  const { presentation } = props;
  const gt = useGT();
  const m = useMessages();
  const button = (
    <ComposerActionButton
      accessibilityLabel={props.accessibilityLabel}
      size={props.size}
      icon={presentation.icon}
      variant="primary"
      disabled={props.disabled}
      onPress={() => props.onSend()}
    />
  );
  if (!presentation.offersFollowUpChoice || presentation.action === null || props.disabled) {
    return button;
  }
  const actions = [presentation.action, presentation.alternate].filter(
    (action): action is ActiveTurnComposerAction => action !== null,
  );
  return (
    <Menu
      accessibilityLabel={gt`Choose how to send this message`}
      shouldOpenOnLongPress
      actions={actions.map((action) => ({
        id: action,
        title: m(FOLLOW_UP_ACTION_LABEL[action]),
        subtitle: m(FOLLOW_UP_ACTION_SUBTITLE[action]),
        state: action === presentation.action ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) =>
        props.onSend(nativeEvent.event as ActiveTurnComposerAction)
      }
    >
      {button}
    </Menu>
  );
}

export const ThreadComposer = function ThreadComposer(props: ThreadComposerProps) {
  const gt = useGT();
  const messages = useMessages();
  const project = useProject(scopeProjectRef(props.environmentId, props.selectedThread.projectId));
  const projects = useProjects();
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const composerPanel = materialTheme["--color-composer-panel"];
  const navigation = useNavigation();
  const uniwindTheme = useUniwindTheme();
  const foregroundColor = uniwindTheme["--color-foreground"];
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const composerMetrics = useComposerTextMetrics();
  const bodyText = { fontSize: composerMetrics.fontSize, lineHeight: composerMetrics.lineHeight };
  const fallbackInputRef = useRef<ComposerEditorHandle>(null);
  const inputRef = props.editorRef ?? fallbackInputRef;
  const pendingOrbFocusRef = useRef(false);
  const { rowRef, rowHeight } = props;
  const acceptedSuggestionRef = useRef<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const settingsRoutePresentedRef = useRef(false);
  const settingsSheetPresentation = useThreadSettingsSheetPresentation({
    editorRef: inputRef,
    onPresent: () => {
      if (settingsRoutePresentedRef.current) return;
      settingsRoutePresentedRef.current = true;
      // The draft composer edits the new-task flow, which owns its own settings route.
      navigation.dispatch(
        props.isDraft
          ? StackActions.push("NewTaskThreadSettings")
          : StackActions.push("ThreadSettingsSheet", {
              environmentId: props.environmentId,
              threadId: props.selectedThread.id,
              draftKey: composerDraftKey,
            } satisfies ExistingThreadSettingsRouteParams),
      );
    },
  });
  const disposeSettingsSheetPresentation = useEffectEvent(settingsSheetPresentation.dispose);
  const wasExpandedBeforePreviewRef = useRef(false);
  const inFlightThreadIdsRef = useRef(new Set<string>());

  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const [previewVideo, setPreviewVideo] = useState<VideoPreviewSource | null>(null);
  const composerOwnerKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const composerDraftKey = props.draftKey ?? composerOwnerKey;
  const readResetGeneration = useComposerDraftResetGeneration(composerDraftKey);
  const {
    text: draftMessage,
    attachments: draftAttachments,
    context: draftContext,
  } = useComposerDraft(composerDraftKey);
  const queuedEdit = props.queuedEdit ?? null;
  const ownsActiveDraft = () =>
    props.isDraft || getQueuedRunEdit(composerOwnerKey)?.runId === queuedEdit?.edit.runId;
  const queuedEditAttachments =
    queuedEdit === null ? [] : keptQueuedEditAttachments(queuedEdit.edit, draftContext);
  const hasContent =
    draftMessage.trim().length > 0 ||
    draftAttachments.length > 0 ||
    queuedEditAttachments.length > 0;
  const showStopAction = !hasContent && props.canStopThread && queuedEdit === null;
  const onResumeQueue = props.onResumeQueue;
  const [resumingQueue, setResumingQueue] = useState(false);
  const showResumeAction =
    !hasContent && !showStopAction && queuedEdit === null && onResumeQueue !== null;
  const handleResumeQueue = async () => {
    if (resumingQueue || onResumeQueue === null) return;
    setResumingQueue(true);
    await onResumeQueue();
    setResumingQueue(false);
  };

  const operateDenied = useEnvironmentScopeDenied(
    props.environmentId,
    AuthOrchestrationOperateScope,
  );
  const preparedConnectionOption = usePreparedConnection(props.environmentId);
  const preparedConnection =
    preparedConnectionOption._tag === "Some" ? preparedConnectionOption.value : null;
  const uploadLimit = environmentFileUploadLimit(props.serverConfig, preparedConnection);
  const uploadStates = useAtomValue(composerAttachmentUploadsAtom);
  const stripAttachments = composerStripAttachments(
    draftAttachments,
    (attachment) => uploadStates[composerAttachmentUploadKey(props.environmentId, attachment.id)],
  );
  const attachmentsUploading =
    props.connectionState === "connected" &&
    composerAttachmentsStillUploading({
      environmentId: props.environmentId,
      attachments: draftAttachments,
      serverConfig: props.serverConfig,
      connection: preparedConnection,
      states: uploadStates,
    });
  const currentModelSelection = props.selectedThread.modelSelection;
  const workspaceConfig = serverConfigForCwd(props.serverConfig, props.projectCwd);
  const modelUnavailable =
    props.connectionState === "connected" &&
    isModelSelectionUnavailable(
      workspaceConfig,
      currentModelSelection,
      props.selectedThread.projectId,
    );
  const selectedProviderStatus =
    workspaceConfig?.providers.find((p) => p.instanceId === currentModelSelection.instanceId) ??
    null;
  const openDraftDocument = (attachment: ComposerDocumentAttachment) => {
    Keyboard.dismiss();
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      threadId: String(props.selectedThread.id),
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: String(attachment.sizeBytes),
      draftKey: composerDraftKey,
    });
  };
  const { onSendMessage, onChangeDraftMessage, onShowUsageLimits } = props;
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered =
    queuedEdit === null &&
    selectedProviderStatus !== null &&
    hasProviderUsageLimits(
      selectedProviderStatus.driver,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
    );
  const handlesFork = queuedEdit === null && !props.redirectsApproval;
  const draftRunsLocally = composerRunsDraftLocally({
    text: draftMessage,
    holdsOnlyText: draftAttachments.length === 0,
    // A redirect's text answers its approval, so `/side` there is that text.
    sideChat: !props.redirectsApproval,
    usageLimits: usageLimitsOffered,
    codexFeedback: selectedProviderStatus?.driver === "codex",
    fork: handlesFork && draftContext === undefined,
    freshSession: props.onFreshSession !== undefined && draftContext === undefined,
    captain: props.onBecomeCaptain !== undefined && draftContext === undefined,
  });
  const sendPresentation = resolveComposerSendPresentation(
    {
      editingQueuedMessage: queuedEdit !== null,
      running: props.activeThreadBusy && !draftRunsLocally,
      canSteer: props.canSteerActiveTurn,
      followUpBehavior: props.followUpBehavior,
      deliveryDeferred:
        !draftRunsLocally &&
        (props.connectionState !== "connected" || props.queueCount > 0 || attachmentsUploading),
    },
    messages,
  );
  const sendLabel = sendPresentation.label;
  const openUsageLimits = useCallback(() => {
    const report = collectProviderUsageLimits(
      currentModelSelection.instanceId,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
      Date.now(),
      currentModelSelection.model,
    );
    onShowUsageLimits(report);
    if (!report) {
      Dialog.alert(
        gt`Usage limits unavailable`,
        gt`This provider does not currently report limits.`,
      );
    }
    return report !== null;
  }, [currentModelSelection, props.serverConfig, onShowUsageLimits, gt]);

  const mentionableEnvironments = useMentionableEnvironments();
  // Mentions name any model for the agent, so they aren't limited to models this thread can switch to.
  const mentionModelOptions = buildModelOptions(
    props.serverConfig,
    currentModelSelection,
    undefined,
    props.selectedThread.projectId,
  );
  const supportsPastedSecretFiles = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.pastedSecretFiles === true,
  );
  const mayStorePastedSecret = useAtomValue(
    serverEnvironment.storePastedSecret.permissionAtom(props.environmentId),
  );
  const canAddSecret = props.canOperateThread && mayStorePastedSecret && supportsPastedSecretFiles;
  const offerToSecurePastedKeys = useSecurePastedKeys({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
    draftKey: composerDraftKey,
    canStore: canAddSecret,
    canFill: props.canOperateThread,
  });
  const [addingSecret, setAddingSecret] = useState<{
    readonly target: ComposerDraftInsertion;
    readonly takenNames: readonly string[];
  } | null>(null);
  // A caret, never a selection: edits made while the sheet is open must not be replaced.
  const openAddSecret = (target: ComposerDraftInsertion) =>
    setAddingSecret({
      target: { ...target, end: target.start },
      takenNames: pastedSecretReferenceFiles(target.text).map((ref) => ref.name),
    });
  const insertSecretReference = (reference: string) => {
    const target = addingSecret?.target;
    if (!target) return;
    const prefix = leadingBoundary(target.text, target.start);
    insertComposerDraftText(composerDraftKey, `${prefix}${reference} `, target);
  };
  const composerMenu = useComposerCommandMenu({
    projects,
    draftMessage: draftMessage,
    ownerKey: composerDraftKey,
    environmentId: props.environmentId,
    threadShells: useVisibleThreadShells(draftMessage.includes("@")),
    environments: offersLinkedEnvironments(props.serverConfig)
      ? mentionableEnvironments
      : NO_MACHINES,
    linkedEnvironments: useLinkedEnvironments(props.environmentId),
    currentThreadId: props.selectedThread.id,
    projectCwd: props.projectCwd,
    pullRequestProjectId: props.serverConfig ? (project?.id ?? null) : null,
    pullRequestRepository: project?.repositoryIdentity?.displayName ?? null,
    threadPullRequests: props.selectedThread.pullRequests,
    selectedProviderStatus,
    hasThread: !props.isDraft,
    hasCompactableConversation: props.hasCompactableConversation,
    onChangeDraftMessage: props.onChangeDraftMessage,
    offersUsageLimits: usageLimitsOffered,
    onUsageLimits:
      usageLimitsOffered && draftAttachments.length === 0 ? openUsageLimits : undefined,
    onOpenModelPicker: settingsSheetPresentation.open,
    onOpenWrapped: () => (navigation as { navigate: (name: string) => void }).navigate("Wrapped"),
    modelOptions: mentionModelOptions,
    modelProviders: props.serverConfig?.providers,
    ...(props.onFreshSession === undefined ? {} : { onFreshSession: props.onFreshSession }),
    onBecomeCaptain: props.onBecomeCaptain,
    onForkLatest: props.onForkLatest,
    offersSideChat: props.offersSideChat === true,
    ...(canAddSecret ? { onAddSecret: openAddSecret } : {}),
  });
  const lockedProviderInstanceId = props.canSwitchProvider
    ? undefined
    : currentModelSelection.instanceId;
  const modelOptions = buildModelOptions(
    workspaceConfig,
    currentModelSelection,
    lockedProviderInstanceId,
    props.selectedThread.projectId,
  );
  const rawAudioEnabled = useAtomValue(rawAudioChoiceAtom);
  const showingAudioHint = useRef(false);
  const closeInspectorSheet = use(InspectorSheetContext);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const maxAudioBytes =
    props.serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes;
  const acceptsAudio =
    hasEnvironmentVoiceCapture &&
    maxAudioBytes !== undefined &&
    findSelectedModel(selectedProviderStatus ?? undefined, currentModelSelection.model)
      ?.supportsAudioInput === true;
  const composerLocked = props.interactionLocked === true || queuedEdit?.saving === true;
  const voiceInput = useVoiceInputController({
    disabled: composerLocked,
    ownerKey: composerDraftKey,
    recordingHandler:
      acceptsAudio && rawAudioEnabled
        ? (uri, { signal, durationMillis }) =>
            attachVoiceRecording({
              driver: selectedProviderStatus?.driver,
              selectableModels: modelOptions
                .filter((option) => !option.isHidden)
                .map((option) => ({
                  driver: option.providerDriver,
                  supportsAudioInput: option.supportsAudioInput,
                })),
              capabilities: props.serverConfig?.environment.capabilities,
              durationMillis,
              draftKey: composerDraftKey,
              uri,
              signal,
              maxBytes: maxAudioBytes,
              readExistingCount: () => {
                if (!queuedEdit) return 0;
                const edit = getQueuedRunEdit(composerOwnerKey);
                if (edit?.runId !== queuedEdit.edit.runId) return null;
                return keptQueuedEditAttachments(
                  edit,
                  getComposerDraftSnapshot(composerDraftKey).context,
                ).length;
              },
            })
        : null,
    label: props.selectedThread.title || gt`Untitled thread`,
    readDraftMessage: () => getComposerDraftSnapshot(composerDraftKey).text,
    waitForDraft: (signal) => waitForComposerContextImport(composerDraftKey, signal),
    readResetGeneration,
    selection: composerMenu.selection,
    readSelection: () => captureComposerDraftInsertion(composerDraftKey),
    hidden: props.hidden,
    onChangeDraftMessage: (text, selection) => {
      setComposerDraftText(composerDraftKey, text);
      rememberComposerDraftSelection(composerDraftKey, text, selection);
    },
    onChangeSelection: composerMenu.onSelectionChange,
  });
  const startVoiceInput = () => {
    if (showingAudioHint.current) return;
    if (!acceptsAudio || rawAudioEnabled !== undefined) return voiceInput.start();
    showingAudioHint.current = true;
    const dismiss = () => {
      showingAudioHint.current = false;
    };
    void savePreferences({ rawAudioEnabled: false });
    Dialog.alert(
      gt`Raw audio`,
      gt`This model accepts audio. You can turn on raw audio in Voice settings.`,
      [
        { text: gt`Cancel`, style: "cancel", onPress: dismiss },
        {
          text: gt`Voice settings`,
          onPress: () => {
            dismiss();
            const openVoice = () => navigation.navigate("SettingsVoice");
            if (closeInspectorSheet) closeInspectorSheet(openVoice);
            else openVoice();
          },
        },
        {
          text: gt`Start dictation`,
          onPress: () => {
            dismiss();
            voiceInput.start();
          },
        },
      ],
      { onDismiss: dismiss },
    );
  };
  const isEditorLocked = composerLocked || voiceInput.freezesEditor;
  const isSubmissionLocked = composerLocked || voiceInput.blocksSubmission;
  const voicePresentation = resolveVoiceComposerPresentation(
    voiceInput.state,
    messages,
    voiceInput.rawAudio,
  );
  const isRecordingDictation = voiceInput.state.phase === "recording";
  const showDictationLevel =
    isRecordingDictation ||
    voiceInput.state.phase === "transcribing" ||
    voiceInput.state.phase === "post-processing";
  // The spoken message is the content, so Send takes the slot an empty draft gives to Stop or Resume.
  const dictationOwnsSend = isRecordingDictation || voiceInput.sendPending;
  const isExpanded = isFocused || settingsSheetPresentation.keepsComposerExpanded;
  const offeredPromptSuggestion =
    draftMessage.length === 0 ? (props.promptSuggestion ?? null) : null;
  const editorPlaceholder = offeredPromptSuggestion ?? props.placeholder;
  const editorPlaceholderHint = offeredPromptSuggestion === null ? undefined : gt`Space to use`;
  const { usesLargeControls, paddingVertical: surfacePaddingVertical } = useComposerChrome();
  const showsCommandMenu =
    !isEditorLocked &&
    composerMenu.trigger !== null &&
    composerMenu.trigger !== undefined &&
    (composerMenu.items.length > 0 || composerMenu.trigger.kind === "pull-request");
  const dictationError =
    voiceInput.state.phase === "error" &&
    (!showsCommandMenu || voiceInput.state.errorCode !== "no-speech") ? (
      <ComposerDictationError
        floating={!showsCommandMenu}
        error={voiceInput.state.error}
        code={voiceInput.state.errorCode}
        onDismiss={voiceInput.cancel}
      />
    ) : null;
  const nativePasteSubmit = useSubmitAfterNativeImages({
    draftKey: composerDraftKey,
    readResetGeneration,
    blocked: voiceInput.blocksSubmission,
    onPasteImages: props.onNativePasteImages,
    onSubmit: (followUp) => {
      if (canSend) void handleSend(followUp);
    },
  });
  const { pendingImages: pendingNativeImageCount, pendingText: pendingPastedTextAttachmentCount } =
    nativePasteSubmit;
  const hasEditingAttachments =
    queuedEditAttachments.length > 0 || stripAttachments.length > 0 || pendingNativeImageCount > 0;
  const [attachmentStripHeight, setAttachmentStripHeight] = useState(64);
  const attachmentBlockReason = composerAttachmentUploadBlockReason(
    {
      environmentId: props.environmentId,
      attachments: draftAttachments,
      connected: props.connectionState === "connected",
      serverConfig: props.serverConfig,
      connection: preparedConnection,
      states: uploadStates,
    },
    messages,
  );
  const isFullscreen = props.isFullscreen === true && !props.hidden;
  const canEnterFullscreen =
    props.onFullscreenChange !== undefined && !isEditorLocked && !props.hidden;
  const showFullscreenToggle =
    props.onFullscreenChange !== undefined && !props.hidden && (isFullscreen || !isEditorLocked);
  const exitFullscreenBlockedByModal =
    addingSecret !== null ||
    previewVideo !== null ||
    previewFile !== null ||
    settingsSheetPresentation.keepsComposerExpanded;
  const toolbarBottomReserve = hasEditingAttachments
    ? attachmentStripHeight + COMPACT_COMPOSER_ATTACHMENT_BOTTOM
    : COMPACT_COMPOSER_EXPANDED_BOTTOM;
  const hasDraftForDictation =
    hasContent ||
    hasEditingAttachments ||
    queuedEdit !== null ||
    (voiceInput.isBusy && voiceInput.draftHadText);
  const dictationPosture = IS_RUNNING_ON_VISION ? "vision" : usesLargeControls ? "pad" : "phone";
  const contextImports = useAtomValue(composerContextImportsAtom);
  const sendBlockedReason =
    (queuedEdit?.saving === true ? gt`Saving…` : null) ??
    props.sendBlockedReason ??
    (pendingPastedTextAttachmentCount > 0 ? gt`Attaching pasted text` : null) ??
    attachmentBlockReason;
  // Dictation adds the content and lifts its own lock before the queued send runs.
  const canSendAfterDictation =
    (props.canOperateThread || props.connectionState !== "connected") &&
    !contextImports[composerDraftKey] &&
    props.interactionLocked !== true &&
    queuedEdit?.saving !== true &&
    sendBlockedReason === null &&
    !modelUnavailable;
  const canSend = canSendAfterDictation && hasContent && !isSubmissionLocked;
  const canTapSend = isRecordingDictation
    ? canSendAfterDictation && pendingNativeImageCount === 0 && !voiceInput.sendPending
    : canSend;
  const {
    state: tandemListenState,
    latestEvent: tandemListenEvent,
    autoSend: tandemListenAutoSend,
  } = useTandemListenState(props.environmentId, props.selectedThread.id);
  const startTandemListen = useAtomCommand(tandemListenEnvironment.start);
  const stopTandemListen = useAtomCommand(tandemListenEnvironment.stop);
  const cancelTandemListen = useAtomCommand(tandemListenEnvironment.cancel);
  const [tandemListenBusy, setTandemListenBusy] = useState(false);

  const handleStartTandemListen = async () => {
    if (!props.canOperateThread || tandemListenBusy) return;
    setTandemListenBusy(true);
    const clientId = getCurrentMobileClientId();
    const result = await startTandemListen({
      environmentId: props.environmentId,
      input: {
        threadId: props.selectedThread.id,
        ...(clientId ? { clientId } : {}),
        autoSend: tandemListenAutoSend,
      },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Failed to start Tandem Listen`, gt`Please try again.`);
    }
  };

  const handleStopTandemListen = async (send: boolean) => {
    if (tandemListenBusy) return;
    setTandemListenBusy(true);
    const clientId = getCurrentMobileClientId();
    const result = await stopTandemListen({
      environmentId: props.environmentId,
      input: {
        threadId: props.selectedThread.id,
        ...(clientId ? { clientId } : {}),
        send,
      },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Failed to stop Tandem Listen`, gt`Please try again.`);
    }
  };

  const handleCancelTandemListen = async () => {
    if (tandemListenBusy) return;
    setTandemListenBusy(true);
    const result = await cancelTandemListen({
      environmentId: props.environmentId,
      input: { threadId: props.selectedThread.id },
    });
    setTandemListenBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Failed to cancel Tandem Listen`, gt`Please try again.`);
    }
  };

  const toggleTandemListen = () => {
    if (!tandemListenState.visible || !props.canOperateThread) return;
    if (tandemListenState.listeningHere) {
      void handleStopTandemListen(tandemListenState.autoSend);
    } else {
      void handleStartTandemListen();
    }
  };

  const { onSummonedChange } = props;
  const stoppedTandemDraft = extractStoppedTandemDraftForThread(
    tandemListenEvent,
    props.selectedThread.id,
    getCurrentMobileClientId(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inserts unsent Tandem Listen transcript into the mobile draft once per stop event
  useEffect(() => {
    if (stoppedTandemDraft === null) return;
    markTandemStopDraftConsumed(stoppedTandemDraft.eventKey);
    onChangeDraftMessage(mergeTandemTranscriptIntoDraft(draftMessage, stoppedTandemDraft.text));
    onSummonedChange?.(true);
  }, [stoppedTandemDraft, draftMessage, onChangeDraftMessage, onSummonedChange]);

  const dictationDockMode = resolveDictationDockMode({
    phase: voiceInput.state.phase,
    errorCode: voiceInput.state.errorCode,
    errorAction: voiceInput.state.errorAction,
    isAvailable: voiceInput.isDestinationAvailable,
    busyElsewhere: voiceInput.busyElsewhere,
    disabled: composerLocked,
    hasDraftText: hasDraftForDictation,
    isFullscreen,
    rawAudio: acceptsAudio && rawAudioEnabled === true,
    sendPending: voiceInput.sendPending,
    canSendAfterDictation: canSendAfterDictation && pendingNativeImageCount === 0,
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
  const fullscreenEditorHeight = isFullscreen
    ? Math.max(
        1,
        resolveMobileFullscreenComposerHeight({
          viewportHeight: props.fullscreenAvailableHeight ?? windowHeight,
          topInset: 0,
          keyboardHeight: 0,
          bottomInset: 0,
          chromeHeight:
            toolbarBottomReserve +
            surfacePaddingVertical * 2 +
            fullscreenDictationReserve +
            (attachmentBlockReason !== null ? 28 : 0) +
            (modelUnavailable ? 44 : 0),
          minHeight: 96,
        }),
      )
    : undefined;
  const fullscreenPopoverMaxHeight =
    fullscreenEditorHeight !== undefined
      ? Math.min(220, Math.max(0, fullscreenEditorHeight - 44))
      : 0;
  const [dockRowWidth, setDockRowWidth] = useState(0);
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
  const effectiveRowWidth = dockRowWidth > 0 ? dockRowWidth : Math.max(0, windowWidth - 24);
  const availableComposerWidth = Math.max(0, effectiveRowWidth - composerReserveRight);
  const emptyDraftAvailableComposerWidth = Math.max(
    0,
    effectiveRowWidth - emptyDraftComposerReserveRight,
  );
  const currentModelOption =
    modelOptions.find(
      (option) =>
        option.selection.instanceId === currentModelSelection.instanceId &&
        option.selection.model === currentModelSelection.model,
    ) ?? null;
  const compactBeforeSend =
    props.compactBeforeSend && !showResumeAction && queuedEdit === null
      ? props.compactBeforeSend
      : null;
  const compactTokens = compactBeforeSend ? formatTokens(compactBeforeSend.tokens) : null;
  const inlineCollapsedLayout = resolveMobileCollapsedComposerInlineLayout({
    availableComposerWidth,
    emptyDraftAvailableComposerWidth,
    usesLargeControls,
    isSpatialVision: IS_RUNNING_ON_VISION,
    hasTandemListen: tandemListenState.visible,
    hasCompactControl: compactBeforeSend !== null && compactTokens !== null,
    hasProviderBadge: currentModelOption?.providerBadge?.showBadge === true,
    hasCompactAttachments: stripAttachments.length > 0,
    canShowFullscreenToggle: showFullscreenToggle && !isFullscreen,
  });
  const hasDraftCitations = hasAssistantCitation(draftMessage);
  // Animate only while typing; a thread switch, restored draft, or fullscreen toggle lands in place.
  // Expand for attachment strips, inline quote citations, or crowded single-row chrome.
  const compactEditor = useCompactComposerEditor(
    bodyText,
    draftMessage.length > 0 || offeredPromptSuggestion !== null,
    Platform.OS === "ios" && isFocused && !isFullscreen,
    {
      forceExpanded:
        hasEditingAttachments ||
        hasDraftCitations ||
        inlineCollapsedLayout.forceExpandedForInlineOverflow,
      middleInset: hasEditingAttachments ? attachmentStripHeight : 0,
      maxLines: composerMetrics.maxLines,
      fullscreenHeight: fullscreenEditorHeight,
      trailingGutter: showFullscreenToggle ? 44 : 0,
    },
  );
  const fullscreenKeyboardCommands = useMemo((): ReadonlyArray<HardwareKeyboardCommand> => {
    const commands: Array<HardwareKeyboardCommand> = [];
    if (showFullscreenToggle) {
      commands.push("toggleFullscreenComposer");
      if (isFullscreen && !exitFullscreenBlockedByModal) {
        commands.push("exitFullscreenComposer");
      }
    }
    if (tandemListenState.visible && props.canOperateThread) {
      commands.push("toggleTandemListen");
    }
    return commands;
  }, [
    exitFullscreenBlockedByModal,
    isFullscreen,
    props.canOperateThread,
    showFullscreenToggle,
    tandemListenState.visible,
  ]);
  useAnimatedReaction(
    () => compactEditor.rowHeight.get(),
    (height) => rowHeight?.set(height),
  );
  const openVoiceSettings = () => {
    if (voiceInput.state.errorAction === "settings") {
      voiceInput.cancel();
      void Linking.openSettings();
      return;
    }
    const openVoice = () => navigation.navigate("SettingsVoice");
    if (closeInspectorSheet) closeInspectorSheet(openVoice);
    else openVoice();
  };

  // A pending sheet presentation or focus restore has no composer left to act on.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes the pending settings sheet presentation and focus restore on unmount
  useEffect(() => () => disposeSettingsSheetPresentation(), []);

  const onPressPreview = (source: FilePreviewSource) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewVideo(null);
    setPreviewFile(
      (current) =>
        current ?? {
          ...source,
          gallery: filePreviewGallery(source, composerImageGallery(draftAttachments)),
        },
    );
  };

  const closePreview = () => {
    setPreviewFile(null);
    setPreviewVideo(null);
    if (wasExpandedBeforePreviewRef.current) {
      setTimeout(() => {
        if (navigation.isFocused()) inputRef.current?.focus();
      }, 100);
    }
  };

  const onPressVideo = (attachment: DraftComposerFileAttachment, sourceIdentifier: string) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewFile(null);
    setPreviewVideo((current) => current ?? { type: "local", attachment, sourceIdentifier });
  };

  const onEditorFocusChange = props.onEditorFocusChange;
  const handleFocus = () => {
    setIsFocused(true);
    settingsSheetPresentation.onEditorFocusChange(true);
    onEditorFocusChange?.(true);
  };

  const handleBlur = () => {
    setIsFocused(false);
    settingsSheetPresentation.onEditorFocusChange(false);
    onEditorFocusChange?.(false);
    if (
      !hasContent &&
      !hasEditingAttachments &&
      queuedEdit === null &&
      !settingsSheetPresentation.keepsComposerExpanded
    ) {
      props.onSummonedChange?.(false);
    }
  };
  const handleSend = async (followUp?: ActiveTurnComposerAction) => {
    if (isSubmissionLocked || sendBlockedReason !== null) return;
    // Native can accept a paste before the render that disables Send.
    if (nativePasteSubmit.deferSend(followUp)) return;
    if (usageLimitsOffered && isUsageLimitsCommand(draftMessage) && draftAttachments.length === 0) {
      if (openUsageLimits()) onChangeDraftMessage("");
      return;
    }
    const threadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
    if (inFlightThreadIdsRef.current.has(threadKey)) return;
    inFlightThreadIdsRef.current.add(threadKey);
    const stillOnSourcePage = watchShownPage();
    const flushed = await inputRef.current?.flushPendingInput();
    if (
      !flushed ||
      !ownsActiveDraft() ||
      nativePasteSubmit.deferSend(followUp) ||
      appAtomRegistry.get(composerContextImportsAtom)[composerDraftKey]
    ) {
      inFlightThreadIdsRef.current.delete(threadKey);
      return;
    }
    const draftAtSend = getComposerDraftSnapshot(composerDraftKey);
    if (
      handlesFork &&
      draftAtSend.attachments.length === 0 &&
      draftAtSend.context === undefined &&
      isForkComposerCommand(draftAtSend.text)
    ) {
      inFlightThreadIdsRef.current.delete(threadKey);
      if (!stillOnSourcePage()) return;
      if (!props.onForkLatest) {
        Dialog.alert(messages(FORK_UNAVAILABLE));
        return;
      }
      await props.onForkLatest(() => {
        const draft = getComposerDraftSnapshot(composerDraftKey);
        if (
          !ownsActiveDraft() ||
          nativePasteSubmit.isPending() ||
          appAtomRegistry.get(composerContextImportsAtom)[composerDraftKey] ||
          draft.text !== draftAtSend.text ||
          draft.attachments.length > 0 ||
          draft.context !== undefined
        )
          return false;
        onChangeDraftMessage("");
        return true;
      });
      return;
    }
    const stillSendable = () => {
      const draft = getComposerDraftSnapshot(composerDraftKey);
      return (
        !nativePasteSubmit.isPending() &&
        draft.text === draftAtSend.text &&
        draft.attachments.length === draftAtSend.attachments.length &&
        draft.attachments.every(
          (attachment, index) => attachment.id === draftAtSend.attachments[index]?.id,
        )
      );
    };
    const sent = await settlePromise(() => onSendMessage(followUp, stillSendable));
    inFlightThreadIdsRef.current.delete(threadKey);
    if (AsyncResult.isFailure(sent)) {
      console.error("[composer] send failed", squashAtomCommandFailure(sent));
      return;
    }
    if (sent.value === null) return;
    if (isFullscreen) {
      props.onFullscreenChange?.(false);
    }
    if (composerMetrics.isLargeTextScale) {
      props.onSummonedChange?.(false);
    }
    if (isSkillReloadCommand(draftAtSend.text) && props.projectCwd) {
      void refreshProviders({
        environmentId: props.environmentId,
        input: {
          instanceId: currentModelSelection.instanceId,
          cwd: props.projectCwd,
          fresh: true,
        },
      });
    }
    // Arm after send so preference reads and native Activity startup do not delay tap-frame feedback.
    armAgentAwarenessLiveActivityForLocalWork({
      environmentId: props.environmentId,
      threadTitle: props.selectedThread.title,
      projectTitle: props.environmentLabel ?? "T3 Code",
    });
  };

  const handleDictationSend = (followUp?: ActiveTurnComposerAction) => {
    // Native paste events can precede the render that disables Send.
    if (!canTapSend || nativePasteSubmit.isPending()) return;
    voiceInput.queueSend(nativePasteSubmit.afterDictation(followUp));
  };
  const submitDraft = isRecordingDictation ? handleDictationSend : handleSend;

  const openSettings = () => {
    settingsSheetPresentation.open();
  };

  useFocusEffect(() => {
    if (!settingsRoutePresentedRef.current) {
      return;
    }

    settingsRoutePresentedRef.current = false;
    settingsSheetPresentation.onDismissed();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native stack's finishTransitioning event to restore the keyboard after a sheet dismisses
  useEffect(
    () =>
      // The native-stack patch exposes UIKit dismissal completion; restore the keyboard then.
      (navigation as unknown as NavigationWithFinishTransitioning).addListener(
        "finishTransitioning",
        settingsSheetPresentation.onStackTransitionsFinished,
      ),
    [navigation, settingsSheetPresentation.onStackTransitionsFinished],
  );

  // Removable attachments: embedded directly below the text preview line so the prompt stays clickable.
  const editingAttachments = hasEditingAttachments ? (
    <>
      {queuedEdit !== null && queuedEditAttachments.length > 0 ? (
        <Animated.View
          className="px-[14px] py-1"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerQueuedEditAttachments
            environmentId={props.environmentId}
            attachments={queuedEditAttachments}
            disabled={isEditorLocked}
            onRemove={queuedEdit.onRemoveExistingAttachment}
          />
        </Animated.View>
      ) : null}
      {stripAttachments.length > 0 || pendingNativeImageCount > 0 ? (
        <Animated.View
          className="px-[14px] py-1"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerAttachmentStrip
            environmentId={props.environmentId}
            attachments={stripAttachments}
            imageSize={56}
            imageBorderRadius={12}
            pendingImageCount={pendingNativeImageCount}
            onRemove={isEditorLocked ? () => undefined : props.onRemoveDraftImage}
            onPressPreview={isEditorLocked ? undefined : onPressPreview}
            onPressVideo={isEditorLocked ? undefined : onPressVideo}
            onPressDocument={
              isEditorLocked
                ? undefined
                : (attachment) =>
                    openDraftDocument({
                      attachmentId: attachment.id,
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                      sizeBytes: attachment.sizeBytes,
                    })
            }
          />
        </Animated.View>
      ) : null}
    </>
  ) : null;

  const modelControl = (
    // Only the expanded label can truncate; shrinking the icon-only control clips the icon.
    <View className={compactEditor.isExpanded ? "min-w-0 shrink" : "shrink-0"}>
      <ComposerModelControl
        size={usesLargeControls ? "large" : "regular"}
        modelOption={currentModelOption}
        selection={currentModelSelection}
        provider={selectedProviderStatus?.driver}
        reportedSelection={props.reportedModelSelection}
        prompt={draftMessage}
        surfaceColor={composerPanel}
        iconOnly={!compactEditor.isExpanded}
        onPress={openSettings}
      />
    </View>
  );

  const compactControl =
    compactBeforeSend && compactTokens !== null ? (
      <ComposerInlineControl
        size={usesLargeControls ? "large" : "regular"}
        icon="arrow.down.right.and.arrow.up.left"
        label={compactTokens}
        selected={!compactBeforeSend.keepFullHistory}
        showChevron={false}
        disabled={!props.canOperateThread}
        accessibilityLabel={
          compactBeforeSend.keepFullHistory
            ? gt`Next send keeps all ${{ tokens: compactTokens }} tokens of history`
            : gt`Next send compacts ${{ tokens: compactTokens }} tokens of history first`
        }
        accessibilityHint={
          compactBeforeSend.keepFullHistory ? gt`Compacts first` : gt`Keeps the full history`
        }
        onPress={compactBeforeSend.toggleKeepFullHistory}
      />
    ) : null;

  const isHiddenAsOrb = shouldHideMobileComposerUntilNeeded({
    effectiveTextScale: composerMetrics.effectiveTextScale,
    viewportHeight: windowHeight,
    summoned: props.summoned === true,
    focused: isFocused || settingsSheetPresentation.keepsComposerExpanded,
    hasDraftContent:
      hasContent ||
      hasEditingAttachments ||
      queuedEdit !== null ||
      pendingNativeImageCount > 0 ||
      pendingPastedTextAttachmentCount > 0,
    dictationActive:
      voiceInput.state.phase !== "idle" || showDictationLevel || dictationError !== null,
    hasActivePromptOrNotice:
      props.redirectsApproval ||
      props.hasDockedRequest === true ||
      props.draftControls !== undefined ||
      showsCommandMenu ||
      modelUnavailable ||
      attachmentBlockReason !== null ||
      selectedProviderStatus?.compatibilityAdvisory?.status === "unsupported" ||
      selectedProviderStatus?.compatibilityAdvisory?.status === "broken",
    isEmptyOrDraftThread: props.isDraft === true || props.hasThreadMessages !== true,
    isFullscreen,
  });

  const runPendingOrbFocus = useEffectEvent(() => {
    if (!pendingOrbFocusRef.current) return;
    pendingOrbFocusRef.current = false;
    requestAnimationFrame(() => inputRef.current?.focus());
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the newly mounted editor immediately after summoning from the large-text orb
  useEffect(() => {
    if (!isHiddenAsOrb) runPendingOrbFocus();
  }, [isHiddenAsOrb]);

  const summonComposerFromOrb = () => {
    pendingOrbFocusRef.current = true;
    props.onSummonedChange?.(true);
  };
  const summonComposerForFocus = useEffectEvent(() => summonComposerFromOrb());
  const dismissSummonedComposer = useEffectEvent(() => {
    void KeyboardController.dismiss({ animated: true });
    props.onSummonedChange?.(false);
  });

  // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan is a gesture factory, not a React component.
  const orbSwipeUpGesture = Gesture.Pan()
    .enabled(isHiddenAsOrb && !isEditorLocked)
    .activeOffsetY(-14)
    .failOffsetY(10)
    .failOffsetX([-16, 16])
    .runOnJS(true)
    .onStart(() => {
      summonComposerForFocus();
    });

  const composerSwipeDownEnabled =
    !isFullscreen &&
    (isFocused || (composerMetrics.isLargeTextScale && props.summoned === true)) &&
    !showDictationLevel &&
    (Platform.OS === "ios" ? !compactEditor.editorProps.scrollEnabled : !compactEditor.isExpanded);
  // oxlint-disable-next-line react/capitalized-calls -- Gesture.Pan is a gesture factory, not a React component.
  const composerDismissGesture = Gesture.Pan()
    .enabled(composerSwipeDownEnabled)
    .activeOffsetY(20)
    .failOffsetY(-10)
    .failOffsetX([-16, 16])
    .runOnJS(true)
    .onStart(() => {
      dismissSummonedComposer();
    });

  const toggleFullscreenFromButton = () => {
    if (!props.onFullscreenChange) return;
    const next = !isFullscreen;
    if (next && !canEnterFullscreen) return;
    if (next) {
      props.onSummonedChange?.(true);
    }
    props.onFullscreenChange(next);
    if (next && isHiddenAsOrb) {
      pendingOrbFocusRef.current = true;
    } else {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };
  useHardwareKeyboardCommand(fullscreenKeyboardCommands, (command) => {
    if (command === "exitFullscreenComposer") {
      if (!isFullscreen || exitFullscreenBlockedByModal) return false;
      if (showsCommandMenu) {
        composerMenu.dismiss();
        return true;
      }
      props.onFullscreenChange?.(false);
      return true;
    }
    if (command === "toggleFullscreenComposer") {
      if (!props.onFullscreenChange) return false;
      const next = !isFullscreen;
      if (next && !canEnterFullscreen) return false;
      toggleFullscreenFromButton();
      return true;
    }
    if (command === "toggleTandemListen") {
      if (!tandemListenState.visible || !props.canOperateThread) return false;
      toggleTandemListen();
      return true;
    }
    return false;
  });

  if (isHiddenAsOrb) {
    return (
      <Animated.View
        pointerEvents="box-none"
        onLayout={(event) => props.onHeightChange?.(event.nativeEvent.layout.height)}
        className="px-[12px]"
        style={{
          paddingTop: 6,
          paddingBottom: (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER,
        }}
      >
        <View className="w-full self-center" style={{ maxWidth: props.contentMaxWidth }}>
          <TandemListenPreviewCard
            state={tandemListenState}
            busy={tandemListenBusy}
            onStopAndSend={() => void handleStopTandemListen(true)}
            onStopToDraft={() => void handleStopTandemListen(false)}
            onCancel={() => void handleCancelTandemListen()}
          />
        </View>
        <View
          pointerEvents="box-none"
          className="w-full self-center flex-row items-center justify-end"
          style={{ maxWidth: props.contentMaxWidth, gap: dictationMetrics.gap }}
        >
          <GestureDetector gesture={orbSwipeUpGesture}>
            <View collapsable={false}>
              <ComposerSurface
                animateLayout={false}
                style={{
                  borderRadius: 26,
                  borderCurve: "circular",
                  overflow: "hidden",
                  paddingVertical: 4,
                  paddingHorizontal: 4,
                }}
              >
                <View className="flex-row items-center gap-0.5">
                  {showStopAction ? (
                    <ComposerActionButton
                      size="regular"
                      accessibilityLabel={gt`Stop agent`}
                      icon="stop.fill"
                      variant="danger"
                      disabled={!props.canOperateThread}
                      onPress={props.onStopThread}
                    />
                  ) : showResumeAction ? (
                    <ComposerActionButton
                      size="regular"
                      accessibilityLabel={gt`Resume thread`}
                      icon="play"
                      disabled={!props.canOperateThread || resumingQueue}
                      onPress={() => void handleResumeQueue()}
                    />
                  ) : null}
                  <ComposerActionButton
                    size="regular"
                    accessibilityLabel={gt`Ask anything`}
                    icon="square.and.pencil"
                    variant="primary"
                    disabled={isEditorLocked}
                    onPress={summonComposerFromOrb}
                  />
                </View>
              </ComposerSurface>
            </View>
          </GestureDetector>
          {tandemListenState.visible ? (
            <ComposerSurface
              animateLayout={false}
              style={{
                borderRadius: Math.round((usesLargeControls ? 58 : 52) / 2),
                borderCurve: "circular",
                overflow: "hidden",
              }}
            >
              <ComposerTandemListenButton
                state={tandemListenState}
                size={usesLargeControls ? "large" : "regular"}
                disabled={!props.canOperateThread}
                busy={tandemListenBusy}
                onToggle={toggleTandemListen}
              />
            </ComposerSurface>
          ) : null}
          {dictationDockMode.kind === "trigger" ? (
            <DictationOrbTrigger
              mode={dictationDockMode}
              metrics={dictationMetrics}
              fallbackSurfaceColor={uniwindTheme["--color-composer-surface"]}
              rawAudio={acceptsAudio && rawAudioEnabled === true}
              onStart={startVoiceInput}
            />
          ) : null}
        </View>
      </Animated.View>
    );
  }

  const commandPopoverNode =
    showsCommandMenu && composerMenu.trigger ? (
      <ComposerCommandPopover
        items={composerMenu.items}
        triggerKind={composerMenu.trigger.kind}
        isLoading={composerMenu.isLoading}
        error={composerMenu.error}
        onSelect={async (item) => {
          if (!showDictationLevel && voiceInput.dictationEdit.idFor(draftMessage) === undefined) {
            composerMenu.onSelect(item);
            return;
          }
          const generation = readResetGeneration();
          const stillOnSourcePage = watchShownPage();
          const flushed = await inputRef.current?.flushPendingInput();
          if (
            !flushed ||
            !stillOnSourcePage() ||
            !inputRef.current ||
            !ownsActiveDraft() ||
            !voiceInput.canApplySuggestion() ||
            inFlightThreadIdsRef.current.has(composerOwnerKey) ||
            generation !== readResetGeneration()
          )
            return;
          composerMenu.onSelect(item, captureComposerDraftInsertion(composerDraftKey));
        }}
      />
    ) : null;

  return (
    <Animated.View
      onLayout={(event) => props.onHeightChange?.(event.nativeEvent.layout.height)}
      className="px-[12px]"
      style={{
        paddingTop: 6,
        paddingBottom: (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER,
        backgroundColor:
          Platform.OS === "android" ? themeColorWithAlpha(composerPanel, 1) : undefined,
      }}
    >
      {/* Use a plain View: Reanimated Animated.View drops experimental_backgroundImage on Android. */}
      <View
        className={
          Platform.OS === "android" || props.dockedInOpaqueTray === true
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />
      <Animated.View
        className="relative w-full self-center"
        style={{ maxWidth: props.contentMaxWidth }}
      >
        {isFullscreen ? null : props.draftControls}
        {!isFullscreen && showsCommandMenu ? (
          <ComposerPopoverAnchor passthrough={false}>
            <Animated.View className="gap-2" style={props.commandMenuStyle}>
              {commandPopoverNode}
            </Animated.View>
          </ComposerPopoverAnchor>
        ) : null}

        {selectedProviderStatus?.compatibilityAdvisory?.message &&
        (selectedProviderStatus.compatibilityAdvisory.status === "unsupported" ||
          selectedProviderStatus.compatibilityAdvisory.status === "broken") ? (
          <Text
            accessibilityRole={
              selectedProviderStatus.compatibilityAdvisory.status === "broken" ? "alert" : undefined
            }
            accessibilityLiveRegion={
              selectedProviderStatus.compatibilityAdvisory.status === "broken"
                ? "assertive"
                : "polite"
            }
            className={
              selectedProviderStatus.compatibilityAdvisory.status === "broken"
                ? "bg-danger px-3 py-2 text-xs text-danger-foreground"
                : "px-3 py-2 text-xs text-foreground"
            }
          >
            {selectedProviderStatus.compatibilityAdvisory.message}
          </Text>
        ) : null}
        {/* The menu owns the popover. Let silence wait, but keep other errors dismissible. */}
        {dictationError && !showsCommandMenu ? (
          <ComposerPopoverAnchor passthrough={voiceInput.state.errorCode === "no-speech"}>
            {dictationError}
          </ComposerPopoverAnchor>
        ) : null}
        {modelUnavailable ? (
          <Button
            label={gt`Model unavailable. Open model settings.`}
            tone="text"
            onPress={openSettings}
          />
        ) : null}
        <TandemListenPreviewCard
          state={tandemListenState}
          busy={tandemListenBusy}
          onStopAndSend={() => void handleStopTandemListen(true)}
          onStopToDraft={() => void handleStopTandemListen(false)}
          onCancel={() => void handleCancelTandemListen()}
        />

        <View
          className="relative"
          onLayout={(event) => {
            const nextWidth = event.nativeEvent.layout.width;
            if (nextWidth > 0 && Math.abs(nextWidth - dockRowWidth) >= 0.5) {
              setDockRowWidth(nextWidth);
            }
          }}
          style={{
            minHeight:
              dictationDockMode.kind === "trigger"
                ? dictationMetrics.triggerHeight
                : isReplacingComposer
                  ? dictationMetrics.morphedHeight
                  : undefined,
            justifyContent: "flex-end",
          }}
        >
          <View
            pointerEvents={isReplacingComposer ? "none" : "auto"}
            accessibilityElementsHidden={isReplacingComposer}
            importantForAccessibility={isReplacingComposer ? "no-hide-descendants" : "auto"}
            style={{
              marginRight: composerReserveRight,
              marginBottom: isDockedBelowDraft
                ? dictationMetrics.morphedHeight + 8
                : fullscreenDictationReserve,
            }}
          >
            <GestureDetector gesture={composerDismissGesture}>
              <View collapsable={false}>
                <ComposerSurface
                  animateLayout={false}
                  hidden={isReplacingComposer}
                  style={{
                    borderRadius: usesLargeControls ? 31 : 27,
                    borderCurve: "circular",
                    overflow: "hidden",
                    paddingVertical: surfacePaddingVertical,
                  }}
                >
                  {showsCommandMenu ? dictationError : null}
                  {attachmentBlockReason !== null ? (
                    <View className="flex-row items-center gap-1.5 px-4 py-1.5">
                      <SymbolView
                        name="exclamationmark.triangle"
                        size={13}
                        tintColorClassName="accent-warning-foreground"
                        type="monochrome"
                      />
                      <Text
                        accessibilityRole="alert"
                        className="min-w-0 flex-1 text-xs text-warning-foreground"
                      >
                        {attachmentBlockReason}
                      </Text>
                    </View>
                  ) : null}
                  <View onLayout={compactEditor.onRowLayout}>
                    {showFullscreenToggle && (compactEditor.isExpanded || isFullscreen) ? (
                      <View
                        pointerEvents="box-none"
                        style={{ position: "absolute", top: 2, right: 2, zIndex: 25 }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            isFullscreen
                              ? gt`Exit full-screen composer`
                              : gt`Expand composer to full screen`
                          }
                          accessibilityState={{ selected: isFullscreen }}
                          onPress={toggleFullscreenFromButton}
                          className="size-[44px] items-center justify-center rounded-full active:opacity-70"
                        >
                          <HoverEffect shape="circle" effect="highlight" />
                          <SymbolView
                            name={
                              isFullscreen
                                ? "arrow.down.right.and.arrow.up.left"
                                : "arrow.up.left.and.arrow.down.right"
                            }
                            size={15}
                            tintColorClassName="accent-icon-muted"
                            type="monochrome"
                          />
                        </Pressable>
                      </View>
                    ) : null}
                    {isFullscreen && commandPopoverNode && fullscreenPopoverMaxHeight >= 40 ? (
                      <View
                        pointerEvents="box-none"
                        style={{
                          position: "absolute",
                          left: 10,
                          right: 10,
                          bottom: toolbarBottomReserve + 6,
                          maxHeight: fullscreenPopoverMaxHeight,
                          zIndex: 15,
                        }}
                        className="gap-2"
                      >
                        {commandPopoverNode}
                      </View>
                    ) : null}
                    <View className="flex-row items-end">
                      <ComposerAttachmentButton
                        size={usesLargeControls ? "large" : "regular"}
                        disabled={isEditorLocked}
                        supportsFiles={
                          props.serverConfig?.environment.capabilities.fileAttachments !== undefined
                        }
                        maxVideoBytes={uploadLimit.maxFileAttachmentBytes ?? undefined}
                        indirectUploadRoute={uploadLimit.indirectRoute}
                        onPickMedia={props.onPickDraftMedia}
                        onPickFiles={props.onPickDraftFiles}
                        {...(canAddSecret
                          ? {
                              onAddSecret: () =>
                                openAddSecret(captureComposerDraftInsertion(composerDraftKey)),
                            }
                          : {})}
                      />
                      {addingSecret ? (
                        <ComposerAddSecretSheet
                          environmentId={props.environmentId}
                          threadId={props.selectedThread.id}
                          takenNames={addingSecret.takenNames}
                          onAdded={insertSecretReference}
                          onClose={() => setAddingSecret(null)}
                        />
                      ) : null}
                      <Animated.View
                        ref={rowRef}
                        className="min-w-0 flex-1"
                        onLayout={compactEditor.onEditorLayout}
                        style={[
                          {
                            minWidth: compactEditor.isExpanded
                              ? 0
                              : inlineCollapsedLayout.editorMinWidth,
                          },
                          compactEditor.containerStyle,
                          compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                        ]}
                      ></Animated.View>
                      {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
                      <Animated.View style={compactEditor.editorStyle}>
                        <ComposerEditor
                          hidden={props.hidden}
                          draftKey={composerDraftKey}
                          environmentId={props.environmentId}
                          onOpenMention={(path) => {
                            Keyboard.dismiss();
                            if (props.isDraft) {
                              navigation.navigate("NewTaskFile", {
                                environmentId: String(props.environmentId),
                                cwd: props.projectCwd ?? undefined,
                                path: fileRoutePathSegments(path),
                              });
                            } else {
                              navigation.navigate("ThreadFile", {
                                environmentId: String(props.environmentId),
                                threadId: String(props.selectedThread.id),
                                path: fileRoutePathSegments(path),
                              });
                            }
                          }}
                          onOpenAttachment={openDraftDocument}
                          chipsInert={!isExpanded}
                          onInertChipPress={() => inputRef.current?.focus()}
                          ref={inputRef}
                          multiline
                          value={draftMessage}
                          // The save uses a draft snapshot; further typing would be discarded on success.
                          readOnly={isEditorLocked}
                          onContextPasteStart={nativePasteSubmit.beginContextPaste}
                          acceptPendingContextPaste={voiceInput.sendPending && !composerLocked}
                          skills={composerMenu.skills}
                          selection={composerMenu.selection}
                          dictationEdit={voiceInput.dictationEdit}
                          onChangeText={(text) => {
                            perfProbe?.key();
                            // Native readOnly blocks new input. Events already accepted before a queued send still belong to this draft.
                            if (composerLocked || !ownsActiveDraft()) return;
                            // Mobile has no Tab key; a leading space has no other use in an empty draft.
                            if (
                              offeredPromptSuggestion !== null &&
                              (text === " " || text === "\u3000")
                            ) {
                              const end = offeredPromptSuggestion.length;
                              props.onChangeDraftMessage(offeredPromptSuggestion);
                              // The typed space's caret is reported next and would be paired with the suggestion.
                              acceptedSuggestionRef.current = offeredPromptSuggestion;
                              // UIKit places its caret after the typed space once this edit returns.
                              requestAnimationFrame(() =>
                                inputRef.current?.setSelection({ start: end, end }),
                              );
                              return;
                            }
                            const previous = getComposerDraftSnapshot(composerDraftKey).text;
                            props.onChangeDraftMessage(text);
                            offerToSecurePastedKeys(previous, text);
                          }}
                          onSelectionChange={(selection) => {
                            const accepted = acceptedSuggestionRef.current;
                            acceptedSuggestionRef.current = null;
                            if (accepted === null) {
                              composerMenu.onSelectionChange(selection);
                              return;
                            }
                            const caret = { start: accepted.length, end: accepted.length };
                            rememberComposerDraftSelection(composerDraftKey, accepted, caret);
                            composerMenu.onSelectionChange(caret);
                          }}
                          onPasteImages={(uris) => {
                            if (isEditorLocked) return;
                            void nativePasteSubmit.pasteImages(uris);
                          }}
                          onPasteImagesPending={nativePasteSubmit.imagesPending}
                          onPasteText={(paste) => {
                            if (composerLocked || !ownsActiveDraft()) return;
                            const insertPaste = () => {
                              const insertion = replaceTextSelection({
                                value: paste.value,
                                selection: paste.selection,
                                text: paste.text,
                              });
                              const selection = { start: insertion.cursor, end: insertion.cursor };
                              props.onChangeDraftMessage(insertion.value);
                              composerMenu.onSelectionChange(selection);
                            };
                            const maxBytes = uploadLimit.maxFileAttachmentBytes;
                            const wouldExceedInputLimit =
                              paste.value.length -
                                Math.max(0, paste.selection.end - paste.selection.start) +
                                paste.text.length >
                              PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
                            const retained = getComposerDraftAfterSelection(composerDraftKey, {
                              text: paste.value,
                              ...paste.selection,
                            });
                            const keptCount =
                              queuedEdit === null
                                ? 0
                                : keptQueuedEditAttachments(queuedEdit.edit, retained.context)
                                    .length;
                            const canAttach =
                              maxBytes !== null &&
                              retained.attachments.length + keptCount <
                                PROVIDER_SEND_TURN_MAX_ATTACHMENTS &&
                              new TextEncoder().encode(paste.text).byteLength <= maxBytes;
                            if (
                              pastedTextDisposition({
                                text: paste.text,
                                wouldExceedInputLimit,
                                canAttach: true,
                              }) === "attachment"
                            ) {
                              if (!canAttach && !wouldExceedInputLimit) {
                                insertPaste();
                                return;
                              }
                              const finish = nativePasteSubmit.beginTextPaste();
                              if (canAttach) {
                                void props
                                  .onNativePasteText(paste)
                                  .then(finish, () => finish(false));
                              } else {
                                finish(false);
                                Dialog.alert(
                                  gt`Pasted text is too large for this message`,
                                  gt`Remove some text or an attachment, then paste again.`,
                                );
                              }
                              return;
                            }
                            insertPaste();
                          }}
                          placeholder={editorPlaceholder}
                          placeholderHint={editorPlaceholderHint}
                          onFocus={handleFocus}
                          onBlur={handleBlur}
                          onSubmit={(alternate) =>
                            void submitDraft(
                              alternate && sendPresentation.alternate !== null
                                ? sendPresentation.alternate
                                : undefined,
                            )
                          }
                          submitTitle={sendPresentation.label}
                          alternateSubmitTitle={
                            sendPresentation.alternate === null
                              ? sendPresentation.label
                              : messages(FOLLOW_UP_ACTION_LABEL[sendPresentation.alternate])
                          }
                          {...compactEditor.editorProps}
                          textStyle={{
                            ...bodyText,
                            color: foregroundColor,
                          }}
                        />
                      </Animated.View>
                      {hasEditingAttachments ? (
                        <View
                          pointerEvents="box-none"
                          style={{
                            position: "absolute",
                            left: 0,
                            right: 0,
                            top: compactEditor.editorHeight,
                          }}
                          onLayout={(event) => {
                            const nextHeight = Math.ceil(event.nativeEvent.layout.height);
                            if (nextHeight > 0 && nextHeight !== attachmentStripHeight) {
                              setAttachmentStripHeight(nextHeight);
                            }
                          }}
                        >
                          {editingAttachments}
                        </View>
                      ) : null}
                      <View
                        className={
                          compactEditor.isExpanded
                            ? "min-w-0 flex-1 flex-row items-center justify-end"
                            : "shrink-0 flex-row items-center"
                        }
                      >
                        <Animated.View
                          key={compactEditor.isExpanded ? "expanded" : "compact"}
                          className={
                            compactEditor.isExpanded
                              ? "min-w-0 shrink flex-row items-center"
                              : "shrink-0 flex-row items-center"
                          }
                          entering={compactEditor.toolbarControlsEntering}
                        >
                          {compactControl}
                          {modelControl}
                        </Animated.View>
                        {!compactEditor.isExpanded &&
                        inlineCollapsedLayout.showInlineFullscreenToggle ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={gt`Expand composer to full screen`}
                            onPress={toggleFullscreenFromButton}
                            className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70"
                          >
                            <HoverEffect shape="circle" effect="highlight" />
                            <SymbolView
                              name="arrow.up.left.and.arrow.down.right"
                              size={15}
                              tintColorClassName="accent-icon-muted"
                              type="monochrome"
                            />
                          </Pressable>
                        ) : null}
                        <ComposerTandemListenButton
                          state={tandemListenState}
                          size={usesLargeControls ? "large" : "regular"}
                          disabled={!props.canOperateThread}
                          busy={tandemListenBusy}
                          onToggle={toggleTandemListen}
                        />
                        {showStopAction && !dictationOwnsSend ? (
                          <ComposerActionButton
                            size={usesLargeControls ? "large" : "regular"}
                            accessibilityLabel={gt`Stop agent`}
                            icon="stop.fill"
                            variant="danger"
                            disabled={!props.canOperateThread}
                            onPress={props.onStopThread}
                          />
                        ) : showResumeAction && !dictationOwnsSend ? (
                          <ComposerActionButton
                            size={usesLargeControls ? "large" : "regular"}
                            accessibilityLabel={gt`Resume thread`}
                            icon="play"
                            disabled={!props.canOperateThread || resumingQueue}
                            onPress={() => void handleResumeQueue()}
                          />
                        ) : (
                          <SendActionButton
                            size={usesLargeControls ? "large" : "regular"}
                            accessibilityLabel={sendBlockedReason ?? sendLabel}
                            presentation={sendPresentation}
                            disabled={!canTapSend}
                            onSend={submitDraft}
                          />
                        )}
                      </View>
                    </View>
                  </View>
                </ComposerSurface>
              </View>
            </GestureDetector>
          </View>
          {dictationDockMode.kind !== "hidden" ? (
            <View
              pointerEvents="box-none"
              style={{ position: "absolute", right: 0, bottom: 0, zIndex: 30 }}
            >
              <DictationMorphDock
                mode={dictationDockMode}
                metrics={dictationMetrics}
                fallbackSurfaceColor={uniwindTheme["--color-composer-surface"]}
                rowWidth={effectiveRowWidth}
                audioLevels={voiceInput.audioLevels}
                elapsedSeconds={voiceInput.elapsedSeconds}
                statusLabel={voicePresentation.statusLabel}
                rawAudio={acceptsAudio && rawAudioEnabled === true}
                sendAccessibilityLabel={sendBlockedReason ?? sendLabel}
                sendPresentation={sendPresentation}
                onStart={startVoiceInput}
                onStop={voiceInput.stop}
                onCancel={voiceInput.cancel}
                onSend={handleDictationSend}
                onSkipPostProcessing={voiceInput.skipPostProcessing}
                onOpenSettings={openVoiceSettings}
              />
            </View>
          ) : null}
        </View>

        {props.connectionState === "connected" && operateDenied ? (
          <Text className="pt-2 text-xs text-foreground-muted">
            <T>This connection cannot control this task. You can still edit your draft.</T>
          </Text>
        ) : null}
      </Animated.View>

      <VideoPreviewModal source={previewVideo} onRequestClose={closePreview} />
      <FilePreviewModal source={previewFile} onRequestClose={closePreview} />
    </Animated.View>
  );
};
