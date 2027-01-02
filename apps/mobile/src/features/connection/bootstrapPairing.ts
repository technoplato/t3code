import { StackActions } from "@react-navigation/native";

import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeBootstrapPairingUrls } from "../../native/vision";
import { pairEnvironment } from "../../state/use-remote-environment-registry";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { runBootstrapPairing } from "./bootstrapPairing.logic";

const PAIRING_FORM_ROUTES = ["ConnectionsNew", "SettingsEnvironmentNew"] as const;

function leavePairingFormIfOpen(): void {
  whenRootNavigationReady(() => {
    const current = rootNavigationRef.getCurrentRoute()?.name;
    if (
      current === undefined ||
      !PAIRING_FORM_ROUTES.includes(current as (typeof PAIRING_FORM_ROUTES)[number])
    ) {
      return;
    }
    if (!rootNavigationRef.canGoBack()) {
      rootNavigationRef.dispatch(StackActions.replace("Home"));
    } else {
      leaveSettingsPage(rootNavigationRef, workspaceHasColumns(), "SettingsEnvironments");
    }
  });
}

/**
 * Pairs any launch-environment pairing URLs provided by a paired developer host (`devicectl -e`).
 * Safe in Release builds because only CoreDevice/Xcode developer launches can set process env vars.
 */
export function installBootstrapPairing(): () => void {
  let cancelled = false;
  void runBootstrapPairing({
    consumeUrls: consumeBootstrapPairingUrls,
    pair: (url) => pairEnvironment(url, undefined, { allowAddRouteToExisting: true }),
    onPaired: () => {
      if (!cancelled) {
        leavePairingFormIfOpen();
      }
    },
    onFailure: (failure) => {
      console.warn(
        "[bootstrapPairing] Failed to pair bootstrap route:",
        failure.url,
        failure.error,
      );
    },
  });
  return () => {
    cancelled = true;
  };
}
