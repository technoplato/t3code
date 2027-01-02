import "~/index.css";

import {
  resolveDictationDockMode,
  type DictationDockInput,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";

import { ComposerDictationMorphDock } from "./ComposerDictationMorphDock";

function setup() {
  return {
    ownerKey: "thread-1",
    recordingStartedAt: null as number | null,
    download: null,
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
      recordingStartedAt={input.recordingStartedAt ?? callbacks.recordingStartedAt}
    />
  );
}

describe("ComposerDictationMorphDock", () => {
  it("renders oversized idle trigger and morphs into live canvas waveform with Cancel, Stop, and Send", async () => {
    const callbacks = setup();

    await using screen = await render(renderDock({ phase: "idle" }, callbacks));

    const trigger = screen.getByRole("button", { name: "Start voice input" });
    await expect.element(trigger).toBeVisible();
    expect(trigger.element().getAttribute("data-dictation-emphasis")).toBe("oversized-primary");
    await userEvent.click(trigger);
    expect(callbacks.onStart).toHaveBeenCalledTimes(1);

    using _timers = fakeTimers({ now: 10_000 });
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
    await expect.element(screen.getByText("0:00", { exact: true })).toBeVisible();

    await act(() => {
      vi.advanceTimersByTime(5_000);
    });
    await expect.element(screen.getByText("0:05", { exact: true })).toBeVisible();

    await act(() => {
      (
        screen.getByRole("button", { name: "Stop voice input" }).element() as HTMLButtonElement
      ).click();
    });
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);

    await act(() => {
      (
        screen.getByRole("button", { name: "Submit message" }).element() as HTMLButtonElement
      ).click();
    });
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);

    await act(() => {
      (
        screen.getByRole("button", { name: "Cancel dictation" }).element() as HTMLButtonElement
      ).click();
    });
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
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
});
