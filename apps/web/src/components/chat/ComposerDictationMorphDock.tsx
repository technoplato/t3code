import {
  formatDictationElapsed,
  type DictationDockMode,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  CornerUpRightIcon,
  ListPlusIcon,
  MicIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type PointerEvent } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  ComposerDictationLevel,
  resolveSpeechPresentation,
  StopGlyph,
} from "./ComposerSpeechButton";

type DownloadProgress = { downloaded: number; total: number } | null;
type TriggerMode = Extract<DictationDockMode, { readonly kind: "trigger" }>;
type MorphedMode = Extract<DictationDockMode, { readonly kind: "morphed-waveform" }>;

const MORPH_DURATION_MS = 240;
const MORPH_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const keepFocus = (event: PointerEvent) => event.preventDefault();

const dockGlassSurfaceClassName =
  "border border-(--chat-composer-contrast-outline) bg-(--chat-composer-glass-surface)/(--glass-opacity) shadow-composer glass-backdrop dark:inset-shadow-2xs dark:inset-shadow-(color:--chat-composer-highlight) dark:shadow-none not-supports-[((backdrop-filter:blur(1px))_or_(-webkit-backdrop-filter:blur(1px)))]:bg-(--chat-composer-glass-surface)";

function useRecordingElapsedSeconds(active: boolean, startedAt: number | null): number {
  const ownerWindow = useOwnerWindow();
  return useSyncExternalStore(
    (onStoreChange) => {
      if (!active || startedAt === null) return () => {};
      const interval = ownerWindow.setInterval(onStoreChange, 1_000);
      return () => ownerWindow.clearInterval(interval);
    },
    () =>
      active && startedAt !== null ? Math.max(0, Math.floor((Date.now() - startedAt) / 1_000)) : 0,
    () => 0,
  );
}

/**
 * Oversized mobile web dictation orb sitting right beside the hidden-composer compose orb,
 * starting dictation directly on tap without forcing an extra expand step.
 */
export function ComposerDictationOrbTrigger(props: {
  readonly mode: TriggerMode;
  readonly rawAudio?: boolean;
  readonly onStart: () => void;
  readonly onPrewarm?: (() => void) | undefined;
  readonly onOpenSettings: () => void;
}) {
  const gt = useGT();
  const label = props.mode.openSettingsPending
    ? gt`Open voice settings`
    : props.mode.retryPending
      ? gt`Retry transcription`
      : props.rawAudio
        ? gt`Record audio`
        : gt`Start voice input`;

  return (
    <button
      type="button"
      data-chat-dictation-orb-trigger="true"
      aria-label={label}
      disabled={props.mode.disabled}
      onPointerDown={keepFocus}
      onPointerEnter={!props.mode.disabled ? props.onPrewarm : undefined}
      onFocus={!props.mode.disabled ? props.onPrewarm : undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (props.mode.disabled) return;
        if (props.mode.openSettingsPending) props.onOpenSettings();
        else props.onStart();
      }}
      className={cn(
        "pointer-events-auto flex size-14 shrink-0 cursor-pointer items-center justify-center rounded-full text-foreground outline-none transition-[transform,background-color,border-color] duration-150 hover:bg-accent/55 active:scale-[0.95] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none",
        dockGlassSurfaceClassName,
        props.mode.retryPending && "border-primary/45 bg-primary/10 text-primary",
      )}
    >
      {props.mode.openSettingsPending ? (
        <SettingsIcon aria-hidden="true" className="size-6" />
      ) : (
        <MicIcon aria-hidden="true" className="size-6" />
      )}
    </button>
  );
}

/**
 * Companion oversized dictation trigger beside the primary `ChatComposer` card that FLIP-morphs
 * via a single finite Web Animations API transition (zero idle GPU work, Electron pop-out safe
 * via `useOwnerWindow`) into the live `VoiceLevelLine` `<canvas>` waveform bar.
 */
export function ComposerDictationMorphDock(props: {
  readonly mode: TriggerMode | MorphedMode;
  readonly voiceState: VoiceInputState;
  readonly ownerKey: string;
  readonly recordingStartedAt: number | null;
  readonly download: DownloadProgress;
  readonly rawAudio?: boolean;
  readonly shortcutLabel?: string | null;
  readonly isFullscreen?: boolean;
  readonly isRunning?: boolean;
  readonly isQueuing?: boolean;
  readonly sendLabel: string;
  readonly onStart: () => void;
  readonly onPrewarm?: (() => void) | undefined;
  readonly onStop: () => void;
  readonly onCancel: () => void;
  readonly onCancelDownload: () => void;
  readonly onSend: () => void;
  readonly onSkipPostProcessing: () => void;
  readonly onOpenSettings: () => void;
  /** Called when keyboard-activated dictation returns to idle so focus can return to the composer editor. */
  readonly onRestoreFocus?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const ownerWindow = useOwnerWindow();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const triggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const stopButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const lastRectRef = useRef<DOMRect | null>(null);
  const prevKindRef = useRef<DictationDockMode["kind"]>(props.mode.kind);
  const keyboardActivatedRef = useRef(false);
  const wasMorphedForFocusRef = useRef(props.mode.kind === "morphed-waveform");
  const animationRef = useRef<Animation | null>(null);
  const { onRestoreFocus } = props;

  const isMorphed = props.mode.kind === "morphed-waveform";
  const morphedMode = isMorphed ? props.mode : null;
  const triggerMode = !isMorphed ? props.mode : null;
  const isDownloading = props.voiceState.phase === "idle" && props.download !== null;

  // Keep keyboard focus inside the dock when the trigger unmounts into the morphed waveform,
  // and hand focus cleanly back when returning to idle.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserves keyboard focus across trigger <-> morphed-waveform DOM swap
  useLayoutEffect(() => {
    const wasMorphed = wasMorphedForFocusRef.current;
    wasMorphedForFocusRef.current = isMorphed;
    const doc = ownerWindow.document;

    if (isMorphed) {
      if (!keyboardActivatedRef.current) return;
      const active = doc.activeElement;
      const focusLostOrInDock =
        active === null ||
        active === doc.body ||
        active === cancelButtonRef.current ||
        dockRef.current?.contains(active) === true;
      if (!wasMorphed || focusLostOrInDock) {
        if (morphedMode?.canStop && stopButtonRef.current) {
          stopButtonRef.current.focus();
        } else if (!wasMorphed && cancelButtonRef.current) {
          cancelButtonRef.current.focus();
        }
      }
      return;
    }

    if (wasMorphed && keyboardActivatedRef.current) {
      keyboardActivatedRef.current = false;
      const active = doc.activeElement;
      const focusInDockOrDropped =
        active === null || active === doc.body || dockRef.current?.contains(active) === true;
      if (focusInDockOrDropped) {
        if (onRestoreFocus) {
          onRestoreFocus();
        } else {
          triggerButtonRef.current?.focus();
        }
      }
    }
  }, [isMorphed, morphedMode?.canStop, onRestoreFocus, ownerWindow]);

  const elapsedSeconds = useRecordingElapsedSeconds(
    morphedMode?.phase === "recording",
    props.recordingStartedAt,
  );
  const elapsedText = formatDictationElapsed(elapsedSeconds);

  // Track the dock's latest rect on resize so keyboard-triggered morphs FLIP from the real origin.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes dock geometry on the owning window for finite FLIP morphs
  useEffect(() => {
    const element = dockRef.current;
    if (!element) return;
    lastRectRef.current = element.getBoundingClientRect();
    const Observer = (ownerWindow as Window & typeof globalThis).ResizeObserver;
    if (typeof Observer !== "function") return;
    const observer = new Observer(() => {
      const current = dockRef.current;
      if (current) lastRectRef.current = current.getBoundingClientRect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ownerWindow]);

  // Single finite WAAPI FLIP transition on trigger <-> morphed-waveform switches only.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs one finite GPU-composited WAAPI FLIP animation on mode transitions
  useLayoutEffect(() => {
    const element = dockRef.current;
    const previousKind = prevKindRef.current;
    prevKindRef.current = props.mode.kind;
    if (!element) return;

    const toRect = element.getBoundingClientRect();
    const fromRect = lastRectRef.current;
    lastRectRef.current = toRect;

    if (previousKind === props.mode.kind || !fromRect || fromRect.width <= 0 || toRect.width <= 0) {
      return;
    }

    const reducedMotion =
      typeof ownerWindow.matchMedia === "function" &&
      ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion || typeof element.animate !== "function") return;

    animationRef.current?.cancel();
    animationRef.current = null;

    if (props.mode.kind === "morphed-waveform") {
      const topInset = Math.max(0, fromRect.top - toRect.top);
      const rightInset = Math.max(0, toRect.right - fromRect.right);
      const bottomInset = Math.max(0, toRect.bottom - fromRect.bottom);
      const leftInset = Math.max(0, fromRect.left - toRect.left);
      const dy = (fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2)) * 0.25;
      const radius = toRect.height <= 60 ? "9999px" : "var(--radius-3xl)";
      const animation = element.animate(
        [
          {
            clipPath: `inset(${topInset}px ${rightInset}px ${bottomInset}px ${leftInset}px round ${radius})`,
            transform: `translate3d(0, ${dy}px, 0)`,
            opacity: 0.9,
          },
          {
            clipPath: `inset(0px 0px 0px 0px round ${radius})`,
            transform: "translate3d(0, 0, 0)",
            opacity: 1,
          },
        ],
        {
          duration: MORPH_DURATION_MS,
          easing: MORPH_EASING,
        },
      );
      animationRef.current = animation;
      animation.onfinish = () => {
        if (animationRef.current === animation) animationRef.current = null;
      };
      return () => {
        animation.cancel();
        if (animationRef.current === animation) animationRef.current = null;
      };
    }

    const dx = Math.max(-48, Math.min(48, fromRect.right - toRect.right));
    const dy = Math.max(-24, Math.min(24, fromRect.bottom - toRect.bottom));
    const animation = element.animate(
      [
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.94)`,
          opacity: 0.85,
        },
        {
          transform: "translate3d(0, 0, 0) scale(1)",
          opacity: 1,
        },
      ],
      {
        duration: MORPH_DURATION_MS,
        easing: MORPH_EASING,
      },
    );
    animationRef.current = animation;
    animation.onfinish = () => {
      if (animationRef.current === animation) animationRef.current = null;
    };
    return () => {
      animation.cancel();
      if (animationRef.current === animation) animationRef.current = null;
    };
  }, [props.mode.kind, ownerWindow]);

  const triggerLabel = triggerMode
    ? triggerMode.openSettingsPending
      ? gt`Open voice settings`
      : triggerMode.retryPending
        ? gt`Retry transcription`
        : props.rawAudio
          ? gt`Record audio`
          : gt`Start voice input`
    : gt`Start voice input`;

  const statusText =
    morphedMode?.phase === "recovering"
      ? gt`Recovering dictation…`
      : props.voiceState.phase === "transcribing" && props.rawAudio
        ? gt`Saving…`
        : (resolveSpeechPresentation(
            isDownloading ? { ...props.voiceState, phase: "preparing" } : props.voiceState,
            props.rawAudio ? null : props.download,
            m,
          ).status ?? gt`Preparing voice input`);

  const compactDraftTrigger = triggerMode?.emphasis === "compact-beside-draft";
  const fullscreenTrigger = props.isFullscreen === true;
  const cancelLabel = isDownloading ? gt`Cancel download` : gt`Cancel dictation`;
  const showsSendAction =
    morphedMode !== null && (morphedMode.phase === "recording" || morphedMode.sendPending);
  const showsStopAction = morphedMode?.canStop === true;
  const showsBothPrimaryActions = showsSendAction && showsStopAction;

  return (
    <div
      ref={dockRef}
      data-chat-dictation-dock={morphedMode ? "morphed-waveform" : "trigger"}
      data-dictation-placement={morphedMode?.placement}
      data-dictation-phase={morphedMode?.phase}
      className={
        morphedMode
          ? cn(
              "flex min-h-[92px] w-full items-center gap-2 rounded-3xl p-2 sm:min-h-[96px] sm:gap-2.5",
              dockGlassSurfaceClassName,
            )
          : cn(
              "relative flex shrink-0",
              fullscreenTrigger ? "self-end" : "self-end sm:self-stretch",
            )
      }
    >
      {morphedMode === null && triggerMode !== null ? (
        <SharedTooltipTrigger
          render={
            <button
              ref={triggerButtonRef}
              type="button"
              data-chat-dictation-dock-trigger="true"
              data-dictation-emphasis={triggerMode.emphasis}
              data-dictation-retry={triggerMode.retryPending ? "true" : undefined}
              aria-label={triggerLabel}
              disabled={triggerMode.disabled}
              onPointerDown={(event) => {
                keyboardActivatedRef.current = false;
                keepFocus(event);
                if (dockRef.current) lastRectRef.current = dockRef.current.getBoundingClientRect();
              }}
              onPointerEnter={!triggerMode.disabled ? props.onPrewarm : undefined}
              onFocus={!triggerMode.disabled ? props.onPrewarm : undefined}
              onClick={(event) => {
                if (triggerMode.disabled) return;
                keyboardActivatedRef.current =
                  event.detail === 0 ||
                  ownerWindow.document.activeElement === triggerButtonRef.current;
                if (dockRef.current) lastRectRef.current = dockRef.current.getBoundingClientRect();
                if (triggerMode.openSettingsPending) props.onOpenSettings();
                else props.onStart();
              }}
              className={cn(
                "group/dictation-trigger flex shrink-0 cursor-pointer flex-col items-center justify-center gap-1 text-foreground outline-none transition-[transform,background-color,border-color,color] duration-150 hover:bg-accent/55 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none",
                dockGlassSurfaceClassName,
                fullscreenTrigger
                  ? "h-14 w-[76px] rounded-full sm:h-16 sm:w-[88px] sm:rounded-2xl"
                  : cn(
                      compactDraftTrigger ? "size-14 rounded-full" : "h-14 w-[68px] rounded-full",
                      "sm:h-auto sm:min-h-[76px] sm:max-h-[120px] sm:w-[84px] sm:self-stretch sm:rounded-2xl md:w-[88px]",
                    ),
                triggerMode.retryPending && "border-primary/45 bg-primary/10 text-primary",
              )}
            />
          }
          label={
            <div>
              {triggerLabel}
              {props.shortcutLabel && !triggerMode.openSettingsPending
                ? ` (${props.shortcutLabel})`
                : ""}
            </div>
          }
        >
          {triggerMode.openSettingsPending ? (
            <SettingsIcon aria-hidden="true" className="size-6 sm:size-7" />
          ) : (
            <MicIcon aria-hidden="true" className="size-6 sm:size-7" />
          )}
          {props.shortcutLabel && !triggerMode.openSettingsPending ? (
            <span
              dir="ltr"
              aria-hidden="true"
              className="hidden max-w-full truncate px-1 text-3xs leading-none font-medium text-muted-foreground/85 sm:block"
            >
              {props.shortcutLabel}
            </span>
          ) : null}
        </SharedTooltipTrigger>
      ) : morphedMode !== null ? (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            {morphedMode.canCancel ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    ref={cancelButtonRef}
                    type="button"
                    size="icon-xl"
                    variant="ghost"
                    aria-label={cancelLabel}
                    onPointerDown={keepFocus}
                    onClick={isDownloading ? props.onCancelDownload : props.onCancel}
                    className="size-11 shrink-0"
                  />
                }
                label={
                  isDownloading ? (
                    cancelLabel
                  ) : (
                    <>
                      <div>{cancelLabel}</div>
                      <div>{gt`Esc discards the recording`}</div>
                    </>
                  )
                }
              >
                <XIcon aria-hidden="true" />
              </SharedTooltipTrigger>
            ) : null}

            <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1">
              {morphedMode.showsLiveBars ? (
                <>
                  <ComposerDictationLevel ownerKey={props.ownerKey} live size="dock" />
                  <span
                    aria-live="off"
                    className="shrink-0 text-xs leading-none font-medium tabular-nums text-muted-foreground sm:text-sm"
                  >
                    {elapsedText}
                  </span>
                </>
              ) : morphedMode.holdsDimmedWaveform ? (
                <>
                  <ComposerDictationLevel ownerKey={props.ownerKey} live={false} size="dock" />
                  <div role="status" className="flex min-w-0 max-w-full items-center gap-1.5">
                    {!morphedMode.sendPending ? (
                      <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
                    ) : null}
                    <span className="min-w-0 max-w-44 truncate text-xs leading-none font-medium text-muted-foreground">
                      {statusText}
                    </span>
                  </div>
                </>
              ) : (
                <div
                  role="status"
                  className="flex min-w-0 flex-1 items-center justify-center gap-2"
                >
                  <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
                  <span className="min-w-0 truncate text-sm font-medium text-muted-foreground">
                    {statusText}
                  </span>
                </div>
              )}
            </div>
          </div>

          {morphedMode.canSkipPostProcessing ? (
            <Button
              type="button"
              size="touch"
              variant="ghost"
              onPointerDown={keepFocus}
              onClick={props.onSkipPostProcessing}
              className="shrink-0"
            >
              {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
            </Button>
          ) : null}

          {showsSendAction || showsStopAction ? (
            <div
              data-chat-dictation-actions="true"
              className={cn(
                "flex shrink-0 items-stretch gap-2",
                showsBothPrimaryActions
                  ? "w-[52%] max-w-[264px]"
                  : "w-[26%] min-w-[80px] max-w-[128px]",
              )}
            >
              {showsSendAction ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      data-chat-dictation-send="true"
                      aria-label={props.sendLabel}
                      aria-busy={morphedMode.sendPending || undefined}
                      disabled={!morphedMode.canSend || morphedMode.sendPending}
                      onPointerDown={keepFocus}
                      onClick={props.onSend}
                      className="flex h-[76px] min-w-0 flex-1 cursor-pointer items-center justify-center rounded-xl border border-primary bg-primary text-primary-foreground shadow-xs outline-none transition-[transform,background-color,opacity] duration-150 hover:bg-primary/90 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-primary-foreground focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none sm:h-[80px]"
                    />
                  }
                  label={props.sendLabel}
                >
                  {morphedMode.sendPending ? (
                    <Spinner aria-hidden size="sm" />
                  ) : props.isRunning && props.isQueuing ? (
                    <ListPlusIcon aria-hidden="true" className="size-6" />
                  ) : props.isRunning ? (
                    <CornerUpRightIcon aria-hidden="true" className="size-6" />
                  ) : (
                    <ArrowUpIcon aria-hidden="true" className="size-6" />
                  )}
                </SharedTooltipTrigger>
              ) : null}

              {showsStopAction ? (
                <SharedTooltipTrigger
                  render={
                    <button
                      ref={stopButtonRef}
                      type="button"
                      data-chat-dictation-stop="true"
                      aria-label={gt`Stop voice input`}
                      onPointerDown={keepFocus}
                      onClick={props.onStop}
                      className="flex h-[76px] min-w-0 flex-1 cursor-pointer items-center justify-center rounded-xl border border-border bg-secondary text-secondary-foreground shadow-xs outline-none transition-[transform,background-color,opacity] duration-150 hover:bg-secondary/80 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none sm:h-[80px]"
                    />
                  }
                  label={
                    <div>
                      {gt`Stop voice input`}
                      {props.shortcutLabel ? ` (${props.shortcutLabel})` : ""}
                    </div>
                  }
                >
                  <StopGlyph className="size-6" />
                </SharedTooltipTrigger>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
