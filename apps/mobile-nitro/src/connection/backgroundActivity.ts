import {
  clientActivityIdentity,
  clientViewConnection,
  createClientViewController,
} from "@t3tools/client-runtime/client-view";
import { BackgroundActivity } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import { Platform } from "nitro-ui-core";

import { currentAppState, onAppStateChange } from "../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../platform/native.ts";

// Same key as apps/mobile's agent-awareness device id; the keychain is per app, so it never shares.
const DEVICE_ID_KEY = "t3code.agent-awareness.device-id";

/** This install's id, as used for relay push registration and background-work leases. */
export function loadDeviceId(): string | null {
  const existing = t3Platform().getSecureItem(DEVICE_ID_KEY);
  return existing?.trim() ? existing : null;
}

/** This install's random id, created on first use and kept in the keychain. */
export function loadOrCreateDeviceId(): string {
  const existing = loadDeviceId();
  if (existing !== null) return existing;
  const created = randomUUID();
  t3Platform().setSecureItem(DEVICE_ID_KEY, created);
  return created;
}

/** This install's clientId sent in background-activity heartbeats. */
export function currentNitroClientId(): string | null {
  const id = loadDeviceId();
  return id === null ? null : `mobile-${id}`;
}

function nitroClientIdentity(target: Parameters<typeof clientViewConnection>[0]) {
  try {
    const build = t3Platform().getAppBuild();
    const deviceName = build.deviceName.trim();
    const lowerName = deviceName.toLowerCase();
    const isIpad = lowerName.includes("ipad");
    const isVision = lowerName.includes("vision");
    const os =
      Platform.OS === "ios" ? (isVision ? "visionOS" : isIpad ? "iPadOS" : "iOS") : "Android";
    const formFactor = isIpad ? "tablet" : "phone";
    return clientActivityIdentity({
      formFactor,
      os,
      osVersion: build.systemVersion,
      deviceName,
      appVersion: build.version,
      connection: clientViewConnection(target),
    });
  } catch {
    return clientActivityIdentity({
      os: Platform.OS === "ios" ? "iOS" : "Android",
      connection: clientViewConnection(target),
    });
  }
}

const nitroVoiceInputActivity = BackgroundActivity.createVoiceInputActivityBridge();
const nitroClientView = createClientViewController({
  windowId: randomUUID,
});

// Match apps/mobile's tighter mobile cadence and lease TTL so stale mobile views expire promptly.
const REPORT_INTERVAL_MS = 25_000;
const LEASE_TTL_MS = 45_000;

export const setNitroVoiceInputActivity = nitroVoiceInputActivity.update;
export const viewNitroThread = nitroClientView.viewThread;
export const recordNitroClientViewGesture = nitroClientView.recordGesture;
export const touchNitroClientView = nitroClientView.touch;

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "mobile",
  clientId: Effect.sync(() => {
    try {
      return `mobile-${loadOrCreateDeviceId()}`;
    } catch {
      return "ephemeral-mobile-client";
    }
  }),
  appState: { current: currentAppState, onChange: onAppStateChange },
  identity: nitroClientIdentity,
  voiceInput: nitroVoiceInputActivity,
  clientView: nitroClientView,
  reportIntervalMs: REPORT_INTERVAL_MS,
  leaseTtlMs: LEASE_TTL_MS,
});

export const layerObserver = activity.layerObserver;
export const layerReporter = activity.layerReporter;
