import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { MOBILE_THEME_IDS } from "@t3tools/shared/themePalettes";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type ButtonProps = { label: string; disabled?: boolean; onPress: () => void };

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Pressable: ({ children, disabled, onPress }: ButtonProps & { children: ReactNode }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, onPress }: ButtonProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
const server = vi.hoisted((): { providers: unknown; settings: unknown } => ({
  providers: null,
  settings: null,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: (read: () => unknown) => read() }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: () => () => server.providers,
    settingsValueAtom: () => () => server.settings,
  },
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { updateMetadata: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import {
  getMobileThemeVariables,
  themeColorContrastRatio,
  type MobileThemeVariables,
} from "../../lib/mobileTheme";
import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

const DAY_MS = 24 * 60 * 60 * 1000;

function failedThread(
  resetAt: string | null,
  lastErrorCode?: string,
  lastErrorClass = "usage_limit",
): EnvironmentThreadShell {
  return {
    id: "thread-1",
    updatedAt: new Date(0).toISOString(),
    snoozedUntil: null,
    latestRun: { runId: "run-1", completedAt: new Date(0).toISOString() },
    limitRecovery: null,
    runtime: { status: "failed", lastErrorClass, lastErrorCode, usageLimitResetAt: resetAt },
  } as unknown as EnvironmentThreadShell;
}

function themedColor(element: Element, prefix: "bg" | "text", variables: MobileThemeVariables) {
  const color = [...element.classList]
    .filter((name) => name.startsWith(`${prefix}-`))
    .map((name) => variables[`--color-${name.slice(prefix.length + 1)}` as keyof typeof variables])
    .find((value) => value !== undefined);
  if (color === undefined) throw new Error(`No ${prefix} color in "${element.className}".`);
  return color;
}

describe("UsageLimitRecoveryCard", () => {
  it.each(MOBILE_THEME_IDS)("keeps its actions readable on the card in %s", (themeId) => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(new Date(DAY_MS).toISOString())}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    const labels = [...container.querySelectorAll("button > span")];
    expect(labels.map((label) => label.textContent)).toEqual([
      "Resume at reset",
      "Snooze until reset",
    ]);
    for (const appearance of ["light", "dark"] as const) {
      const variables = getMobileThemeVariables(themeId, appearance);
      const card = themedColor(container.firstElementChild!, "bg", variables);
      for (const label of labels) {
        expect(
          themeColorContrastRatio(themedColor(label, "text", variables), card),
          `${appearance}: ${label.textContent}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("says a thread another login can serve is waiting, not when it could have resumed", () => {
    using _state = {
      [Symbol.dispose]: () => {
        vi.useRealTimers();
        server.providers = null;
        server.settings = null;
      },
    };
    vi.useFakeTimers({ now: 0 });
    const resetAt = new Date(DAY_MS).toISOString();
    const driver = ProviderDriverKind.make("antigravity");
    const model = "gemini-4-neon";
    server.providers = ["antigravity", "antigravity_2"].map((instanceId) => ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug: model, name: model, isCustom: false }],
      ...(instanceId === "antigravity"
        ? { routingState: { cooldownUntil: resetAt, cooldownReason: "usage_limit" } }
        : {}),
    }));
    server.settings = {
      ...DEFAULT_SERVER_SETTINGS,
      modelRouting: { ...DEFAULT_SERVER_SETTINGS.modelRouting, enabled: true },
      providerInstances: {
        antigravity: { driver, enabled: true },
        antigravity_2: { driver, enabled: true },
      },
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const thread = {
      ...failedThread(resetAt),
      projectId: "project-1",
      modelSelection: { instanceId: "antigravity", model },
      limitRecovery: { runId: "run-1", resetAt, autoResume: true, model },
    } as unknown as EnvironmentThreadShell;
    act(() =>
      root.render(
        <UsageLimitRecoveryCard thread={thread} environmentId={"env-1" as EnvironmentId} />,
      ),
    );
    expect(container.textContent).toContain("Usage limit reached. Waiting to retry.");
  });

  // Older servers report ChatGPT sharing limits as provider errors and may store a reset.
  it.each([
    [CHATGPT_USAGE_LIMIT_CODE, "usage_limit", null, ["Manage usage"]],
    [CHATGPT_WORKSPACE_USAGE_LIMIT_CODE, "usage_limit", null, ["Copy request for admin"]],
    [
      CHATGPT_USAGE_LIMIT_CODE,
      "usage_limit",
      new Date(DAY_MS).toISOString(),
      ["Manage usage", "Resume at reset", "Snooze until reset"],
    ],
  ])("shows one ChatGPT notice for %s (%s, reset %s)", (code, errorClass, resetAt, actions) => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(resetAt, code, errorClass)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    expect(container.textContent).toContain("ChatGPT usage limit reached");
    expect(container.textContent).not.toContain("did not report a reset time");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
      actions,
    );
  });
});
