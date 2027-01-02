import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    connectPress: vi.fn(),
    isFocused: true,
    navigation: {
      canGoBack: () => true,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
    },
    leaveSettingsPage: vi.fn(),
    dialogAlert: vi.fn(),
    haptics: vi.fn(async () => {}),
    runningOnVision: false,
    clipboardText: "",
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn() },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => harness.isFocused,
  useNavigation: () => harness.navigation,
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [null, vi.fn()],
}));
vi.mock("expo-clipboard", () => ({
  getStringAsync: vi.fn(async () => harness.clipboardText),
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../native/vision", () => ({
  IS_RUNNING_ON_VISION: false,
  isRunningOnVision: () => harness.runningOnVision,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.dialogAlert }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions?: ReadonlyArray<{ disabled?: boolean; onPress?: () => void }>;
  }) => (
    <>
      <button
        aria-label="submit"
        disabled={actions?.[0]?.disabled}
        onClick={actions?.[0]?.onPress}
      />
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
  openSettings: vi.fn(),
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: "",
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: vi.fn(),
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

it("splits a pasted pairing link and preserves the code during address edits", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const code = container.querySelector<HTMLInputElement>('input[aria-label="Code"]')!;
    const enter = (input: HTMLInputElement, value: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    enter(code, "manual-code");
    enter(address, "  http://100.82.53.91:3773/pair#token=test-pairing-code\n");
    expect(address.value).toBe("http://100.82.53.91:3773");
    expect(code.value).toBe("test-pairing-code");

    enter(code, "replacement-code");
    for (const value of ["", "100.82.53.92:3773", "http://100.82.53.92:3773/"]) {
      enter(address, value);
      expect(address.value).toBe(value);
      expect(code.value).toBe("replacement-code");
    }
  } finally {
    act(() => root.unmount());
  }
});

it("replaces the QR camera card with clipboard pairing paste on Apple Vision Pro", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  harness.runningOnVision = true;
  harness.clipboardText = "https://dev.tail.ts.net/pair#token=vision-pairing-token";
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    expect(container.textContent).toContain("Paste a pairing URL");
    expect(container.textContent).not.toContain("Scan QR");

    const pasteButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Paste pairing URL"),
    );
    expect(pasteButton).toBeDefined();

    await act(async () => {
      pasteButton!.click();
    });

    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const code = container.querySelector<HTMLInputElement>('input[aria-label="Code"]')!;
    expect(address.value).toBe("https://dev.tail.ts.net");
    expect(code.value).toBe("vision-pairing-token");
  } finally {
    harness.runningOnVision = false;
    harness.clipboardText = "";
    act(() => root.unmount());
  }
});

it("asks before adding a route to an already-saved environment and retries with expectedEnvironmentId on confirmation", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  harness.dialogAlert.mockReset();
  harness.connectPress.mockReset();
  const bigMacId = EnvironmentId.make("env-big-mac");
  harness.connectPress
    .mockResolvedValueOnce({
      ok: false,
      error: "That address claims to be Big Mac, which is already saved.",
      existingEnvironment: { environmentId: bigMacId, label: "Big Mac" },
    })
    .mockResolvedValueOnce({ ok: true, error: null, existingEnvironment: null });

  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    const enter = (input: HTMLInputElement, value: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    enter(address, "https://t3.pisspoursoftware.xyz/#token=secret-one-time-code");
    const submit = container.querySelector<HTMLButtonElement>('button[aria-label="submit"]')!;
    await act(async () => {
      submit.click();
    });

    expect(harness.connectPress).toHaveBeenCalledTimes(1);
    expect(harness.connectPress).toHaveBeenNthCalledWith(
      1,
      "https://t3.pisspoursoftware.xyz/#token=secret-one-time-code",
      undefined,
    );
    expect(harness.dialogAlert).toHaveBeenCalledTimes(1);
    const [title, message, buttons, options] = harness.dialogAlert.mock.calls[0] as [
      string,
      string,
      ReadonlyArray<{ readonly text: string; readonly onPress?: () => void }>,
      { readonly cancelable?: boolean; readonly onDismiss?: () => void } | undefined,
    ];
    expect(title).toBe("Add route to Big Mac?");
    expect(message).toContain("https://t3.pisspoursoftware.xyz");
    expect(message).not.toContain("secret-one-time-code");
    expect(options?.cancelable).toBe(true);
    expect(typeof options?.onDismiss).toBe("function");

    // Dismissing on Android (Back / outside tap) surfaces the error instead of failing silently.
    act(() => {
      options?.onDismiss?.();
    });
    expect(container.textContent).toContain(
      "That address claims to be Big Mac, which is already saved.",
    );

    const confirmButton = buttons.find((button) => button.text === "Add route");
    expect(confirmButton).toBeDefined();
    await act(async () => {
      confirmButton!.onPress?.();
    });

    expect(harness.connectPress).toHaveBeenCalledTimes(2);
    expect(harness.connectPress).toHaveBeenNthCalledWith(
      2,
      "https://t3.pisspoursoftware.xyz/#token=secret-one-time-code",
      bigMacId,
    );
  } finally {
    act(() => root.unmount());
  }
});
