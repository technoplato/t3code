import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { registerCommands } from "../../shortcuts/dispatcher";
import { ProviderModelPicker } from "./ProviderModelPicker";

it("keeps each registry image when adding a model from another ACP agent", async () => {
  const icons = [
    "https://cdn.agentclientprotocol.com/registry/icons/picker-explicit.svg",
    "https://cdn.agentclientprotocol.com/registry/v1/latest/picker-by-id.svg",
  ];
  const cache = await caches.open("t3-acp-registry-icons-v1");
  await using _cachedIcons = {
    async [Symbol.asyncDispose]() {
      await Promise.all(icons.map((url) => cache.delete(url)));
    },
  };
  for (const [index, url] of icons.entries()) {
    await cache.put(
      url,
      new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${11 + index * 6}" height="10"><path d="M0 0h10v10H0z"/></svg>`,
        { headers: { "content-type": "image/svg+xml" } },
      ),
    );
  }
  const entries = deriveProviderInstanceEntries(
    ["First", "Second"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: `${name} agent`,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  ).map((entry, index) => ({
    ...entry,
    ...(index === 0 ? { acpRegistryIconUrl: icons[0] } : { acpRegistryAgentId: "picker-by-id" }),
  }));
  const first = { instanceId: entries[0]!.instanceId, model: "first" };
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function Picker() {
    const [selection, setSelection] = useState<ReadonlyArray<ModelSelection>>([first]);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={first.instanceId}
        model={first.model}
        {...(selection.length > 1 ? { selectedModels: selection } : {})}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        onToggleModel={(instanceId, model) => setSelection([...selection, { instanceId, model }])}
        onInstanceModelChange={(instanceId, model) => setSelection([{ instanceId, model }])}
      />
    );
  }

  await using screen = await render(<Picker />);
  const imageWidths = () =>
    Array.from(
      screen.container.querySelectorAll<HTMLImageElement>("[data-chat-provider-model-picker] img"),
      (image) => image.naturalWidth,
    );
  await vi.waitFor(() => expect(imageWidths()).toEqual([11]));
  await screen.getByRole("button", { name: "First model", exact: true }).click();
  await page.getByRole("button", { name: "Second agent", exact: true }).click();
  await userEvent.keyboard("{Shift>}");
  try {
    await page.getByRole("option", { name: /Second model/ }).click();
  } finally {
    await userEvent.keyboard("{/Shift}");
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(imageWidths()).toEqual([11, 17]));
});

it("keeps a docked picker open after a pick and hands focus to that model's effort", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      [
        { slug: "original", name: "Original model" },
        { slug: "second", name: "Second model" },
        { slug: "plain", name: "Plain model" },
      ],
    ],
  ]);
  // The last level is the selected one; "plain" has no effort to pick.
  const levels: Record<string, ReadonlyArray<string>> = {
    original: ["Low", "High"],
    second: ["Medium"],
    plain: [],
  };

  function Picker() {
    const [model, setModel] = useState("original");
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
        effortColumn={(levels[model] ?? []).map((level, index, all) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={index === all.length - 1}
            data-effort-row
            data-effort-level
          >
            {level}
          </button>
        ))}
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(search).toHaveFocus();

  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();

  await page.getByRole("option", { name: /Plain model/ }).click();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("lists a model reported twice by one provider once, with contiguous jump shortcuts", async () => {
  const instanceId = ProviderInstanceId.make("claude");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      ["a", "b", "c", "c", "d", "d"].map((slug) => ({
        slug,
        name: `Model ${slug.toUpperCase()}`,
      })),
    ],
  ]);
  const keybindings = compileResolvedKeybindingsConfig(
    ([1, 2, 3, 4, 5, 6] as const).map((index) => ({
      key: `mod+${index}`,
      command: `modelPicker.jump.${index}` as const,
      when: "modelPickerOpen",
    })),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Model A/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => [
          row.textContent?.match(/Model [A-Z]/)?.[0],
          row.querySelector("kbd")?.textContent?.slice(-1),
        ]),
    ).toEqual([
      ["Model A", "1"],
      ["Model B", "2"],
      ["Model C", "3"],
      ["Model D", "4"],
    ]),
  );
});

it("opens on the active provider when every favorite belongs to a disabled provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: name === "Codex",
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex, claude] = entries;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: claude!.instanceId, model: "claude" }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Codex model/ })).toBeVisible();
});

it("keeps the touch keyboard down while choosing a provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex] = entries;
  const matchMedia = window.matchMedia.bind(window);
  using _touch = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(pointer: coarse)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : matchMedia(query),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  const popup = search.element().closest('[data-slot="popover-popup"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(popup));

  await page.getByRole("button", { name: /^Claude/ }).click();
  await expect.element(page.getByRole("option", { name: /Claude model/ })).toBeVisible();
  await expect.element(search).not.toHaveFocus();
});

it("lets Mod+Y and Mod+K bubble out of the model picker search input", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "codex", name: "Codex model", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
  ]);
  const [codex] = entries;
  const triggered: string[] = [];
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+y", command: "navigation.history", when: "!terminalFocus" },
    { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
  ]);
  using _commands = {
    [Symbol.dispose]: registerCommands(
      {
        "navigation.history": (event) => {
          event.preventDefault();
          triggered.push("navigation.history");
        },
        "commandPalette.toggle": (event) => {
          event.preventDefault();
          triggered.push("commandPalette.toggle");
        },
      },
      { keybindings: () => keybindings },
    ),
  };

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();

  await userEvent.keyboard("{Control>}y{/Control}{Control>}k{/Control}");

  expect(triggered).toEqual(["navigation.history", "commandPalette.toggle"]);
});

it("bundles multiple Google and Anthropic accounts into one curated unified picker without a sidebar", async () => {
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: ProviderInstanceId.make("antigravity_2"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "antigravity-h22",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready" as const,
      auth: {
        status: "authenticated" as const,
        type: "oauth-personal",
        label: "Google account",
      },
      checkedAt: "2026-12-17T12:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: {} },
        { slug: "gemini-4-carbon", name: "Gemini 4 Carbon", isCustom: false, capabilities: {} },
        { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", isCustom: false, capabilities: {} },
      ],
      usageLimits: {
        checkedAt: "2026-12-17T12:00:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: 100,
            resetsAt: "2099-12-19T12:00:00.000Z",
          },
        ],
      },
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("antigravity_sl"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "antigravity-sl",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready" as const,
      auth: {
        status: "authenticated" as const,
        type: "oauth-personal",
        label: "Google account",
      },
      checkedAt: "2026-12-17T12:00:00.000Z",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: {} },
        { slug: "gemini-4-carbon", name: "Gemini 4 Carbon", isCustom: false, capabilities: {} },
        { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", isCustom: false, capabilities: {} },
      ],
      usageLimits: {
        checkedAt: "2026-12-17T12:00:00.000Z",
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: 5,
            resetsAt: "2099-12-24T12:00:00.000Z",
          },
        ],
      },
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("claude_sl"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude SL",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready" as const,
      auth: {
        status: "authenticated" as const,
        type: "Claude Ultra",
        label: "Claude Ultra Subscription",
      },
      checkedAt: "2026-12-17T12:00:00.000Z",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: {} },
        { slug: "claude-fable-5-2", name: "Claude Fable 5.2", isCustom: false, capabilities: {} },
        { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5", isCustom: false, capabilities: {} },
        { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", isCustom: false, capabilities: {} },
      ],
      usageLimits: {
        checkedAt: "2026-12-17T12:00:00.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: 51,
            resetsAt: "2099-12-18T12:00:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly" as const,
            label: "Fable",
            usedPercent: 99,
            resetsAt: "2099-12-18T12:00:00.000Z",
          },
        ],
      },
      slashCommands: [],
      skills: [],
    },
  ]);

  const picked: Array<{ instanceId: ProviderInstanceId; model: string }> = [];
  await using screen = await render(
    <ProviderModelPicker
      environmentId={EnvironmentId.make("unified-test-env")}
      activeInstanceId={entries[0]!.instanceId}
      model="gemini-4-neon"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={(instanceId, model) => picked.push({ instanceId, model })}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();

  expect(document.querySelector("[data-model-picker-sidebar]")).toBeNull();
  const googleHeader = document.querySelector('[data-unified-group-header="unified:antigravity"]');
  expect(googleHeader?.textContent).toContain("Google");
  expect(googleHeader?.textContent).toContain("2 Ultra");
  expect(googleHeader?.textContent).toContain("95%");
  const anthropicHeader = document.querySelector(
    '[data-unified-group-header="unified:claudeAgent"]',
  );
  expect(anthropicHeader?.textContent).toContain("Anthropic");
  expect(anthropicHeader?.textContent).toContain("1 Ultra");
  expect(anthropicHeader?.textContent).toContain("49%");
  await expect.element(page.getByRole("option", { name: /Gemini 4 Neon/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Gemini 4 Carbon/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Gemini 4 Hydrogen/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Claude Opus 5.5/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Claude Fable 5.2/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Claude Haiku 5.5/ })).toBeVisible();

  await page.getByRole("option", { name: /Claude Fable 5.2/ }).click();
  expect(picked).toEqual([
    { instanceId: ProviderInstanceId.make("claude_sl"), model: "claude-fable-5-2" },
  ]);
});
