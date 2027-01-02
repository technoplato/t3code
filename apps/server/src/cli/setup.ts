import {
  AGENT_SETUP_ARCHETYPE,
  AGENT_SETUP_SCHEMA_VERSION,
  type AgentSetupApplyResult,
  type AgentSetupDetectResult,
  type AgentSetupHandoff,
  type CodingAgentReadinessStatus,
  formatSupportedCodingAgents,
} from "@t3tools/contracts/agentSetup";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import * as AgentSetupService from "../setup/AgentSetupService.ts";
import { baseDirFlag } from "./serverFlags.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const SETUP_COMMAND_DESCRIPTION =
  "Detect installed coding agents and configure T3 Code providers from flags or a handoff file.";

const STATUS_LABELS: Readonly<Record<CodingAgentReadinessStatus, string>> = {
  ready: "ready",
  needsAuth: "needs sign-in",
  installed: "installed (sign-in unverified)",
  missing: "not installed",
};

function formatDetectReport(result: AgentSetupDetectResult): string {
  const lines: Array<string> = [
    `Coding agents (${result.detectedProviders.length} detected, ${result.readyProviders.length} ready)`,
    `Settings: ${result.settingsPath}`,
    "",
  ];

  for (const agent of result.agents) {
    const enabledTag = agent.enabled ? "enabled" : "disabled";
    const statusText = STATUS_LABELS[agent.status];
    const binaryNote = agent.binaryPath ? ` · ${agent.binaryPath}` : "";
    lines.push(`  ${agent.label} [${agent.provider}]: ${statusText} (${enabledTag})${binaryNote}`);
    if (agent.installed && agent.nextAction !== null) {
      lines.push(`    Next: ${agent.nextAction}`);
    }
  }

  lines.push("");
  if (result.detectedProviders.length > 0) {
    lines.push(
      `To enable detected agents in T3 Code, run: t3 setup --agents ${result.detectedProviders.join(",")}`,
    );
  } else {
    lines.push("No coding-agent CLIs or signed-in SDKs were detected on this machine.");
    lines.push("Install an agent CLI or pass explicit providers: t3 setup --agents claude,codex");
  }
  return lines.join("\n");
}

function formatApplyReport(result: AgentSetupApplyResult): string {
  const headline = result.dryRun
    ? result.changed
      ? "Setup preview (dry run, no files were written)"
      : "Setup preview (dry run, already up to date)"
    : result.changed
      ? "T3 Code coding-agent setup updated"
      : "T3 Code coding-agent setup is already up to date";

  const lines: Array<string> = [headline, `Settings: ${result.settingsPath}`, ""];

  if (result.changes.length === 0) {
    lines.push("No provider changes requested.");
  } else {
    for (const change of result.changes) {
      const statusText = STATUS_LABELS[change.status];
      const binaryNote = change.binaryPath ? ` · ${change.binaryPath}` : "";
      lines.push(
        `  ${change.label} [${change.provider}]: ${change.action} (${statusText})${binaryNote}`,
      );
    }
  }

  if (result.defaultModelSelection !== null) {
    const suffix = result.defaultModelSelectionUpdated ? " (updated)" : " (kept)";
    lines.push(
      "",
      `Default model: ${result.defaultModelSelection.instanceId} / ${result.defaultModelSelection.model}${suffix}`,
    );
  }

  if (result.preservedCustomInstanceIds.length > 0) {
    lines.push(`Preserved custom profiles: ${result.preservedCustomInstanceIds.join(", ")}`);
  }

  const nextSteps = result.changes.filter(
    (change) => change.action !== "disabled" && change.nextAction !== null,
  );
  if (nextSteps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of nextSteps) {
      lines.push(`  - ${step.label}: ${step.nextAction}`);
    }
  }

  return lines.join("\n");
}

function parseAgentsCsv(raw: string): ReadonlyArray<string> {
  return raw
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

const mapServiceErrorToUserError = (error: { readonly message: string }) =>
  Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message }));

const detectFlag = Flag.Boolean("detect").pipe(
  Flag.withDescription("Probe installed coding-agent CLIs without changing settings."),
  Flag.withDefault(false),
);

const agentsFlag = Flag.String("agents").pipe(
  Flag.withDescription(
    "Comma-separated coding agents to enable and configure (e.g. claude,codex,antigravity, or detected).",
  ),
  Flag.optional,
);

const fromFlag = Flag.String("from").pipe(
  Flag.withDescription("Read a versioned setup handoff JSON file, or - for standard input."),
  Flag.optional,
);

const defaultProviderFlag = Flag.String("default-provider").pipe(
  Flag.withDescription("Preferred default coding-agent provider."),
  Flag.optional,
);

const disableUnselectedFlag = Flag.Boolean("disable-unselected").pipe(
  Flag.withDescription(
    "Disable built-in coding-agent providers not in the selection (preserves custom profiles).",
  ),
  Flag.withDefault(false),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Preview settings changes without writing settings.json."),
  Flag.withDefault(false),
);

const stateDirFlag = Flag.String("state-dir").pipe(
  Flag.withDescription("Explicit T3 Code state directory holding settings.json."),
  Flag.optional,
);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print machine-readable JSON output."),
  Flag.withDefault(false),
);

export const setupCommand = Command.make("setup", {
  detect: detectFlag,
  agents: agentsFlag,
  from: fromFlag,
  defaultProvider: defaultProviderFlag,
  disableUnselected: disableUnselectedFlag,
  dryRun: dryRunFlag,
  stateDir: stateDirFlag,
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(SETUP_COMMAND_DESCRIPTION),
  Command.withHandler(
    Effect.fn("cli.setup")(function* (flags) {
      if (Option.isSome(flags.stateDir) && Option.isSome(flags.baseDir)) {
        return yield* new CliError.UserError({
          cause: "conflicting-location-flags",
          userMessage: "Pass either --state-dir or --base-dir, not both.",
        });
      }

      const hasApplySource = Option.isSome(flags.agents) || Option.isSome(flags.from);
      if (flags.detect && hasApplySource) {
        return yield* new CliError.UserError({
          cause: "conflicting-mode-flags",
          userMessage: "Pass either --detect or --agents / --from, not both.",
        });
      }
      if (Option.isSome(flags.agents) && Option.isSome(flags.from)) {
        return yield* new CliError.UserError({
          cause: "conflicting-input-flags",
          userMessage: "Pass either --agents or --from, not both.",
        });
      }

      const applyOnlyFlags: Array<string> = [];
      if (Option.isSome(flags.defaultProvider)) applyOnlyFlags.push("--default-provider");
      if (flags.disableUnselected) applyOnlyFlags.push("--disable-unselected");
      if (flags.dryRun) applyOnlyFlags.push("--dry-run");
      if ((flags.detect || !hasApplySource) && applyOnlyFlags.length > 0) {
        return yield* new CliError.UserError({
          cause: "apply-only-flags-without-source",
          userMessage: `${applyOnlyFlags.join(", ")} can only be used with --agents or --from.`,
        });
      }

      const location: AgentSetupService.AgentSetupLocationInput = {
        ...(Option.isSome(flags.stateDir) ? { stateDir: flags.stateDir.value } : {}),
        ...(Option.isSome(flags.baseDir) ? { baseDir: flags.baseDir.value } : {}),
      };
      const defaultProvider = Option.getOrUndefined(flags.defaultProvider);

      yield* Effect.gen(function* () {
        const service = yield* AgentSetupService.AgentSetupService;

        if (flags.detect || !hasApplySource) {
          const detected = yield* service.detect(location);
          yield* Console.log(flags.json ? encodeJson(detected) : formatDetectReport(detected));
          return;
        }

        let applied: AgentSetupApplyResult;
        if (Option.isSome(flags.from)) {
          applied = yield* service.applyFromSource({
            ...location,
            source: flags.from.value,
            defaultProvider,
            disableUnselected: flags.disableUnselected,
            dryRun: flags.dryRun,
          });
        } else {
          const rawTokens = parseAgentsCsv(Option.getOrElse(flags.agents, () => ""));
          if (rawTokens.length === 0) {
            return yield* new CliError.UserError({
              cause: flags.agents,
              userMessage: `Provide at least one coding agent to --agents (or \`detected\`). Supported providers: ${formatSupportedCodingAgents()}.`,
            });
          }

          if (rawTokens.length === 1 && rawTokens[0]!.toLowerCase() === "detected") {
            applied = yield* service.applyDetected({
              ...location,
              defaultProvider,
              disableUnselected: flags.disableUnselected,
              dryRun: flags.dryRun,
            });
          } else {
            const handoff: AgentSetupHandoff = {
              schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
              archetype: AGENT_SETUP_ARCHETYPE,
              source: "cli",
              agents: rawTokens,
              ...(defaultProvider !== undefined ? { defaultProvider } : {}),
              ...(flags.disableUnselected ? { disableUnselected: true } : {}),
            };
            applied = yield* service.apply({
              ...location,
              handoff,
              dryRun: flags.dryRun,
            });
          }
        }

        yield* Console.log(flags.json ? encodeJson(applied) : formatApplyReport(applied));
      }).pipe(
        Effect.provide(AgentSetupService.layer),
        Effect.catchTags({
          UnknownCodingAgentError: mapServiceErrorToUserError,
          EmptyAgentSetupError: mapServiceErrorToUserError,
          ContradictoryDefaultCodingAgentError: mapServiceErrorToUserError,
          NoEnabledCodingAgentsError: mapServiceErrorToUserError,
          NoDetectedCodingAgentsError: mapServiceErrorToUserError,
          AgentSetupSettingsReadError: mapServiceErrorToUserError,
          AgentSetupSettingsParseError: mapServiceErrorToUserError,
          AgentSetupSettingsWriteError: mapServiceErrorToUserError,
          AgentSetupSettingsBusyError: mapServiceErrorToUserError,
          AgentSetupHandoffEmptySourceError: mapServiceErrorToUserError,
          AgentSetupHandoffNotFoundError: mapServiceErrorToUserError,
          AgentSetupHandoffNotRegularFileError: mapServiceErrorToUserError,
          AgentSetupHandoffTooLargeError: mapServiceErrorToUserError,
          AgentSetupHandoffReadError: mapServiceErrorToUserError,
          AgentSetupHandoffDecodeError: mapServiceErrorToUserError,
        }),
      );
    }),
  ),
);
