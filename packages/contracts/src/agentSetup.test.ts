import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  AGENT_SETUP_ARCHETYPE,
  AGENT_SETUP_MAX_AGENTS,
  AGENT_SETUP_SCHEMA_VERSION,
  AgentSetupApplyResult,
  AgentSetupDetectResult,
  AgentSetupHandoff,
  AgentSetupHandoffJson,
  CODING_AGENT_PROVIDERS,
  ContradictoryDefaultCodingAgentError,
  EmptyAgentSetupError,
  NoEnabledCodingAgentsError,
  UnknownCodingAgentError,
  formatSupportedCodingAgents,
  getCodingAgentDescriptor,
  normalizeAgentSetupHandoff,
  resolveCodingAgentProvider,
} from "./agentSetup.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const decodeHandoffJson = Schema.decodeUnknownSync(AgentSetupHandoffJson);
const encodeHandoffJson = Schema.encodeSync(AgentSetupHandoffJson);
const decodeHandoffExit = Schema.decodeUnknownExit(AgentSetupHandoff);
const decodeDetectResult = Schema.decodeUnknownSync(AgentSetupDetectResult);
const decodeApplyResult = Schema.decodeUnknownSync(AgentSetupApplyResult);

describe("agentSetup versioned contracts", () => {
  it("resolves canonical providers and friendly aliases case-insensitively", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["claude", "claudeAgent"],
      ["claude-code", "claudeAgent"],
      ["claudeAgent", "claudeAgent"],
      ["CLAUDE_AGENT", "claudeAgent"],
      ["antigravity", "antigravity"],
      ["agy", "antigravity"],
      ["codex", "codex"],
      ["cursor", "cursor"],
      ["grok", "cursor"],
      ["grok-build", "cursor"],
      ["opencode", "opencode"],
      ["open-code", "opencode"],
      ["pi", "pi"],
      ["copilot", "githubCopilot"],
      ["github-copilot", "githubCopilot"],
      ["githubCopilot", "githubCopilot"],
      ["kiro", "kiro"],
      ["kiro-cli", "kiro"],
      ["fx", "fx"],
      ["muse", "muse"],
      ["muse-code", "muse"],
    ];

    for (const [alias, expected] of cases) {
      expect(resolveCodingAgentProvider(alias)).toBe(expected);
    }
    expect(resolveCodingAgentProvider("   ")).toBeUndefined();
    expect(resolveCodingAgentProvider("not-a-real-agent")).toBeUndefined();

    const cursorDescriptor = getCodingAgentDescriptor("cursor");
    expect(cursorDescriptor.runtime).toBe("sdk");
    expect(cursorDescriptor.defaultBinary).toBeNull();
    expect(cursorDescriptor.binaryCandidates).toEqual([]);
  });

  it.effect(
    "normalizes and deduplicates mixed string and object handoff entries while preserving order and re-enabling on later string aliases",
    () =>
      Effect.gen(function* () {
        const handoff: AgentSetupHandoff = {
          schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
          archetype: AGENT_SETUP_ARCHETYPE,
          source: "tandem-setup",
          agents: [
            {
              provider: "claude",
              enabled: false,
              binaryPath: "/usr/local/bin/claude",
              homePath: "~/.claude-work",
            },
            "claude-code",
            "agy",
            "grok",
            "cursor",
          ],
          defaultProvider: "codex",
          disableUnselected: false,
        };

        const roundTripped = decodeHandoffJson(encodeHandoffJson(handoff));
        expect(roundTripped).toEqual(handoff);

        const normalized = yield* normalizeAgentSetupHandoff(roundTripped);
        expect(normalized.schemaVersion).toBe(1);
        expect(normalized.archetype).toBe("coding");
        expect(normalized.defaultProvider).toBe("codex");
        expect(normalized.selections).toEqual([
          {
            provider: "claudeAgent",
            instanceId: ProviderInstanceId.make("claudeAgent"),
            enabled: true,
            binaryPath: "/usr/local/bin/claude",
            homePath: "~/.claude-work",
          },
          {
            provider: "antigravity",
            instanceId: ProviderInstanceId.make("antigravity"),
            enabled: true,
          },
          {
            provider: "cursor",
            instanceId: ProviderInstanceId.make("cursor"),
            enabled: true,
          },
          {
            provider: "codex",
            instanceId: ProviderInstanceId.make("codex"),
            enabled: true,
          },
        ]);
      }),
  );

  it.effect(
    "rejects unknown agent names, empty agents, contradictory disabled defaultProvider, and all-disabled disableUnselected",
    () =>
      Effect.gen(function* () {
        const unknownError = yield* Effect.flip(
          normalizeAgentSetupHandoff({
            schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
            archetype: AGENT_SETUP_ARCHETYPE,
            agents: ["claude", "mystery-bot", "unknown-cli"],
          }),
        );

        expect(unknownError).toBeInstanceOf(UnknownCodingAgentError);
        if (unknownError._tag === "UnknownCodingAgentError") {
          expect(unknownError.unknownAgents).toEqual(["mystery-bot", "unknown-cli"]);
          expect(unknownError.supportedProviders).toEqual([...CODING_AGENT_PROVIDERS]);
        }
        expect(unknownError.message).toContain("mystery-bot");
        expect(unknownError.message).toContain("unknown-cli");
        expect(unknownError.message).toContain(formatSupportedCodingAgents());

        const emptyError = yield* Effect.flip(
          normalizeAgentSetupHandoff({
            schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
            archetype: AGENT_SETUP_ARCHETYPE,
            agents: [],
          }),
        );
        expect(emptyError).toBeInstanceOf(EmptyAgentSetupError);

        const contradictoryError = yield* Effect.flip(
          normalizeAgentSetupHandoff({
            schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
            archetype: AGENT_SETUP_ARCHETYPE,
            agents: ["codex", { provider: "claude", enabled: false }],
            defaultProvider: "claude-code",
          }),
        );
        expect(contradictoryError).toBeInstanceOf(ContradictoryDefaultCodingAgentError);
        if (contradictoryError._tag === "ContradictoryDefaultCodingAgentError") {
          expect(contradictoryError.provider).toBe("claudeAgent");
        }

        const noEnabledError = yield* Effect.flip(
          normalizeAgentSetupHandoff({
            schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
            archetype: AGENT_SETUP_ARCHETYPE,
            agents: [{ provider: "claude", enabled: false }],
            disableUnselected: true,
          }),
        );
        expect(noEnabledError).toBeInstanceOf(NoEnabledCodingAgentsError);
      }),
  );

  it("enforces schemaVersion 1, generic coding archetype, non-empty agents, and max-length bounds", () => {
    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 2,
          archetype: "coding",
          agents: ["claude"],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "claude",
          agents: ["claude"],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "coding",
          agents: [],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "coding",
          agents: Array.from({ length: AGENT_SETUP_MAX_AGENTS + 1 }, () => "claude"),
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "coding",
          source: "x".repeat(129),
          agents: ["claude"],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "coding",
          agents: [{ provider: "claude", binaryPath: "/".repeat(4_097) }],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isFailure(
        decodeHandoffExit({
          schemaVersion: 1,
          archetype: "coding",
          agents: [{ provider: "claude", defaultModel: "m".repeat(257) }],
        }),
      ),
    ).toBe(true);

    const detectResult = decodeDetectResult({
      schemaVersion: 1,
      archetype: "coding",
      settingsPath: "/tmp/t3/userdata/settings.json",
      agents: [
        {
          provider: "claudeAgent",
          instanceId: ProviderInstanceId.make("claudeAgent"),
          label: "Claude Code",
          status: "ready",
          installed: true,
          binaryPath: "/usr/local/bin/claude",
          authenticated: true,
          ready: true,
          enabled: true,
          nextAction: null,
        },
      ],
      detectedProviders: ["claudeAgent"],
      readyProviders: ["claudeAgent"],
    });
    expect(detectResult.readyProviders).toEqual(["claudeAgent"]);

    const applyResult = decodeApplyResult({
      schemaVersion: 1,
      archetype: "coding",
      dryRun: false,
      changed: true,
      settingsPath: "/tmp/t3/userdata/settings.json",
      selectedProviders: ["claudeAgent"],
      defaultModelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-6",
      },
      defaultModelSelectionUpdated: true,
      preservedCustomInstanceIds: [ProviderInstanceId.make("claude_work")],
      changes: [
        {
          provider: "claudeAgent",
          instanceId: ProviderInstanceId.make("claudeAgent"),
          label: "Claude Code",
          action: "enabled",
          status: "ready",
          installed: true,
          binaryPath: "/usr/local/bin/claude",
          authenticated: true,
          ready: true,
          nextAction: null,
        },
      ],
      agents: detectResult.agents,
    });
    expect(applyResult.preservedCustomInstanceIds).toEqual(["claude_work"]);
  });
});
