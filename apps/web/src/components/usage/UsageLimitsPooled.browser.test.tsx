import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";
const now = Date.parse("2026-01-01T00:00:00.000Z");

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

function claudeWeekly(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex CLI subscription login to see limits here.",
        ),
      )
      .toBeVisible();
  });
});

function claude(instanceId: string, displayName: string, resetsAt: string): ServerProvider {
  return {
    ...managedChatGpt(instanceId, displayName),
    driver: ProviderDriverKind.make("claudeAgent"),
    usageLimits: {
      checkedAt,
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 20, resetsAt }],
    },
  };
}

describe("UsageLimitsPooled account order", () => {
  it("drags an account onto another to set the manual order", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              claude("claude_late", "Late", "2026-10-25T19:00:00.000Z"),
              claude("claude_soon", "Soon", "2026-10-25T17:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    const onAccountsViewChange = vi.fn();
    await using screen = await render(
      <UsageLimitsPooled
        presentations={presentations}
        now={Date.parse(checkedAt)}
        onAccountsViewChange={onAccountsViewChange}
      />,
    );

    const source = screen.getByRole("button", { name: /^Soon: / }).element() as HTMLElement;
    const target = screen.getByRole("button", { name: /^Late: / }).element() as HTMLElement;
    const from = source.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const mouse = (type: string, clientX: number) =>
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY: from.y + from.height / 2,
      });
    source.dispatchEvent(mouse("mousedown", from.x + from.width / 2));
    // The first move passes the activation distance; the drag only tracks moves after it.
    document.dispatchEvent(mouse("mousemove", from.x + from.width / 2 + 10));
    document.dispatchEvent(mouse("mousemove", to.x + to.width / 2));
    await vi.waitFor(() => expect(target.style.transform).toMatch(/translate3d\(-?[1-9]/));
    document.dispatchEvent(mouse("mouseup", to.x + to.width / 2));

    expect(onAccountsViewChange).toHaveBeenCalledWith({
      sort: "manual",
      hideEmptySessions: false,
      hideEmptyWeeks: false,
      order: ["desk:claude_late", "desk:claude_soon"],
    });
  });

  it("drags a provider section and a card handle to persist custom layout order", async () => {
    const providers: ServerProvider[] = [
      {
        ...claude("claude_main", "Claude Main", "2026-10-25T19:00:00.000Z"),
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 20,
              resetsAt: "2026-10-25T19:00:00.000Z",
            },
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 40,
              resetsAt: "2026-10-30T19:00:00.000Z",
            },
          ],
        },
      },
      {
        ...managedChatGpt("cursor_main", "Cursor Main"),
        driver: ProviderDriverKind.make("cursor"),
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "autoPercentUsed",
              kind: "monthly",
              label: "Auto",
              usedPercent: 10,
            },
          ],
        },
      },
    ];
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers },
        },
      ],
    ]);
    const onAccountsViewChange = vi.fn();
    await using screen = await render(
      <UsageLimitsPooled
        presentations={presentations}
        now={Date.parse(checkedAt)}
        onAccountsViewChange={onAccountsViewChange}
      />,
    );

    const verticalDrag = async (
      source: HTMLElement,
      target: HTMLElement,
      targetNode: HTMLElement,
    ) => {
      const from = source.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      const mouse = (type: string, clientY: number) =>
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: from.x + from.width / 2,
          clientY,
        });
      const step = to.y < from.y ? -10 : 10;
      source.dispatchEvent(mouse("mousedown", from.y + from.height / 2));
      document.dispatchEvent(mouse("mousemove", from.y + from.height / 2 + step));
      document.dispatchEvent(mouse("mousemove", to.y + to.height / 2));
      await vi.waitFor(() =>
        expect(targetNode.style.transform).toMatch(/translate3d\([^,]+,\s*-?[1-9]/),
      );
      document.dispatchEvent(mouse("mouseup", to.y + to.height / 2));
    };

    // Drag the Weekly card up onto the Session card inside Claude.
    const weeklyHandle = screen
      .getByRole("button", { name: "Reorder Weekly" })
      .element() as HTMLElement;
    const sessionHandle = screen
      .getByRole("button", { name: "Reorder Session" })
      .element() as HTMLElement;
    const sessionCardWrapper = sessionHandle.closest(".rounded-lg")!.parentElement as HTMLElement;
    await verticalDrag(weeklyHandle, sessionHandle, sessionCardWrapper);

    expect(onAccountsViewChange).toHaveBeenLastCalledWith({
      sort: "reset",
      hideEmptySessions: false,
      hideEmptyWeeks: false,
      order: [],
      windowOrder: { claudeAgent: ["weekly:seven_day", "session:five_hour"] },
    });

    // Drag the Grok Build section (driver "cursor") up onto Claude provider.
    const cursorHandle = screen
      .getByRole("button", { name: "Reorder Grok Build" })
      .element() as HTMLElement;
    const claudeHandle = screen
      .getByRole("button", { name: "Reorder Claude" })
      .element() as HTMLElement;
    const claudeSectionWrapper = claudeHandle.closest("section")!.parentElement as HTMLElement;
    await verticalDrag(cursorHandle, claudeHandle, claudeSectionWrapper);

    expect(onAccountsViewChange).toHaveBeenLastCalledWith({
      sort: "reset",
      hideEmptySessions: false,
      hideEmptyWeeks: false,
      order: [],
      providerOrder: ["cursor", "claudeAgent"],
    });
  });
});

it.each([
  ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
  ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
  const providers = [
    claudeWeekly("claudeAgent", 88, defaultReset),
    claudeWeekly("claudeAgent_2", 0, secondReset),
  ];
  const entries = deriveProviderInstanceEntries(providers);
  const [defaultBadge, secondBadge] = entries.map((entry) =>
    resolveProviderInstanceInitials(entry, entries),
  );
  expect(defaultBadge).not.toBe(secondBadge);

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        now={now}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />
    </RegistryContext.Provider>,
  );

  const popoverBadge = async (segment: RegExp, left: string) => {
    await screen.getByRole("button", { name: segment }).first().hover();
    // The outgoing segment's panel stays mounted while the shared popover moves.
    const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
    await expect.poll(() => panel()?.textContent).toContain(left);
    return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  };
  expect({
    default: await popoverBadge(/12% left/, "12%"),
    second: await popoverBadge(/100% left/, "100%"),
  }).toEqual({ default: defaultBadge, second: secondBadge });
});
