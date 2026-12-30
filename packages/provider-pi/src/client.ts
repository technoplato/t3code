import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { defineProviderClient } from "@t3tools/provider-core/client";
import { vendorCliInstallCommand } from "@t3tools/shared/vendorCliInstall";

import { PiSettings } from "./settings.ts";

function detectClientInstallPlatform(): "windows" | "linux" {
  const nav = (
    globalThis as {
      readonly navigator?: { readonly platform?: string; readonly userAgent?: string };
    }
  ).navigator;
  return /\bWin(?:32|64|dows)\b/i.test(`${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`)
    ? "windows"
    : "linux";
}

export const piClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("pi"),
  label: "Pi",
  acpRegistryAgentIds: ["pi-acp"],
  settingsSchema: PiSettings,
  installCommand: vendorCliInstallCommand("pi", detectClientInstallPlatform()),
  icon: {
    viewBox: "165.29 165.29 469.43 469.43",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z",
        fillRule: "evenodd",
      },
      { d: "M517.36 400H634.72V634.72H517.36Z" },
    ],
  },
});
