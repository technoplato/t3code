import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
} from "@t3tools/contracts/readAloud";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createNitroSpeechPlayback,
  pickInstalledLocalSynthesisModel,
  type NitroAudioPlayerLike,
  type NitroAudioPlayerStatus,
} from "./playback.logic.ts";

function makeFakePlayer() {
  let onStatus: ((status: NitroAudioPlayerStatus) => void) | undefined;
  const player: NitroAudioPlayerLike = {
    load: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    release: vi.fn(),
    setOnStatus: vi.fn((listener) => {
      onStatus = listener;
    }),
  };
  return {
    player,
    emit(status: NitroAudioPlayerStatus) {
      onStatus?.(status);
    },
  };
}

describe("pickInstalledLocalSynthesisModel", () => {
  it("prefers an installed default model, then recommended, then first installed", () => {
    expect(pickInstalledLocalSynthesisModel(EMPTY_SPEECH_SYNTHESIS_CATALOG)).toBeNull();
    expect(
      pickInstalledLocalSynthesisModel({
        ...EMPTY_SPEECH_SYNTHESIS_CATALOG,
        defaultModel: "default-model",
        models: [
          {
            id: "other",
            name: "Other",
            voices: [],
            install: { state: "installed", size: 10 },
          },
          {
            id: "default-model",
            name: "Default",
            voices: [],
            install: { state: "installed", size: 10 },
          },
        ],
      }),
    ).toBe("default-model");
    expect(
      pickInstalledLocalSynthesisModel({
        ...EMPTY_SPEECH_SYNTHESIS_CATALOG,
        defaultModel: "not-installed",
        models: [
          {
            id: "not-installed",
            name: "Missing",
            voices: [],
            install: { state: "downloadable", size: 10 },
          },
          {
            id: "first",
            name: "First",
            voices: [],
            install: { state: "installed", size: 10 },
          },
          {
            id: "rec",
            name: "Recommended",
            voices: [],
            recommended: true,
            install: { state: "installed", size: 10 },
          },
        ],
      }),
    ).toBe("rec");
  });
});

describe("createNitroSpeechPlayback", () => {
  const settings = {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "local" as const,
    environmentId: EnvironmentId.make("host"),
  };

  function makeEnvironmentSpeech() {
    return vi.fn(async () => ({
      url: "https://host.test/audio?token=1",
      urlAt: (seconds: number) => `https://host.test/audio?token=1&from=${seconds}`,
      rate: (speed: number) => speed,
      timedWords: () => ({
        subscribe: () => () => {},
        followLevels: () => () => {},
        refresh: vi.fn(),
        stop: vi.fn(),
        secondsAt: (at: number) => (at >= 0 ? at * 0.5 : undefined),
      }),
    }));
  }

  it("defers play until isLoaded arrives and resolves finished on didJustFinish", async () => {
    const fake = makeFakePlayer();
    const startEnvironmentSpeech = makeEnvironmentSpeech();
    const playback = await createNitroSpeechPlayback({
      text: "Hello world.",
      settings,
      signal: new AbortController().signal,
      startEnvironmentSpeech,
      makePlayer: () => fake.player,
      pauseController: vi.fn(),
      readAppState: () => "active",
      watchAppState: () => () => {},
      isAndroid: true,
    });

    expect(fake.player.load).toHaveBeenCalledWith("https://host.test/audio?token=1");
    await playback.play();
    expect(fake.player.play).not.toHaveBeenCalled();

    fake.emit({
      isLoaded: true,
      playing: false,
      currentTime: 0,
      duration: 2,
      didJustFinish: false,
      error: undefined,
    });
    expect(fake.player.play).toHaveBeenCalledTimes(1);

    fake.emit({
      isLoaded: true,
      playing: false,
      currentTime: 2,
      duration: 2,
      didJustFinish: true,
      error: undefined,
    });
    await expect(playback.finished).resolves.toBeUndefined();

    playback.stop();
    expect(fake.player.release).toHaveBeenCalledTimes(1);
    expect(fake.player.setOnStatus).toHaveBeenLastCalledWith(undefined);
  });

  it("pauses on background when backgroundPlayback is disabled and keeps playing when enabled", async () => {
    const fake = makeFakePlayer();
    const pauseController = vi.fn();
    let appStateListener: ((state: string) => void) | undefined;
    const playback = await createNitroSpeechPlayback({
      text: "Background check.",
      settings: { ...settings, backgroundPlayback: false },
      signal: new AbortController().signal,
      startEnvironmentSpeech: makeEnvironmentSpeech(),
      makePlayer: () => fake.player,
      pauseController,
      readAppState: () => "active",
      watchAppState: (listener) => {
        appStateListener = listener;
        return () => {};
      },
      isAndroid: false,
    });

    appStateListener?.("background");
    expect(pauseController).toHaveBeenCalledTimes(1);
    playback.stop();

    const fakeBg = makeFakePlayer();
    const pauseBg = vi.fn();
    let bgListener: ((state: string) => void) | undefined;
    const playbackBg = await createNitroSpeechPlayback({
      text: "Background enabled.",
      settings: { ...settings, backgroundPlayback: true },
      signal: new AbortController().signal,
      startEnvironmentSpeech: makeEnvironmentSpeech(),
      makePlayer: () => fakeBg.player,
      pauseController: pauseBg,
      readAppState: () => "background",
      watchAppState: (listener) => {
        bgListener = listener;
        return () => {};
      },
      isAndroid: false,
    });

    await playbackBg.play();
    bgListener?.("background");
    expect(pauseBg).not.toHaveBeenCalled();
    playbackBg.stop();
  });

  it("seeks natively on iOS and reloads urlAt on Android unknown-duration streams", async () => {
    const fakeIos = makeFakePlayer();
    const iosPlayback = await createNitroSpeechPlayback({
      text: "Seek test.",
      settings,
      signal: new AbortController().signal,
      startEnvironmentSpeech: makeEnvironmentSpeech(),
      makePlayer: () => fakeIos.player,
      pauseController: vi.fn(),
      readAppState: () => "active",
      watchAppState: () => () => {},
      isAndroid: false,
    });
    iosPlayback.words?.(() => {});
    expect(iosPlayback.seek?.(4)).toBe(true);
    expect(fakeIos.player.seek).toHaveBeenCalledWith(2);
    iosPlayback.stop();

    const fakeAndroid = makeFakePlayer();
    const androidPlayback = await createNitroSpeechPlayback({
      text: "Seek test.",
      settings,
      signal: new AbortController().signal,
      startEnvironmentSpeech: makeEnvironmentSpeech(),
      makePlayer: () => fakeAndroid.player,
      pauseController: vi.fn(),
      readAppState: () => "active",
      watchAppState: () => () => {},
      isAndroid: true,
    });
    androidPlayback.words?.(() => {});
    expect(androidPlayback.seek?.(4)).toBe(true);
    expect(fakeAndroid.player.load).toHaveBeenLastCalledWith(
      "https://host.test/audio?token=1&from=2",
    );
    androidPlayback.stop();
  });
});
