/* oxlint-disable effecttsgo/node-builtin-import -- Tests standalone Node fleet dictation gate utilities. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ACTIVE_DICTATION_FILE_NAME,
  CLIENT_VIEW_FILE_NAME,
  SERVER_RUNTIME_FILE_NAME,
  checkDeviceDictationGate,
  doesClientViewMatchDevice,
  parseMacDictationProcesses,
  readLocalMacProcesses,
} from "./dictation-gate.mjs";
import { createFleetDevices } from "./fleet-config.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-dictation-gate-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, value: unknown): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const devices = createFleetDevices({});
const byId = (id: string) => devices.find((device) => device.id === id)!;

describe("checkDeviceDictationGate", () => {
  it("blocks a target device when active-dictation.json has an unexpired active lease and recovers after lease expiry", async () => {
    const stateDir = makeTempDir();
    const nowMs = 1_800_000_000_000;
    writeJson(NodePath.join(stateDir, ACTIVE_DICTATION_FILE_NAME), {
      version: 1,
      updatedAtMs: nowMs - 2_000,
      serverPid: 4242,
      activeSpeechStreams: 0,
      devices: {
        iphone: {
          active: true,
          phase: "recording",
          clientId: "mobile-iphone-1",
          startedAtMs: nowMs - 10_000,
          leaseExpiresAtMs: nowMs + 35_000,
        },
      },
    });

    const iphoneBusy = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: { fetchFn: null, checkPidAlive: (pid) => pid === 4242 },
    });
    expect(iphoneBusy).toMatchObject({
      busy: true,
      signal: "server-presence",
      phase: "recording",
      clientId: "mobile-iphone-1",
    });

    // Unrelated device (iPad) stays clear.
    const ipadClear = await checkDeviceDictationGate({
      device: byId("ipad"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: { fetchFn: null, checkPidAlive: (pid) => pid === 4242 },
    });
    expect(ipadClear.busy).toBe(false);

    // Once the 45s lease expires (crashed client), the installer is never wedged.
    const iphoneExpired = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      nowMs: nowMs + 40_000,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: { fetchFn: null, checkPidAlive: (pid) => pid === 4242 },
    });
    expect(iphoneExpired.busy).toBe(false);

    // Stale file from a dead server PID never blocks installs either.
    const iphoneDeadPid = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: { fetchFn: null, checkPidAlive: () => false },
    });
    expect(iphoneDeadPid.busy).toBe(false);
  });

  it("checks live loopback GET /api/remote-control/dictation-status and protects M5 during active server speech streams", async () => {
    const stateDir = makeTempDir();
    const nowMs = 1_800_000_000_000;
    writeJson(NodePath.join(stateDir, SERVER_RUNTIME_FILE_NAME), {
      version: 1,
      pid: 9999,
      port: 3773,
    });

    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        version: 1,
        updatedAtMs: nowMs,
        serverPid: 9999,
        activeSpeechStreams: 1,
        devices: {
          "vision-pro": {
            active: true,
            phase: "transcribing",
            clientId: "mobile-vp-1",
            leaseExpiresAtMs: nowMs + 40_000,
          },
        },
      }),
    }));

    const vpResult = await checkDeviceDictationGate({
      device: byId("vision-pro"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: {
        fetchFn: fetchFn as unknown as typeof fetch,
        checkPidAlive: (pid) => pid === 9999,
      },
    });
    expect(vpResult).toMatchObject({
      busy: true,
      signal: "server-presence",
      source: "http",
      phase: "transcribing",
    });

    // Active server speech stream also blocks restarting M5 even if Vision Pro is the dictating device.
    const m5Result = await checkDeviceDictationGate({
      device: byId("m5"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: {
        fetchFn: fetchFn as unknown as typeof fetch,
        checkPidAlive: (pid) => pid === 9999,
        queryControl: async () => ({ ok: false }),
      },
    });
    expect(m5Result).toMatchObject({
      busy: true,
      signal: "server-speech-stream",
      source: "http",
    });
  });

  it("keeps M5 up while another device dictates against its server", async () => {
    const stateDir = makeTempDir();
    const nowMs = 1_800_000_000_000;
    const gateAt = (id: string, atMs: number) =>
      checkDeviceDictationGate({
        device: byId(id),
        stateDir,
        nowMs: atMs,
        tandemLiveDirs: [],
        skipHostProcessProbes: true,
        deps: {
          fetchFn: null,
          checkPidAlive: () => true,
          queryControl: async () => ({ ok: false }),
        },
      });
    for (const key of ["iphone", "client:browser-1"]) {
      writeJson(NodePath.join(stateDir, ACTIVE_DICTATION_FILE_NAME), {
        version: 1,
        updatedAtMs: nowMs,
        serverPid: 4242,
        activeSpeechStreams: 0,
        devices: {
          [key]: {
            active: true,
            phase: "recording",
            clientId: "c",
            leaseExpiresAtMs: nowMs + 30_000,
          },
        },
      });
      expect(await gateAt("m5", nowMs)).toMatchObject({ busy: true, signal: "server-presence" });
      expect((await gateAt("laptop", nowMs)).busy).toBe(false);
      expect((await gateAt("m5", nowMs + 31_000)).busy).toBe(false);
    }
  });

  it("finds the speech helper past 1 MiB of process arguments", () => {
    const psBin = NodePath.join(makeTempDir(), "ps");
    NodeFS.writeFileSync(
      psBin,
      `#!/bin/sh
head -c 3000000 /dev/zero | tr '\\0' 'x'
printf '\\n4242 /opt/t3/t3-apple-speech transcribe\\n'
`,
      { mode: 0o755 },
    );
    const output = readLocalMacProcesses({ psBin });
    expect(output.length).toBeGreaterThan(1024 * 1024);
    expect(parseMacDictationProcesses(output, "")).toMatchObject({ signal: "mac-apple-speech" });
  });

  it("enforces Signal 2 (client-view focused on device + Tandem Michael speech within 20s)", async () => {
    const root = makeTempDir();
    const stateDir = NodePath.join(root, "userdata");
    const liveDir = NodePath.join(root, "Scribe", "live");
    const recDir = NodePath.join(liveDir, "655-phone");
    const nowMs = 1_800_000_050_000;

    writeJson(NodePath.join(stateDir, CLIENT_VIEW_FILE_NAME), {
      version: 1,
      capturedAtMs: nowMs - 5_000,
      leaseExpiresAtMs: nowMs + 35_000,
      clientKind: "mobile",
      deviceName: "Michael's iPhone",
      client: {
        clientId: "mobile-iphone-old",
        formFactor: "phone",
        os: "iOS",
        deviceModel: "iPhone 17 Pro",
        connection: "direct",
      },
      state: "active",
      focused: true,
    });
    writeJson(NodePath.join(recDir, "meta.json"), {
      v: 1,
      id: "rec-phone-1",
      state: "live",
      closedAt: null,
      device: "phone",
      speakers: [
        { id: 18, label: "🎩", his: true },
        { id: 29, label: "🍏", his: false },
      ],
    });
    NodeFS.writeFileSync(
      NodePath.join(recDir, "events.jsonl"),
      [
        JSON.stringify({
          v: 1,
          kind: "segment.final",
          atMs: nowMs - 8_000,
          speaker: "🎩",
          text: "testing dictation gate",
        }),
        JSON.stringify({
          v: 1,
          kind: "segment.final",
          atMs: nowMs - 2_000,
          speaker: "🍏",
          text: "someone else speaking",
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const busy = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      nowMs,
      tandemLiveDirs: [liveDir],
      skipHostProcessProbes: true,
      deps: { fetchFn: null },
    });
    expect(busy).toMatchObject({
      busy: true,
      signal: "client-view-tandem-speech",
      phase: "dictating",
    });

    // After 25 seconds of silence, Signal 2 clears automatically.
    const quiet = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      nowMs: nowMs + 25_000,
      tandemLiveDirs: [liveDir],
      skipHostProcessProbes: true,
      deps: { fetchFn: null },
    });
    expect(quiet.busy).toBe(false);

    // A long sentence counts from its end, and a late write does not make an old one recent.
    const gateWithSegment = async (segment: Record<string, unknown>) => {
      NodeFS.writeFileSync(
        NodePath.join(recDir, "events.jsonl"),
        `${JSON.stringify({ v: 1, kind: "segment.final", speaker: "🎩", ...segment })}\n`,
      );
      return checkDeviceDictationGate({
        device: byId("iphone"),
        stateDir,
        nowMs,
        tandemLiveDirs: [liveDir],
        skipHostProcessProbes: true,
        deps: { fetchFn: null },
      });
    };
    expect(await gateWithSegment({ atMs: nowMs - 40_000, start: 100, end: 135 })).toMatchObject({
      busy: true,
      signal: "client-view-tandem-speech",
    });
    expect(
      await gateWithSegment({
        atMs: nowMs - 600_000,
        start: 100,
        end: 105,
        observedAtMs: nowMs - 1_000,
      }),
    ).toMatchObject({ busy: false });

    // Different device (iPad) does not match iPhone client-view.
    expect(
      doesClientViewMatchDevice(
        JSON.parse(NodeFS.readFileSync(NodePath.join(stateDir, CLIENT_VIEW_FILE_NAME), "utf8")),
        byId("ipad"),
        { nowMs },
      ),
    ).toBe(false);
  });

  it.each(["desktop", "desktop-renderer", "web"])(
    "matches a focused Mac whose client-view.json says %s",
    (clientKind) => {
      const nowMs = 1_800_000_000_000;
      const clientView = {
        version: 1,
        capturedAtMs: nowMs - 5_000,
        leaseExpiresAtMs: nowMs + 35_000,
        clientKind,
        deviceName: "laptop.local",
        client: { clientId: "desktop-1", connection: "direct" },
        state: "active",
        focused: true,
      };
      const installedDevices = [{ id: "laptop", hostnames: ["laptop.local"] }];
      const options = { nowMs, localHostName: "m5.local", installedDevices };
      expect(doesClientViewMatchDevice(clientView, byId("laptop"), options)).toBe(true);
      expect(doesClientViewMatchDevice(clientView, byId("oldmini"), options)).toBe(false);
      expect(doesClientViewMatchDevice(clientView, byId("iphone"), options)).toBe(false);
    },
  );

  it("enforces Signal 3 on local M5 and remote Macs (t3-control status, t3-apple-speech, frontmost DictationIM)", async () => {
    const stateDir = makeTempDir();
    const nowMs = 1_800_000_000_000;

    // 3a. Local M5 desktop control socket reports dictationActive=true.
    const ctrlBusy = await checkDeviceDictationGate({
      device: byId("m5"),
      stateDir,
      nowMs,
      tandemLiveDirs: [],
      skipHostProcessProbes: true,
      deps: {
        fetchFn: null,
        queryControl: async () => ({
          ok: true,
          data: { dictationActive: true, dictation: { active: true, phase: "recording" } },
        }),
      },
    });
    expect(ctrlBusy).toMatchObject({
      busy: true,
      signal: "desktop-control-status",
      phase: "recording",
    });

    // 3b. Local M5 process checks: t3-apple-speech transcribe blocks, available probe ignored; DictationIM requires T3 frontmost.
    expect(
      parseMacDictationProcesses(
        "100 /Applications/T3 Code (Custom).app/Contents/Resources/apple-speech/t3-apple-speech available\n",
        'bundleID="com.apple.Safari"',
      ),
    ).toBeNull();
    expect(
      parseMacDictationProcesses(
        "101 /Applications/T3 Code (Custom).app/Contents/Resources/apple-speech/t3-apple-speech transcribe en-US /tmp/a.wav\n",
        'bundleID="com.apple.Safari"',
      ),
    ).toMatchObject({ busy: true, signal: "mac-apple-speech" });
    expect(
      parseMacDictationProcesses(
        "200 /System/Library/Input Methods/DictationIM.app/Contents/MacOS/DictationIM\n",
        'bundleID="com.apple.Safari"',
      ),
    ).toBeNull();
    expect(
      parseMacDictationProcesses(
        "200 /System/Library/Input Methods/DictationIM.app/Contents/MacOS/DictationIM\n",
        'bundleID="com.technoplato.t3code"',
      ),
    ).toMatchObject({ busy: true, signal: "mac-system-dictation" });

    // 3c. Remote Mac SSH probe reports active dictation via control socket or DictationIM+frontmost.
    const remoteCtrlBusy = await checkDeviceDictationGate({
      device: byId("laptop"),
      stateDir,
      sshHost: "laptop-self",
      nowMs,
      tandemLiveDirs: [],
      deps: {
        fetchFn: null,
        probeRemoteMac: async () => ({
          appleSpeech: 0,
          dictationIm: 0,
          t3Front: 1,
          control: {
            ok: true,
            data: { dictationActive: true, dictation: { active: true, phase: "post-processing" } },
          },
        }),
      },
    });
    expect(remoteCtrlBusy).toMatchObject({
      busy: true,
      signal: "desktop-control-status",
      source: "ssh:laptop-self",
      phase: "post-processing",
    });

    const remoteImBusy = await checkDeviceDictationGate({
      device: byId("oldmini"),
      stateDir,
      sshHost: "oldmini",
      nowMs,
      tandemLiveDirs: [],
      deps: {
        fetchFn: null,
        probeRemoteMac: async () => ({
          appleSpeech: 0,
          dictationIm: 1,
          t3Front: 1,
          control: {},
        }),
      },
    });
    expect(remoteImBusy).toMatchObject({
      busy: true,
      signal: "mac-system-dictation",
      source: "ssh:oldmini",
    });
  });

  it("supports explicit manual-only --force-while-dictating bypass", async () => {
    const stateDir = makeTempDir();
    const nowMs = 1_800_000_000_000;
    writeJson(NodePath.join(stateDir, ACTIVE_DICTATION_FILE_NAME), {
      version: 1,
      updatedAtMs: nowMs,
      serverPid: 4242,
      activeSpeechStreams: 1,
      devices: {
        iphone: {
          active: true,
          phase: "recording",
          clientId: "mobile-iphone-1",
          leaseExpiresAtMs: nowMs + 45_000,
        },
      },
    });

    const forced = await checkDeviceDictationGate({
      device: byId("iphone"),
      stateDir,
      forceWhileDictating: true,
      nowMs,
      deps: { fetchFn: null, checkPidAlive: () => true },
    });
    expect(forced).toMatchObject({ busy: false, bypassed: true });
  });
});
