// oxlint-disable effecttsgo/node-builtin-import -- CLI integration tests stage temp binaries and handoff JSON files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AGENT_SETUP_HANDOFF_MAX_BYTES } from "@t3tools/contracts/agentSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { CommandResolutionCache } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";
import * as AgentSetupService from "../setup/AgentSetupService.ts";

const CliBaseLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

function writeExecutableStub(dir: string, name: string): string {
  NodeFS.mkdirSync(dir, { recursive: true });
  const filePath = NodePath.join(dir, name);
  NodeFS.writeFileSync(filePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  NodeFS.chmodSync(filePath, 0o755);
  return filePath;
}

const makeTempSandbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3code-setup-cli-" }),
  );
  const home = NodePath.join(root, "home");
  const binDir = NodePath.join(root, "bin");
  const stateDir = NodePath.join(root, "state");
  const baseDir = NodePath.join(root, "base");
  NodeFS.mkdirSync(home, { recursive: true });
  NodeFS.mkdirSync(binDir, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.mkdirSync(baseDir, { recursive: true });
  return { root, home, binDir, stateDir, baseDir };
});

function chunksFromString(text: string): () => AsyncIterable<string> {
  return () =>
    (async function* () {
      yield text;
    })();
}

function runSetupCli(
  args: ReadonlyArray<string>,
  options: {
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
    readonly stdin?: string;
    readonly stdinChunks?: () => AsyncIterable<Uint8Array | string>;
  },
) {
  const base = Effect.gen(function* () {
    yield* runCliWith(["setup", ...args], { version: "0.0.0" });
    return (yield* TestConsole.logLines).map(String).join("\n");
  }).pipe(
    Effect.provide(Layer.merge(CliBaseLayer, Layer.fresh(TestConsole.layer))),
    Effect.provideService(HostProcess.HomeDirectory, options.home),
    Effect.provideService(HostProcess.Environment, options.env),
    Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
    Effect.provideService(AgentSetupService.SystemStandardBinDirectories, []),
    Effect.provideService(CommandResolutionCache, new Map()),
  );
  const stdinProvider =
    options.stdinChunks ??
    (options.stdin === undefined ? undefined : chunksFromString(options.stdin));
  return stdinProvider === undefined
    ? base
    : base.pipe(Effect.provideService(AgentSetupService.SetupStdinChunks, stdinProvider));
}

describe("t3 setup CLI", () => {
  it.effect("runs passive detection via --detect --json and emits schemaVersion 1 output", () =>
    Effect.gen(function* () {
      const sandbox = yield* makeTempSandbox;
      const claudeBin = writeExecutableStub(sandbox.binDir, "claude");
      const codexBin = writeExecutableStub(sandbox.binDir, "codex");

      const output = yield* runSetupCli(["--detect", "--state-dir", sandbox.stateDir, "--json"], {
        home: sandbox.home,
        env: { HOME: sandbox.home, PATH: sandbox.binDir, OPENAI_API_KEY: "test-key" },
      });

      const parsed = JSON.parse(output) as {
        readonly schemaVersion: number;
        readonly archetype: string;
        readonly detectedProviders: ReadonlyArray<string>;
        readonly readyProviders: ReadonlyArray<string>;
        readonly agents: ReadonlyArray<{
          readonly provider: string;
          readonly status: string;
          readonly binaryPath: string | null;
        }>;
      };

      assert.equal(parsed.schemaVersion, 1);
      assert.equal(parsed.archetype, "coding");
      assert.deepEqual(parsed.detectedProviders, ["claudeAgent", "codex"]);
      assert.deepEqual(parsed.readyProviders, ["codex"]);
      assert.equal(
        parsed.agents.find((agent) => agent.provider === "claudeAgent")?.binaryPath,
        claudeBin,
      );
      assert.equal(
        parsed.agents.find((agent) => agent.provider === "claudeAgent")?.status,
        "needsAuth",
      );
      assert.equal(parsed.agents.find((agent) => agent.provider === "codex")?.binaryPath, codexBin);
      assert.equal(parsed.agents.find((agent) => agent.provider === "codex")?.status, "ready");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("configures providers from --agents CSV and --agents detected", () =>
    Effect.gen(function* () {
      const sandbox = yield* makeTempSandbox;
      writeExecutableStub(sandbox.binDir, "claude");
      writeExecutableStub(sandbox.binDir, "agy");

      const humanOutput = yield* runSetupCli(
        ["--agents", "claude,codex,antigravity", "--state-dir", sandbox.stateDir],
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
        },
      );
      assert.include(humanOutput, "T3 Code coding-agent setup updated");
      assert.include(humanOutput, "Claude Code [claudeAgent]");
      assert.include(humanOutput, "Codex [codex]");
      assert.include(humanOutput, "Antigravity [antigravity]");

      const settings = JSON.parse(
        NodeFS.readFileSync(NodePath.join(sandbox.stateDir, "settings.json"), "utf8"),
      ) as {
        readonly providerInstances: Record<
          string,
          { readonly enabled?: boolean; readonly config?: Record<string, unknown> }
        >;
      };
      assert.equal(settings.providerInstances.claudeAgent?.enabled, true);
      assert.isUndefined(settings.providerInstances.claudeAgent?.config?.binaryPath);
      assert.equal(settings.providerInstances.codex?.enabled, true);
      assert.equal(settings.providerInstances.antigravity?.enabled, true);
      assert.isUndefined(settings.providerInstances.antigravity?.config?.binaryPath);

      // `--agents detected` with `--base-dir` writes `<baseDir>/userdata/settings.json`.
      const detectedOutput = yield* runSetupCli(
        ["--agents", "detected", "--base-dir", sandbox.baseDir, "--json"],
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
        },
      );
      const detectedParsed = JSON.parse(detectedOutput) as {
        readonly selectedProviders: ReadonlyArray<string>;
        readonly settingsPath: string;
      };
      assert.deepEqual(detectedParsed.selectedProviders, ["claudeAgent", "antigravity"]);
      assert.equal(
        detectedParsed.settingsPath,
        NodePath.join(sandbox.baseDir, "userdata", "settings.json"),
      );
      assert.isTrue(NodeFS.existsSync(detectedParsed.settingsPath));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("imports versioned handoff JSON from a file and from stdin (`--from -`)", () =>
    Effect.gen(function* () {
      const sandbox = yield* makeTempSandbox;
      writeExecutableStub(sandbox.binDir, "pi");

      const handoffPath = NodePath.join(sandbox.root, "handoff.json");
      const filePayload = {
        schemaVersion: 1,
        archetype: "coding",
        source: "tandem-setup",
        agents: ["pi", { provider: "cursor", enabled: true }],
        defaultProvider: "pi",
      };
      NodeFS.writeFileSync(handoffPath, `${JSON.stringify(filePayload, null, 2)}\n`);

      const dryRunOutput = yield* runSetupCli(
        ["--from", handoffPath, "--state-dir", sandbox.stateDir, "--dry-run", "--json"],
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
        },
      );
      const dryRunParsed = JSON.parse(dryRunOutput) as {
        readonly dryRun: boolean;
        readonly changed: boolean;
        readonly selectedProviders: ReadonlyArray<string>;
      };
      assert.isTrue(dryRunParsed.dryRun);
      assert.isTrue(dryRunParsed.changed);
      assert.deepEqual(dryRunParsed.selectedProviders, ["pi", "cursor"]);
      assert.isFalse(NodeFS.existsSync(NodePath.join(sandbox.stateDir, "settings.json")));

      const stdinPayload = JSON.stringify({
        schemaVersion: 1,
        archetype: "coding",
        source: "tandem-setup",
        agents: ["grok", "pi"],
      });
      const stdinOutput = yield* runSetupCli(
        ["--from", "-", "--state-dir", sandbox.stateDir, "--json"],
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
          stdin: stdinPayload,
        },
      );
      const stdinParsed = JSON.parse(stdinOutput) as {
        readonly changed: boolean;
        readonly selectedProviders: ReadonlyArray<string>;
      };
      assert.isTrue(stdinParsed.changed);
      assert.deepEqual(stdinParsed.selectedProviders, ["cursor", "pi"]);
      assert.isTrue(NodeFS.existsSync(NodePath.join(sandbox.stateDir, "settings.json")));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects unknown providers, invalid or oversized handoffs, non-files, empty agents, 0-detected disable-unselected, apply-only flags without apply source, and contradictory defaultProvider",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;
        const env = { HOME: sandbox.home, PATH: sandbox.binDir };

        const unknownFailure = yield* runSetupCli(
          ["--agents", "claude,notreal", "--state-dir", sandbox.stateDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(unknownFailure), "notreal");
        assert.include(String(unknownFailure), "Supported providers:");

        const conflictFailure = yield* runSetupCli(
          ["--detect", "--agents", "claude", "--state-dir", sandbox.stateDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(conflictFailure), "not both");

        const locationConflict = yield* runSetupCli(
          ["--detect", "--state-dir", sandbox.stateDir, "--base-dir", sandbox.baseDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(locationConflict), "not both");

        // Apply-only flags without --agents or --from (with and without --detect).
        for (const badArgs of [
          ["--dry-run", "--state-dir", sandbox.stateDir],
          ["--disable-unselected", "--state-dir", sandbox.stateDir],
          ["--default-provider", "claude", "--state-dir", sandbox.stateDir],
          ["--detect", "--dry-run", "--state-dir", sandbox.stateDir],
          ["--detect", "--disable-unselected", "--state-dir", sandbox.stateDir],
          ["--detect", "--default-provider", "claude", "--state-dir", sandbox.stateDir],
        ]) {
          const applyOnlyFailure = yield* runSetupCli(badArgs, { home: sandbox.home, env }).pipe(
            Effect.flip,
          );
          assert.include(String(applyOnlyFailure), "can only be used with --agents or --from");
        }

        // Empty agents: [] in handoff JSON.
        const emptyAgentsFailure = yield* runSetupCli(
          ["--from", "-", "--state-dir", sandbox.stateDir],
          {
            home: sandbox.home,
            env,
            stdin: JSON.stringify({ schemaVersion: 1, archetype: "coding", agents: [] }),
          },
        ).pipe(Effect.flip);
        assert.include(String(emptyAgentsFailure), "Invalid setup handoff JSON");

        // Contradictory defaultProvider pointing at an explicitly disabled entry.
        const contradictoryFailure = yield* runSetupCli(
          ["--from", "-", "--default-provider", "claude", "--state-dir", sandbox.stateDir],
          {
            home: sandbox.home,
            env,
            stdin: JSON.stringify({
              schemaVersion: 1,
              archetype: "coding",
              agents: ["codex", { provider: "claude", enabled: false }],
            }),
          },
        ).pipe(Effect.flip);
        assert.include(String(contradictoryFailure), "cannot also be disabled");

        // 0-detected `--agents detected --disable-unselected` refuses instead of wiping settings.
        const zeroDetectedFailure = yield* runSetupCli(
          ["--agents", "detected", "--disable-unselected", "--state-dir", sandbox.stateDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(zeroDetectedFailure), "No coding agents were detected");

        // Non-regular file (directory) passed to `--from`.
        const dirFailure = yield* runSetupCli(
          ["--from", sandbox.root, "--state-dir", sandbox.stateDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(dirFailure), "must be a regular file");

        // Oversized file (> 64 KiB) passed to `--from`.
        const oversizedPath = NodePath.join(sandbox.root, "too-big.json");
        NodeFS.writeFileSync(oversizedPath, " ".repeat(AGENT_SETUP_HANDOFF_MAX_BYTES + 1));
        const oversizedFileFailure = yield* runSetupCli(
          ["--from", oversizedPath, "--state-dir", sandbox.stateDir],
          { home: sandbox.home, env },
        ).pipe(Effect.flip);
        assert.include(String(oversizedFileFailure), `${AGENT_SETUP_HANDOFF_MAX_BYTES}-byte limit`);

        // Oversized chunked stdin (> 64 KiB) passed to `--from -`.
        const oversizedStdinFailure = yield* runSetupCli(
          ["--from", "-", "--state-dir", sandbox.stateDir],
          {
            home: sandbox.home,
            env,
            stdinChunks: () =>
              (async function* () {
                const chunk = " ".repeat(20 * 1024);
                for (let index = 0; index < 5; index += 1) {
                  yield chunk;
                }
              })(),
          },
        ).pipe(Effect.flip);
        assert.include(
          String(oversizedStdinFailure),
          `${AGENT_SETUP_HANDOFF_MAX_BYTES}-byte limit`,
        );

        const badStdin = yield* runSetupCli(["--from", "-", "--state-dir", sandbox.stateDir], {
          home: sandbox.home,
          env,
          stdin: JSON.stringify({ schemaVersion: 99, archetype: "coding", agents: ["claude"] }),
        }).pipe(Effect.flip);
        assert.include(String(badStdin), "Invalid setup handoff JSON");
        assert.isFalse(NodeFS.existsSync(NodePath.join(sandbox.stateDir, "settings.json")));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
