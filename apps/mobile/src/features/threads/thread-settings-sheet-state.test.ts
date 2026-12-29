import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";

import type { ModelOption } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { modelOptionMemoryAtom } from "../../state/use-composer-drafts";
import {
  rememberModelOptions,
  withRememberedModelOptions,
} from "../../state/use-model-option-memory";
import {
  canCommitPendingModel,
  favoriteCatalogModels,
  mostRemainingOrder,
  pendingModelAfterPress,
  pendingModelForLogin,
  searchCatalogModels,
} from "./thread-settings-sheet-state";

function modelOption(
  model: string,
  options: ReadonlyArray<ProviderOptionSelection> = [],
): ModelOption {
  return {
    key: `codex:${model}`,
    slug: model,
    label: model,
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: false,
    isLegacy: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
          currentValue: "medium",
        },
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select",
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "priority", label: "Fast" },
          ],
          currentValue: "default",
        },
      ],
    },
    selection: {
      instanceId: ProviderInstanceId.make("codex"),
      model,
      options,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  appAtomRegistry.set(modelOptionMemoryAtom, {});
});

describe("thread settings sheet state", () => {
  it("excludes a retired selection from the visible favorites", () => {
    const retired = { ...modelOption("old"), isRetired: true };
    expect(
      favoriteCatalogModels(
        [{ providerKey: "codex", providerLabel: "Codex", models: [retired, modelOption("new")] }],
        new Set([retired.key]),
      ),
    ).toEqual([]);
  });

  it("restores remembered options when switching models", () => {
    const remembered = [
      { id: "effort", value: "high" },
      { id: "serviceTier", value: "priority" },
    ];
    const pressed = modelOption("gpt-other");
    rememberModelOptions({ ...pressed.selection, options: remembered });

    const pending = pendingModelAfterPress({
      pressed,
      pressedIsApplied: false,
      restoreSelection: withRememberedModelOptions,
    });

    expect(pending?.selection).toEqual({ ...pressed.selection, options: remembered });
    const preview = getProviderOptionDescriptors({
      caps: pressed.capabilities!,
      selections: pending?.selection.options,
    });
    expect(preview.map(({ id, currentValue }) => ({ id, value: currentValue }))).toEqual(
      remembered,
    );
    expect(pending?.selection).toEqual(withRememberedModelOptions(pressed.selection));
  });

  it("cannot select a model after sign-out removes it from the catalog", () => {
    const pending = modelOption("gemini-native");
    const group = { providerKey: "codex", providerLabel: "Codex", models: [pending] };

    expect(canCommitPendingModel(pending, [group])).toBe(true);
    expect(canCommitPendingModel(pending, [])).toBe(false);
    expect(
      canCommitPendingModel(pending, [
        {
          ...group,
          models: [{ ...pending, isUnavailable: true }],
        },
      ]),
    ).toBe(false);
  });

  it("finds legacy models by search without enabling Show legacy models", () => {
    const current = modelOption("gpt-next");
    const legacy = { ...modelOption("claude-opus-4-8"), label: "Claude Opus 4.8", isLegacy: true };
    const groups = [{ providerKey: "codex", providerLabel: "Codex", models: [current, legacy] }];
    expect(
      searchCatalogModels(groups, "Claude Opus 4.8", new Set()).map((model) => model.label),
    ).toEqual(["Claude Opus 4.8"]);
  });
  it("orders the logins of the selected model by quota left and carries its options over", () => {
    const now = Date.parse("2026-03-10T12:00:00.000Z");
    const login = (instance: string, model: string, driver = "claudeAgent"): ModelOption => ({
      ...modelOption(model),
      key: `${instance}:${model}`,
      providerKey: instance,
      providerLabel: instance,
      providerDriver: driver,
      selection: { instanceId: ProviderInstanceId.make(instance), model },
    });
    const group = (instance: string, models: ReadonlyArray<ModelOption>) => ({
      providerKey: instance,
      providerLabel: instance,
      models,
    });
    const limits = (instance: string, sessionUsed: number, weeklyUsed: number) => ({
      instanceId: ProviderInstanceId.make(instance),
      driver: ProviderDriverKind.make("claudeAgent"),
      auth: {},
      models: [{ slug: "fable" }, { slug: "opus" }],
      usageLimits: {
        checkedAt: "2026-03-10T11:59:00.000Z",
        windows: [
          { id: "five_hour", kind: "session" as const, label: "Session", usedPercent: sessionUsed },
          { id: "seven_day", kind: "weekly" as const, label: "Weekly", usedPercent: weeklyUsed },
        ],
      },
    });
    const selected = {
      ...login("low", "fable"),
      selection: {
        ...login("low", "fable").selection,
        options: [{ id: "effort", value: "high" }],
      },
    };
    const order = mostRemainingOrder({
      groups: [
        group("codex", [login("codex", "fable", "codex")]),
        group("low", [login("low", "opus"), selected]),
        group("spent", [login("spent", "fable")]),
        group("unread", [login("unread", "fable")]),
        group("high", [login("high", "fable")]),
        group("other-model", [login("other-model", "opus")]),
      ],
      selected,
      providers: [limits("low", 10, 80), limits("spent", 100, 5), limits("high", 30, 40)],
      now,
    });

    expect(order.groups.map((entry) => entry.providerKey)).toEqual([
      "high",
      "low",
      "unread",
      "spent",
      "codex",
      "other-model",
    ]);
    expect(order.choice?.key).toBe("high:fable");
    rememberModelOptions({
      instanceId: ProviderInstanceId.make("high"),
      model: "fable",
      options: [{ id: "effort", value: "medium" }],
    });
    expect(
      pendingModelForLogin({
        login: order.choice!,
        current: selected,
        restoreSelection: withRememberedModelOptions,
      }).selection,
    ).toEqual({
      instanceId: "high",
      model: "fable",
      options: [{ id: "effort", value: "high" }],
    });
    expect(
      pendingModelForLogin({
        login: order.choice!,
        current: login("low", "fable"),
        restoreSelection: withRememberedModelOptions,
      }).selection.options,
    ).toEqual([{ id: "effort", value: "medium" }]);
  });
});
