import "~/index.css";

import {
  resolveDictationDockMode,
  type DictationDockInput,
  type DictationDockPhase,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { useLayoutEffect, useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";

import { ComposerDictationMorphDock } from "./ComposerDictationMorphDock";

function setup() {
  return {
    ownerKey: "thread-1",
    recordingStartedAt: null as number | null,
    download: null as { downloaded: number; total: number } | null,
    rawAudio: false,
    shortcutLabel: "⌥D",
    isFullscreen: false,
    isRunning: false,
    isQueuing: false,
    sendLabel: "Submit message",
    onStart: vi.fn(),
    onPrewarm: vi.fn(),
    onStop: vi.fn(),
    onCancel: vi.fn(),
    onCancelDownload: vi.fn(),
    onSend: vi.fn(),
    onSkipPostProcessing: vi.fn(),
    onOpenSettings: vi.fn(),
  };
}

function renderDock(
  input: Partial<DictationDockInput> & {
    readonly voiceState?: VoiceInputState;
    readonly recordingStartedAt?: number | null;
    readonly download?: { downloaded: number; total: number } | null;
    readonly onRestoreFocus?: () => void;
  } = {},
  callbacks = setup(),
) {
  const voiceState: VoiceInputState = input.voiceState ?? {
    phase: input.phase === "recovering" ? "transcribing" : (input.phase ?? "idle"),
    error: null,
    errorAction: input.errorAction ?? null,
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
  };
  const mode = resolveDictationDockMode({
    phase: input.phase ?? voiceState.phase,
    errorCode: input.errorCode ?? voiceState.errorCode,
    errorAction: input.errorAction ?? voiceState.errorAction,
    isAvailable: input.isAvailable ?? true,
    isDownloadingModel: input.isDownloadingModel,
    busyElsewhere: input.busyElsewhere,
    disabled: input.disabled,
    hasDraftText: input.hasDraftText ?? false,
    isFullscreen: input.isFullscreen,
    rawAudio: input.rawAudio,
    sendPending: input.sendPending,
    canSendAfterDictation: input.canSendAfterDictation,
    supportsSkipPostProcessing: input.supportsSkipPostProcessing ?? true,
  });
  if (mode.kind === "hidden") {
    throw new Error("Expected visible dock mode in test");
  }
  return (
    <ComposerDictationMorphDock
      {...callbacks}
      mode={mode}
      voiceState={voiceState}
      download={input.download ?? callbacks.download}
      recordingStartedAt={input.recordingStartedAt ?? callbacks.recordingStartedAt}
      onRestoreFocus={input.onRestoreFocus}
    />
  );
}

/**
 * Mirrors ChatComposer's `inert` empty-surface + focus-restore wiring so browser tests verify
 * real focus retention across pointer clicks, keyboard activation, and model downloads.
 */
function ComposerWithDictationHarness(props: {
  readonly initialPhase?: DictationDockPhase;
  readonly isDownloadingModel?: boolean;
  readonly onRegisterSetPhase?: (setPhase: (next: DictationDockPhase) => void) => void;
}) {
  const [phase, setPhase] = useState<DictationDockPhase>(props.initialPhase ?? "idle");
  const { onRegisterSetPhase } = props;
  useLayoutEffect(() => {
    onRegisterSetPhase?.(setPhase);
  }, [onRegisterSetPhase]);
  const [draft, setDraft] = useState("");
  const formRef = useRef<HTMLFormElement | null>(null);
  const editorRef = useRef<HTMLInputElement | null>(null);
  const hadFocusRef = useRef(false);
  const restoreRef = useRef(false);
  const isDownloading = props.isDownloadingModel === true && phase === "idle";

  const mode = resolveDictationDockMode({
    phase,
    isAvailable: true,
    isDownloadingModel: isDownloading,
    hasDraftText: draft.trim().length > 0,
    supportsSkipPostProcessing: true,
  });
  if (mode.kind === "hidden") throw new Error("Expected visible dock mode");

  const isMorphed = mode.kind === "morphed-waveform";
  const isReplacing = isMorphed && mode.placement === "replace-composer";
  const prevMorphedRef = useRef(isMorphed);

  useLayoutEffect(() => {
    const wasMorphed = prevMorphedRef.current;
    prevMorphedRef.current = isMorphed;
    if (isMorphed && !wasMorphed) {
      const active = document.activeElement;
      restoreRef.current =
        hadFocusRef.current || (active !== null && formRef.current?.contains(active) === true);
      return;
    }
    if (!isMorphed && wasMorphed && restoreRef.current) {
      restoreRef.current = false;
      const active = document.activeElement;
      if (
        active === null ||
        active === document.body ||
        (active !== null && formRef.current?.contains(active) === true)
      ) {
        editorRef.current?.focus();
      }
    }
  }, [isMorphed]);

  return (
    <form
      ref={formRef}
      onFocusCapture={() => {
        hadFocusRef.current = true;
      }}
      onBlurCapture={(event) => {
        const related = event.relatedTarget;
        if (!isReplacing && (!(related instanceof Node) || !formRef.current?.contains(related))) {
          hadFocusRef.current = false;
        }
      }}
      className="relative flex items-stretch gap-2"
    >
      <div
        data-testid="composer-surface"
        aria-hidden={isReplacing ? true : undefined}
        inert={isReplacing || undefined}
        className="flex-1"
      >
        <input
          ref={editorRef}
          aria-label="Composer prompt"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </div>
      <div className={isReplacing ? "absolute inset-0 z-20 flex items-center" : undefined}>
        <ComposerDictationMorphDock
          {...setup()}
          mode={mode}
          voiceState={{
            phase: phase === "recovering" ? "transcribing" : phase,
            error: null,
            errorAction: null,
          }}
          download={isDownloading ? { downloaded: 50, total: 100 } : null}
          onStart={() => setPhase("preparing")}
          onStop={() => {
            setDraft((current) => current || "Dictated text");
            setPhase("idle");
          }}
          onCancel={() => setPhase("idle")}
          onCancelDownload={() => setPhase("idle")}
          onSend={() => setPhase("idle")}
          onSkipPostProcessing={() => setPhase("idle")}
          onOpenSettings={() => {}}
          onRestoreFocus={() => {
            restoreRef.current = false;
            editorRef.current?.focus();
          }}
        />
      </div>
    </form>
  );
}

describe("ComposerDictationMorphDock", () => {
  it("renders oversized idle trigger and morphs into live canvas waveform with Stop rightmost after Send", async () => {
    const callbacks = setup();

    await using screen = await render(renderDock({ phase: "idle" }, callbacks));

    const trigger = screen.getByRole("button", { name: "Start voice input" });
    await expect.element(trigger).toBeVisible();
    expect(trigger.element().getAttribute("data-dictation-emphasis")).toBe("oversized-primary");
    await userEvent.click(trigger);
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);

    using _timers = fakeTimers({ now: 17_000 });
    await screen.rerender(
      renderDock(
        {
          phase: "recording",
          recordingStartedAt: 10_000,
        },
        callbacks,
      ),
    );

    const dock = screen.container.querySelector('[data-chat-dictation-dock="morphed-waveform"]');
    expect(dock).not.toBeNull();
    expect(dock?.getAttribute("data-dictation-placement")).toBe("replace-composer");
    expect(screen.container.querySelector("canvas")).not.toBeNull();
    // Computes initial timer from startedAt before paint so remounts never flash 0:00.
    await expect.element(screen.getByText("0:07", { exact: true })).toBeVisible();

    await act(() => {
      vi.advanceTimersByTime(5_000);
    });
    await expect.element(screen.getByText("0:12", { exact: true })).toBeVisible();

    // Safer button order: Send sits immediately left of Stop, with Stop rightmost where Mic sat.
    const buttons = Array.from(dock!.querySelectorAll("button")).map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(buttons).toEqual(["Cancel dictation", "Submit message", "Stop voice input"]);

    // Restore real timers before Playwright pointer interactions so actionability waits resolve.
    vi.useRealTimers();

    await userEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Submit message" }));
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Cancel dictation" }));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it("restores editor focus after inert morph and keeps keyboard focus on Stop across activation", async () => {
    let setHarnessPhase: ((next: DictationDockPhase) => void) | null = null;
    await using screen = await render(
      <ComposerWithDictationHarness
        onRegisterSetPhase={(fn) => {
          setHarnessPhase = fn;
        }}
      />,
    );

    const editor = screen.getByRole("textbox", { name: "Composer prompt" });
    await userEvent.click(editor);
    expect(document.activeElement).toBe(editor.element());

    // Pointer click while editor was focused -> inert engages -> Stop restores focus back to editor.
    await userEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    expect(screen.getByTestId("composer-surface").element().hasAttribute("inert")).toBe(true);
    await act(() => {
      setHarnessPhase?.("recording");
    });
    await userEvent.click(screen.getByRole("button", { name: "Stop voice input" }));
    expect(screen.getByTestId("composer-surface").element().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(editor.element());

    // Keyboard activation of trigger -> focus moves to Cancel then Stop (never body) -> Stop restores focus.
    const trigger = screen.getByRole("button", { name: "Start voice input" });
    (trigger.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel dictation" }).element(),
    );

    await act(() => {
      setHarnessPhase?.("recording");
    });
    const stopButton = screen.getByRole("button", { name: "Stop voice input" }).element();
    expect(document.activeElement).toBe(stopButton);

    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(editor.element());
  });

  it("keeps the empty composer non-inert and editable during first-use model download", async () => {
    await using screen = await render(<ComposerWithDictationHarness isDownloadingModel />);

    const dock = screen.container.querySelector('[data-chat-dictation-dock="morphed-waveform"]');
    expect(dock?.getAttribute("data-dictation-placement")).toBe("dock-with-visible-draft");
    expect(screen.getByTestId("composer-surface").element().hasAttribute("inert")).toBe(false);

    const editor = screen.getByRole("textbox", { name: "Composer prompt" });
    await userEvent.type(editor, "typing while downloading");
    await expect.element(editor).toHaveValue("typing while downloading");
  });

  it("docks without occluding draft text and supports post-processing Skip and recovering", async () => {
    const callbacks = setup();
    await using screen = await render(
      renderDock(
        {
          phase: "recording",
          hasDraftText: true,
          recordingStartedAt: 0,
        },
        callbacks,
      ),
    );

    const dock = screen.container.querySelector('[data-chat-dictation-dock="morphed-waveform"]');
    expect(dock?.getAttribute("data-dictation-placement")).toBe("dock-with-visible-draft");
    expect(screen.container.querySelector("canvas")).not.toBeNull();

    await screen.rerender(
      renderDock(
        {
          phase: "post-processing",
          hasDraftText: true,
          supportsSkipPostProcessing: true,
        },
        callbacks,
      ),
    );
    const skip = screen.getByRole("button", { name: "Skip", exact: true });
    await expect.element(skip).toBeVisible();
    await userEvent.click(skip);
    expect(callbacks.onSkipPostProcessing).toHaveBeenCalledTimes(1);

    await screen.rerender(
      renderDock(
        {
          phase: "recovering",
          hasDraftText: true,
        },
        callbacks,
      ),
    );
    await expect.element(screen.getByText("Recovering dictation…")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Cancel dictation" })).toBeVisible();
  });

  it("highlights retry state and opens voice settings on settings-required errors", async () => {
    const callbacks = setup();
    await using screen = await render(
      renderDock(
        {
          phase: "error",
          errorCode: "transcription-failed",
          errorAction: "retry",
        },
        callbacks,
      ),
    );
    const retryButton = screen.getByRole("button", { name: "Retry transcription" });
    await expect.element(retryButton).toBeVisible();
    expect(retryButton.element().getAttribute("data-dictation-retry")).toBe("true");
    await userEvent.click(retryButton);
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);

    await screen.rerender(
      renderDock(
        {
          phase: "error",
          isAvailable: false,
          errorCode: "microphone-blocked",
          errorAction: "settings",
        },
        callbacks,
      ),
    );
    const settingsButton = screen.getByRole("button", { name: "Open voice settings" });
    await expect.element(settingsButton).toBeVisible();
    await userEvent.click(settingsButton);
    expect(callbacks.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("skips WAAPI morph animations when prefers-reduced-motion is enabled", async () => {
    const callbacks = setup();
    using _matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    using animateSpy = vi.spyOn(Element.prototype, "animate");

    await using screen = await render(renderDock({ phase: "idle" }, callbacks));
    await screen.rerender(renderDock({ phase: "recording", recordingStartedAt: 0 }, callbacks));

    expect(animateSpy).not.toHaveBeenCalled();
  });

  it("renders ~2x-tall bar with ~50% Send+Stop targets at 375/390/402px and caps width cleanly on wide desktop/iPad", async () => {
    const callbacks = setup();

    for (const rowWidth of [351, 366, 378]) {
      await using screen = await render(
        <div style={{ width: `${rowWidth}px` }}>
          {renderDock({ phase: "recording", recordingStartedAt: 0 }, callbacks)}
        </div>,
      );

      const dock = screen.container.querySelector('[data-chat-dictation-dock="morphed-waveform"]')!;
      const cancel = screen.getByRole("button", { name: "Cancel dictation" }).element();
      const send = screen.getByRole("button", { name: "Submit message" }).element();
      const stop = screen.getByRole("button", { name: "Stop voice input" }).element();
      const actions = screen.container.querySelector('[data-chat-dictation-actions="true"]')!;
      const canvas = screen.container.querySelector("canvas")!;

      const dockRect = dock.getBoundingClientRect();
      const cancelRect = cancel.getBoundingClientRect();
      const sendRect = send.getBoundingClientRect();
      const stopRect = stop.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();

      expect(dockRect.height).toBeGreaterThanOrEqual(92);
      expect(cancelRect.width).toBeGreaterThanOrEqual(44);
      expect(cancelRect.height).toBeGreaterThanOrEqual(44);
      expect(sendRect.height).toBeGreaterThanOrEqual(76);
      expect(stopRect.height).toBeGreaterThanOrEqual(76);

      // Send + Stop span ~48-51% of the bar width on phones.
      const share = actionsRect.width / dockRect.width;
      expect(share).toBeGreaterThanOrEqual(0.48);
      expect(share).toBeLessThanOrEqual(0.51);

      // Clean non-overlapping left-to-right layout with Stop rightmost after Send.
      expect(cancelRect.right).toBeLessThanOrEqual(canvasRect.left + 1);
      expect(canvasRect.width).toBeGreaterThanOrEqual(80);
      expect(canvasRect.right).toBeLessThanOrEqual(sendRect.left + 1);
      expect(sendRect.right).toBeLessThanOrEqual(stopRect.left + 1);
      expect(stopRect.right).toBeLessThanOrEqual(dockRect.right + 1);
    }

    // Wide iPad / desktop container caps the Send + Stop action group cleanly.
    await using wideScreen = await render(
      <div style={{ width: "736px" }}>
        {renderDock({ phase: "recording", recordingStartedAt: 0 }, callbacks)}
      </div>,
    );
    const wideActionsRect = wideScreen.container
      .querySelector('[data-chat-dictation-actions="true"]')!
      .getBoundingClientRect();
    const wideSendRect = wideScreen
      .getByRole("button", { name: "Submit message" })
      .element()
      .getBoundingClientRect();
    const wideStopRect = wideScreen
      .getByRole("button", { name: "Stop voice input" })
      .element()
      .getBoundingClientRect();
    expect(wideActionsRect.width).toBeLessThanOrEqual(264.5);
    expect(wideSendRect.width).toBeGreaterThanOrEqual(120);
    expect(wideStopRect.width).toBeGreaterThanOrEqual(120);
  });
});
