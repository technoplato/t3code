import { RunId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@t3tools/contracts/modelRouting";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveModelSwitchChange,
  resolvePendingHandoff,
  type HandoffTimelineRun,
} from "./handoff.ts";

const from = ProviderInstanceId.make("codex_personal");
const to = ProviderInstanceId.make("claudeAgent");
const run = (
  id: string,
  ordinal: number,
  instanceId: ProviderInstanceId,
  model: string,
): HandoffTimelineRun => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model },
});

const projection = {
  runs: [
    {
      ...run("source", 1, from, "source"),
      status: "completed",
      contextHandoffId: null,
      startedAt: "2026-10-11T00:00:00Z",
    },
  ],
  visibleTurnItems: [{ item: { type: "user_message" } }],
} as unknown as OrchestrationV2ThreadProjection;

describe("pending context handoff", () => {
  it("appears on selection, updates the destination, and disappears on returning", () => {
    expect(resolvePendingHandoff(projection, { instanceId: to, model: "first" }, [])).toEqual({
      from: [{ instanceId: from, model: "source" }],
      to: { instanceId: to, model: "first" },
    });
    expect(
      resolvePendingHandoff(projection, { instanceId: to, model: "second" }, [])?.to.model,
    ).toBe("second");
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "source" }, [])).toBeNull();
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "other" }, [])).toBeNull();
  });

  it("is none for a fresh session until its run starts", () => {
    const selection = { instanceId: to, model: "first" };
    // Armed by /clear, before the send.
    expect(resolvePendingHandoff(projection, selection, [], true)).toBeNull();
    const fresh = {
      ...run("fresh", 2, to, "first"),
      status: "starting",
      contextHandoffId: null,
      startedAt: null,
      freshContext: true,
    };
    const sent = {
      ...projection,
      runs: [...projection.runs, fresh],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(sent, selection, [])).toBeNull();
    // Cancelled before it started, it sent nothing, so the old conversation is still handed off.
    const cancelled = {
      ...projection,
      runs: [...projection.runs, { ...fresh, status: "cancelled" }],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(cancelled, selection, [])?.from).toEqual([
      { instanceId: from, model: "source" },
    ]);
    // A scheduled task's fresh run leaves the thread's conversation to hand off.
    const scheduled = {
      runs: sent.runs,
      visibleTurnItems: [
        ...projection.visibleTurnItems,
        { item: { type: "user_message", runId: fresh.id, scheduledTaskId: "task" } },
      ],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(scheduled, selection, [])?.from).toEqual([
      { instanceId: from, model: "source" },
    ]);
    // Once it starts, a switch away from it hands its conversation off as usual.
    const started = {
      ...projection,
      runs: [...projection.runs, { ...fresh, startedAt: "2026-10-11T00:01:00Z" }],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(started, { instanceId: from, model: "source" }, [])?.from).toEqual(
      [{ instanceId: to, model: "first" }],
    );
  });

  it("suppresses phantom pending handoffs between accounts in the same unified routing pool", () => {
    const claudeSub = ProviderInstanceId.make("claude_pp");
    const claudeCredits = ProviderInstanceId.make("claude_credits_pp");
    const claudeIe = ProviderInstanceId.make("claude_ie");
    const antigravity = ProviderInstanceId.make("antigravity_2");
    const claudeProjection = {
      runs: [
        {
          ...run("routed", 1, claudeSub, "claude-opus-5-6"),
          status: "starting",
          contextHandoffId: "handoff-1",
          startedAt: null,
        },
      ],
      visibleTurnItems: [{ item: { type: "user_message" } }],
    } as unknown as OrchestrationV2ThreadProjection;
    const settings = {
      modelRouting: { ...DEFAULT_MODEL_ROUTING_SETTINGS, enabled: true },
      providerInstances: {
        [claudeSub]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
        [claudeCredits]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          routingTier: "credits" as const,
          enabled: true,
        },
        [claudeIe]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
        [antigravity]: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
      },
    };
    const providers = [
      {
        instanceId: claudeSub,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated" },
      },
      {
        instanceId: claudeCredits,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated" },
      },
      {
        instanceId: claudeIe,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated" },
      },
      {
        instanceId: antigravity,
        driver: ProviderDriverKind.make("antigravity"),
        auth: { status: "authenticated" },
      },
    ] as unknown as ReadonlyArray<ServerProvider>;

    // Same unified Anthropic pool (subscription vs credits) -> no pending handoff.
    expect(
      resolvePendingHandoff(
        claudeProjection,
        { instanceId: claudeCredits, model: "claude-opus-5-6" },
        providers,
        false,
        settings,
      ),
    ).toBeNull();
    // Cross-driver (Anthropic -> Google) and excluded instances (claude_ie) still show a handoff.
    expect(
      resolvePendingHandoff(
        claudeProjection,
        { instanceId: antigravity, model: "gemini-4-neon" },
        providers,
        false,
        settings,
      )?.to.instanceId,
    ).toBe(antigravity);
    expect(
      resolvePendingHandoff(
        claudeProjection,
        { instanceId: claudeIe, model: "claude-opus-5-6" },
        providers,
        false,
        settings,
      )?.to.instanceId,
    ).toBe(claudeIe);
  });
});

describe("model switch change", () => {
  const selection = (model: string, options?: Record<string, string>) => ({
    instanceId: from,
    model,
    ...(options === undefined
      ? {}
      : { options: Object.entries(options).map(([id, value]) => ({ id, value })) }),
  });
  const providers = [
    {
      instanceId: from,
      models: ["gpt", "mini"].map((slug) => ({
        slug,
        capabilities: {
          optionDescriptors: [
            { id: "serviceTier", type: "select", options: [{ id: "fast", label: "Fast" }] },
            {
              id: "thought_level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      })),
    },
  ] as unknown as ServerProvider[];

  it("shows only what changed, reading an unset effort as the default", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "high" }) },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Medium", to: "High" } });
    expect(
      resolveModelSwitchChange({ from: selection("gpt"), to: selection("mini") }, providers),
    ).toEqual({ modelChanged: true, effort: null });
  });

  it("labels the default variant sentinel when the catalog lacks the model", () => {
    expect(
      resolveModelSwitchChange(
        {
          from: selection("retired", { variant: "t3:default" }),
          to: selection("retired", { variant: "high" }),
        },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Default", to: "high" } });
  });
});
