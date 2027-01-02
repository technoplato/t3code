import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentInternalError } from "@t3tools/contracts/environmentHttp";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createNitroSpeechPlayback,
  createNitroSystemPlayback,
  type NitroAudioPlayerLike,
  type NitroAudioPlayerStatus,
  type NitroPlaybackHost,
  type NitroSpeechProgress,
  type NitroSpeechSynthesizerLike,
} from "./playback.logic.ts";
import {
  sortSystemVoices,
  speechModelActionError,
  speechSourceErrorFor,
  speechSourceKey,
} from "./readAloudSettings.logic.ts";

const READY: NitroAudioPlayerStatus = {
  isLoaded: true,
  playing: false,
  currentTime: 0,
  duration: 2,
  didJustFinish: false,
};

function makeHost(overrides: Partial<NitroPlaybackHost> = {}) {
  let onAppState: (state: string) => void = () => {};
  return {
    pauseController: vi.fn(),
    resumeController: vi.fn(),
    readAppState: () => "active",
    watchAppState: (listener: (state: string) => void) => {
      onAppState = listener;
      return () => {};
    },
    isAndroid: false,
    ...overrides,
    enter: (state: string) => onAppState(state),
  };
}

describe("createNitroSpeechPlayback", () => {
  const settings = {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "local" as const,
    environmentId: EnvironmentId.make("host"),
  };

  async function open(options: {
    readonly settings?: Partial<typeof settings>;
    readonly host?: Partial<NitroPlaybackHost>;
  }) {
    let onStatus: ((status: NitroAudioPlayerStatus) => void) | undefined;
    let onSystemControl: ((playing: boolean) => void) | undefined;
    const player = {
      load: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      release: vi.fn(),
      setRate: vi.fn(),
      setBackgroundPlayback: vi.fn(),
      setOnSystemControl: vi.fn((listener) => {
        onSystemControl = listener;
      }),
      setOnStatus: vi.fn((listener) => {
        onStatus = listener;
      }),
    } satisfies NitroAudioPlayerLike;
    const host = makeHost(options.host);
    const playback = await createNitroSpeechPlayback({
      text: "Hello world.",
      settings: { ...settings, ...options.settings },
      signal: new AbortController().signal,
      startEnvironmentSpeech: async () => ({
        url: "https://host.test/audio?token=1",
        urlAt: (seconds: number) => `https://host.test/audio?token=1&from=${seconds}`,
        rate: (speed: number) => speed,
        timedWords: () => ({
          subscribe: () => () => {},
          followLevels: () => () => {},
          refresh: vi.fn(),
          stop: vi.fn(),
          secondsAt: (at: number) => at * 0.5,
        }),
      }),
      makePlayer: () => player,
      host,
    });
    return {
      player,
      host,
      playback,
      report: (status: Partial<NitroAudioPlayerStatus>) => onStatus?.({ ...READY, ...status }),
      systemControl: (playing: boolean) => onSystemControl?.(playing),
    };
  }

  it("starts once the speech has loaded, and ends with it", async () => {
    const { player, playback, report } = await open({});
    const started = vi.fn();
    const play = playback.play().then(started);
    report({ isLoaded: false });
    await Promise.resolve();
    expect(started).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
    report({});
    await play;
    expect(player.play).toHaveBeenCalledTimes(1);
    report({ didJustFinish: true });
    await expect(playback.finished).resolves.toBeUndefined();
    playback.stop();
    expect(player.release).toHaveBeenCalledTimes(1);
  });

  it("does not leave a start waiting when the speech fails to load or is stopped", async () => {
    const failed = await open({});
    const play = failed.playback.play();
    failed.report({ isLoaded: false, error: "offline" });
    await play;
    await expect(failed.playback.finished).rejects.toThrow("Could not play the generated speech.");

    const stopped = await open({});
    const waiting = stopped.playback.play();
    stopped.playback.stop();
    await waiting;
    expect(stopped.player.play).not.toHaveBeenCalled();
  });

  it("follows calls, unplugged headphones and the lock screen", async () => {
    const { host, systemControl } = await open({});
    systemControl(false);
    expect(host.pauseController).toHaveBeenCalledTimes(1);
    systemControl(true);
    expect(host.resumeController).toHaveBeenCalledTimes(1);
  });

  it("plays at the chosen speed, and changes it only where the player can", async () => {
    const stream = await open({});
    expect(stream.player.setRate).toHaveBeenCalledWith(1);
    // The controller reads on from the current word instead.
    expect(stream.playback.setSpeed).toBeUndefined();

    for (const options of [
      { settings: { speed: 1.5 } },
      { settings: { speed: 1.5 }, host: { isAndroid: true } },
      { host: { isAndroid: true } },
    ]) {
      const { player, playback } = await open(options);
      expect(player.setRate).toHaveBeenLastCalledWith(options.settings?.speed ?? 1);
      // iOS has to know the speed before it loads, to download the speech first.
      expect(player.setRate.mock.invocationCallOrder[0]).toBeLessThan(
        player.load.mock.invocationCallOrder[0]!,
      );
      playback.setSpeed?.(2);
      expect(player.setRate).toHaveBeenLastCalledWith(2);
    }
  });

  it("pauses in the background unless background playback is on", async () => {
    const off = await open({ settings: { backgroundPlayback: false } });
    off.host.enter("background");
    expect(off.host.pauseController).toHaveBeenCalledTimes(1);
    expect(off.player.setBackgroundPlayback).not.toHaveBeenCalled();

    const on = await open({
      settings: { backgroundPlayback: true },
      host: { readAppState: () => "background" },
    });
    expect(on.player.setBackgroundPlayback).toHaveBeenCalledWith("T3 Code", "Read aloud");
    on.report({});
    await on.playback.play();
    on.host.enter("background");
    expect(on.host.pauseController).not.toHaveBeenCalled();
    expect(on.player.play).toHaveBeenCalledTimes(1);
  });

  it("seeks within the audio on iOS and reopens an Android stream of unknown length", async () => {
    const ios = await open({});
    ios.playback.words?.(() => {});
    expect(ios.playback.seek?.(4)).toBe(true);
    expect(ios.player.seek).toHaveBeenCalledWith(2);

    const android = await open({ host: { isAndroid: true } });
    android.playback.words?.(() => {});
    android.report({ duration: 0 });
    await android.playback.play();
    // Before the reopened audio plays, its status says it is not playing; a second seek still must.
    for (const at of [4, 6]) {
      expect(android.playback.seek?.(at)).toBe(true);
      expect(android.player.load).toHaveBeenLastCalledWith(
        `https://host.test/audio?token=1&from=${at / 2}`,
      );
      android.report({ isLoaded: false, duration: 0 });
    }
    expect(android.player.play).toHaveBeenCalledTimes(3);
  });
});

describe("createNitroSystemPlayback", () => {
  function open(options: {
    readonly settings?: Partial<typeof DEFAULT_READ_ALOUD_SETTINGS>;
    readonly host?: Partial<NitroPlaybackHost>;
    readonly text?: string;
  }) {
    let onProgress: ((progress: NitroSpeechProgress) => void) | undefined;
    let onInterrupted: (() => void) | undefined;
    const synthesizer = {
      speak: vi.fn<NitroSpeechSynthesizerLike["speak"]>(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      setOnProgress: vi.fn((listener) => {
        onProgress = listener;
      }),
      setOnInterrupted: vi.fn((listener) => {
        onInterrupted = listener;
      }),
    } satisfies NitroSpeechSynthesizerLike;
    const host = makeHost(options.host);
    const playback = createNitroSystemPlayback({
      text: options.text ?? "Hello.",
      settings: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system", ...options.settings },
      synthesizer,
      host,
    });
    const lastUtterance = () => synthesizer.speak.mock.lastCall![0];
    return {
      synthesizer,
      host,
      playback,
      interrupt: () => onInterrupted?.(),
      word: (charIndex: number) =>
        onProgress?.({ utterance: lastUtterance(), charIndex, ended: false, error: "" }),
      end: (error = "", utterance = lastUtterance()) =>
        onProgress?.({ utterance, charIndex: -1, ended: true, error }),
    };
  }

  it("speaks with the chosen voice and speed, and finishes or fails with the engine", async () => {
    const ios = open({ settings: { voice: "samantha", speed: 1.5 } });
    await ios.playback.play();
    expect(ios.synthesizer.speak).toHaveBeenCalledWith(
      expect.any(Number),
      "Hello.",
      "samantha",
      "",
      expect.closeTo(1 + 0.5 / 3, 4),
    );
    ios.end();
    await expect(ios.playback.finished).resolves.toBeUndefined();

    const android = open({
      settings: { speed: 1.5, language: "de" },
      host: { isAndroid: true },
    });
    await android.playback.play();
    expect(android.synthesizer.speak.mock.lastCall?.slice(3)).toEqual(["de", 1.5]);
    android.end("Text to speech failed.");
    await expect(android.playback.finished).rejects.toThrow("Could not read this response.");
  });

  it("pauses and resumes, which on Android speaks on from the last word", async () => {
    const ios = open({ settings: { voice: "ios" } });
    await ios.playback.play();
    ios.playback.pause();
    await ios.playback.play();
    expect(ios.synthesizer.pause).toHaveBeenCalledTimes(1);
    expect(ios.synthesizer.resume).toHaveBeenCalledTimes(1);
    expect(ios.synthesizer.speak).toHaveBeenCalledTimes(1);

    const android = open({
      settings: { voice: "android" },
      host: { isAndroid: true },
      text: "One two three.",
    });
    await android.playback.play();
    android.word(4);
    android.playback.pause();
    await android.playback.play();
    expect(android.synthesizer.speak.mock.lastCall?.[1]).toBe("two three.");
  });

  it("pauses the reading when the system takes the sound away", async () => {
    const { host, playback, interrupt, synthesizer } = open({});
    await playback.play();
    interrupt();
    expect(host.pauseController).toHaveBeenCalledTimes(1);
    playback.stop();
    expect(synthesizer.stop).toHaveBeenCalledTimes(1);
    expect(synthesizer.setOnInterrupted).toHaveBeenLastCalledWith(undefined);
  });

  it("ignores what the engine still reports of an earlier reading", async () => {
    const earlier = open({});
    await earlier.playback.play();
    const stale = earlier.synthesizer.speak.mock.lastCall![0];
    earlier.playback.stop();

    const { playback, end } = open({});
    await playback.play();
    const finished = vi.fn();
    void playback.finished.then(finished);
    end("", stale);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    end();
    await playback.finished;
  });
});

describe("read-aloud settings", () => {
  const local = { environmentId: EnvironmentId.make("host"), provider: "local" as const };

  it("keeps a failed download's reason on its source, and only there", () => {
    const message = speechModelActionError(
      "download",
      new EnvironmentInternalError({
        code: "internal_error",
        reason: "internal_error",
        detail: "The model download server answered with HTTP 503.",
        traceId: "trace-1",
      }),
      mSource,
    );
    expect(message).toBe("The model download server answered with HTTP 503.");
    const error = { source: speechSourceKey(local), message };
    // Another render for the same source, as each catalog reload during the download causes.
    expect(speechSourceErrorFor(error, { ...local })).toBe(message);
    expect(speechSourceErrorFor(error, { ...local, provider: "xai" })).toBe("");
    expect(speechModelActionError("download", new Error("offline"), mSource)).toBe(
      "Could not download the model. Check the environment’s connection and disk space.",
    );
  });

  it("lists the voices of the user's language first", () => {
    const voices = [
      { identifier: "1", name: "Anna", language: "de-DE" },
      { identifier: "2", name: "Zoe", language: "en-US" },
      { identifier: "3", name: "Daniel", language: "en-GB" },
      { identifier: "4", name: "Alex", language: "en-US" },
    ];
    expect(sortSystemVoices(voices, "en-US").map(({ name }) => name)).toEqual([
      "Alex",
      "Zoe",
      "Daniel",
      "Anna",
    ]);
  });
});
