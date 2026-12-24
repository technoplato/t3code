import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import * as Device from "expo-device";
import { Platform } from "react-native";

import { isRunningOnVision } from "../native/vision";

export function authClientMetadata(appVersion?: string): AuthClientPresentationMetadata {
  const osMajorVersion = Number.parseInt(Device.osVersion?.split(".")[0] ?? "", 10);
  const runningOnVision = isRunningOnVision();
  const deviceModel = runningOnVision ? "Apple Vision Pro" : Device.modelName?.trim();

  return {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    label: runningOnVision ? "Apple Vision Pro" : "T3 Code Mobile",
    deviceType:
      Device.deviceType === Device.DeviceType.TABLET
        ? "tablet"
        : Device.deviceType === Device.DeviceType.PHONE
          ? "mobile"
          : "unknown",
    ...(runningOnVision
      ? { os: "visionOS" }
      : Platform.OS === "ios"
        ? { os: "iOS" }
        : Platform.OS === "android"
          ? { os: "Android" }
          : {}),
    ...(Number.isFinite(osMajorVersion) && osMajorVersion > 0 ? { osMajorVersion } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    surface: "mobile",
    ...(appVersion ? { appVersion } : {}),
  };
}
