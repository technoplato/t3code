import { describe, expect, it, vi } from "@effect/vitest";

import {
  microphoneOrder,
  preferredMicrophoneInput,
  probeAvailableMicrophones,
  rememberMicrophones,
} from "./microphonePriority.ts";

describe("microphonePriority", () => {
  it("builds default orders for iOS (with CarPlay) and Android (without CarPlay)", () => {
    expect(microphoneOrder([], "ios")).toEqual([
      { kind: "wired" },
      { kind: "bluetooth" },
      { kind: "builtIn" },
      { kind: "carPlay" },
    ]);
    expect(microphoneOrder([], "android")).toEqual([
      { kind: "wired" },
      { kind: "bluetooth" },
      { kind: "builtIn" },
    ]);
  });

  it("remembers wired and Bluetooth microphones above their generic fallback row", () => {
    const initial = microphoneOrder([], "ios");
    const updated = rememberMicrophones(initial, [
      { uid: "bt-1", name: "AirPods Pro", type: "BluetoothHFP" },
      { uid: "builtin", name: "iPhone Microphone", type: "MicrophoneBuiltIn" },
    ]);
    expect(updated).toEqual([
      { kind: "wired" },
      { kind: "bluetooth", uid: "bt-1", name: "AirPods Pro" },
      { kind: "bluetooth" },
      { kind: "builtIn" },
      { kind: "carPlay" },
    ]);
  });

  it("picks the highest priority connected microphone", () => {
    const order = microphoneOrder(
      [{ kind: "builtIn" }, { kind: "bluetooth", uid: "bt-1", name: "AirPods Pro" }],
      "ios",
    );
    const chosen = preferredMicrophoneInput(
      [
        { uid: "bt-1", name: "AirPods Pro", type: "BluetoothHFP" },
        { uid: "builtin", name: "iPhone Microphone", type: "MicrophoneBuiltIn" },
      ],
      order,
    );
    expect(chosen?.uid).toBe("builtin");
  });
});

describe("probeAvailableMicrophones", () => {
  const sampleInputs = [{ uid: "bt-1", name: "AirPods Pro", type: "BluetoothHFP" }] as const;

  it("configures the recording session and releases it before resolving when idle", async () => {
    const events: string[] = [];
    const inputs = await probeAvailableMicrophones({
      isDictationActive: () => false,
      configureRecordingSession: async (allowBluetooth) => {
        events.push(`configure:${allowBluetooth}`);
      },
      availableInputs: () => {
        events.push("availableInputs");
        return sampleInputs;
      },
      releaseRecording: async () => {
        events.push("release");
      },
    });

    expect(inputs).toEqual(sampleInputs);
    expect(events).toEqual(["configure:true", "availableInputs", "release"]);
  });

  it("still releases the recording session when reading inputs throws", async () => {
    const releaseRecording = vi.fn(async () => {});
    await expect(
      probeAvailableMicrophones({
        isDictationActive: () => false,
        configureRecordingSession: async () => {},
        availableInputs: () => {
          throw new Error("no audio hardware");
        },
        releaseRecording,
      }),
    ).rejects.toThrow("no audio hardware");
    expect(releaseRecording).toHaveBeenCalledOnce();
  });

  it("skips configuring and releasing when dictation is already active", async () => {
    const configureRecordingSession = vi.fn(async () => {});
    const releaseRecording = vi.fn(async () => {});
    const inputs = await probeAvailableMicrophones({
      isDictationActive: () => true,
      configureRecordingSession,
      availableInputs: () => sampleInputs,
      releaseRecording,
    });

    expect(inputs).toEqual(sampleInputs);
    expect(configureRecordingSession).not.toHaveBeenCalled();
    expect(releaseRecording).not.toHaveBeenCalled();
  });

  it("does not tear down a dictation session that starts mid-probe", async () => {
    let dictationActive = false;
    const configureEntered = Promise.withResolvers<void>();
    const finishConfigure = Promise.withResolvers<void>();
    const releaseRecording = vi.fn(async () => {});

    const probing = probeAvailableMicrophones({
      isDictationActive: () => dictationActive,
      configureRecordingSession: async () => {
        configureEntered.resolve();
        await finishConfigure.promise;
      },
      availableInputs: () => sampleInputs,
      releaseRecording,
    });

    await configureEntered.promise;
    dictationActive = true;
    finishConfigure.resolve();

    expect(await probing).toEqual(sampleInputs);
    expect(releaseRecording).not.toHaveBeenCalled();
  });
});
