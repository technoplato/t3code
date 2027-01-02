// oxlint-disable effecttsgo/node-builtin-import -- deterministic temp fixtures create executable stubs and settings files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AGENT_SETUP_ARCHETYPE,
  AGENT_SETUP_HANDOFF_MAX_BYTES,
  AGENT_SETUP_SCHEMA_VERSION,
  UnknownCodingAgentError,
} from "@t3tools/contracts/agentSetup";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CommandResolutionCache } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as AgentSetupService from "./AgentSetupService.ts";

const ServiceLayer = AgentSetupService.layer.pipe(Layer.provide(NodeServices.layer));

function writeExecutableStub(dir: string, name: string): string {
  NodeFS.mkdirSync(dir, { recursive: true });
  const filePath = NodePath.join(dir, name);
  NodeFS.writeFileSync(filePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  NodeFS.chmodSync(filePath, 0o755);
  return filePath;
}

function writeJsonFile(filePath: string, value: unknown): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function readJsonFile(filePath: string): Record<string, unknown> {
  return JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

const makeTempSandbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3code-agent-setup-" }),
  );
  const home = NodePath.join(root, "home");
  const binDir = NodePath.join(root, "bin");
  const stateDir = NodePath.join(root, "state");
  NodeFS.mkdirSync(home, { recursive: true });
  NodeFS.mkdirSync(binDir, { recursive: true });
  NodeFS.mkdirSync(stateDir, { recursive: true });
  return { root, home, binDir, stateDir, settingsPath: NodePath.join(stateDir, "settings.json") };
});

function withHermeticHost<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: {
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
    readonly standardDirs?: ReadonlyArray<string>;
    readonly stdinChunks?: () => AsyncIterable<Uint8Array | string>;
  },
) {
  const base = effect.pipe(
    Effect.provideService(HostProcess.HomeDirectory, input.home),
    Effect.provideService(HostProcess.Environment, input.env),
    Effect.provideService(HostProcess.Platform, input.platform ?? "darwin"),
    Effect.provideService(AgentSetupService.SystemStandardBinDirectories, input.standardDirs ?? []),
    Effect.provideService(CommandResolutionCache, new Map()),
  );
  return input.stdinChunks === undefined
    ? base
    : base.pipe(Effect.provideService(AgentSetupService.SetupStdinChunks, input.stdinChunks));
}

describe("AgentSetupService", () => {
  it.effect(
    "detects ready, needsAuth, installed (keychain state dir), and missing providers passively",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;
        const claudeBin = writeExecutableStub(sandbox.binDir, "claude");
        const codexBin = writeExecutableStub(sandbox.binDir, "codex");
        const agyBin = writeExecutableStub(NodePath.join(sandbox.home, ".local", "bin"), "agy");
        const opencodeBin = writeExecutableStub(sandbox.binDir, "opencode");

        // Codex has a non-empty auth.json -> ready.
        writeJsonFile(NodePath.join(sandbox.home, ".codex", "auth.json"), {
          tokens: { present: true },
        });
        // Antigravity has ~/.gemini dir on macOS without plaintext token -> installed (unverified).
        NodeFS.mkdirSync(NodePath.join(sandbox.home, ".gemini"), { recursive: true });

        const detected = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: {
              HOME: sandbox.home,
              PATH: sandbox.binDir,
              ANTHROPIC_API_KEY: "test-placeholder-key",
            },
            platform: "darwin",
          },
        );

        assert.equal(detected.schemaVersion, 1);
        assert.equal(detected.archetype, "coding");
        assert.equal(detected.settingsPath, sandbox.settingsPath);

        const byProvider = new Map(detected.agents.map((agent) => [agent.provider, agent]));

        const claude = byProvider.get("claudeAgent")!;
        assert.equal(claude.status, "ready");
        assert.isTrue(claude.installed);
        assert.isTrue(claude.authenticated);
        assert.isTrue(claude.ready);
        assert.equal(claude.binaryPath, claudeBin);
        assert.isNull(claude.nextAction);

        const codex = byProvider.get("codex")!;
        assert.equal(codex.status, "ready");
        assert.equal(codex.binaryPath, codexBin);
        assert.isNull(codex.nextAction);

        const agy = byProvider.get("antigravity")!;
        assert.equal(agy.status, "installed");
        assert.isTrue(agy.installed);
        assert.isNull(agy.authenticated);
        assert.isFalse(agy.ready);
        assert.equal(agy.binaryPath, agyBin);
        assert.isString(agy.nextAction);

        const opencode = byProvider.get("opencode")!;
        assert.equal(opencode.binaryPath, opencodeBin);
        assert.equal(opencode.status, "ready");

        const kiro = byProvider.get("kiro")!;
        assert.equal(kiro.status, "missing");
        assert.isFalse(kiro.installed);
        assert.isNull(kiro.binaryPath);
        assert.isFalse(kiro.ready);
        assert.isString(kiro.nextAction);

        // Now add `kiro-cli` without credentials -> needsAuth.
        const kiroBin = writeExecutableStub(sandbox.binDir, "kiro-cli");
        const secondProbe = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        const kiroAfter = secondProbe.agents.find((agent) => agent.provider === "kiro")!;
        assert.equal(kiroAfter.status, "needsAuth");
        assert.isTrue(kiroAfter.installed);
        assert.isFalse(kiroAfter.authenticated);
        assert.isFalse(kiroAfter.ready);
        assert.equal(kiroAfter.binaryPath, kiroBin);
        assert.include(kiroAfter.nextAction ?? "", "kiro-cli login");
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );

  it.effect(
    "detects bundled Cursor SDK auth, redacted env secrets, SecretReference apiKey, and Claude homePath/oauthAccount accurately",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;
        writeExecutableStub(sandbox.binDir, "claude");
        writeExecutableStub(sandbox.binDir, "agy");
        writeExecutableStub(sandbox.binDir, "pi");
        // Put both `cursor` IDE and `cursor-agent` on PATH without SDK auth: must NOT match!
        writeExecutableStub(sandbox.binDir, "cursor");
        writeExecutableStub(sandbox.binDir, "cursor-agent");

        // First verify default ~/.claude.json WITHOUT oauthAccount is NOT treated as authenticated.
        writeJsonFile(NodePath.join(sandbox.home, ".claude.json"), { theme: "dark" });
        const unauthedClaude = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        assert.equal(
          unauthedClaude.agents.find((agent) => agent.provider === "claudeAgent")?.status,
          "needsAuth",
        );

        // SecretReference on antigravity/pi apiKey and custom homePath on claudeAgent.
        const customClaudeHome = NodePath.join(sandbox.home, "claude-work");
        writeJsonFile(sandbox.settingsPath, {
          providerInstances: {
            antigravity: {
              driver: "antigravity",
              enabled: true,
              config: {
                apiKey: { provider: "onepassword", reference: "op://vault/gemini/api-key" },
              },
            },
            pi: {
              driver: "pi",
              enabled: true,
              config: {
                apiKey: { provider: "onepassword", reference: "op://vault/pi/api-key" },
              },
            },
            claudeAgent: {
              driver: "claudeAgent",
              enabled: true,
              config: { homePath: customClaudeHome },
            },
          },
        });

        // Even if default ~/.claude.json has oauthAccount, custom homePath isolates it!
        writeJsonFile(NodePath.join(sandbox.home, ".claude.json"), {
          oauthAccount: { organizationUuid: "org-default" },
        });

        const first = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );

        const firstByProvider = new Map(first.agents.map((agent) => [agent.provider, agent]));
        const cursorUnauthed = firstByProvider.get("cursor")!;
        assert.equal(cursorUnauthed.status, "needsAuth");
        assert.isTrue(cursorUnauthed.installed);
        assert.isNull(cursorUnauthed.binaryPath);
        assert.isFalse(cursorUnauthed.ready);
        assert.notInclude(first.detectedProviders, "cursor");
        assert.notInclude(first.readyProviders, "cursor");

        assert.equal(firstByProvider.get("antigravity")?.status, "ready");
        assert.equal(firstByProvider.get("pi")?.status, "ready");
        // Isolated custom Claude home has no .claude.json yet -> needsAuth (did not leak ~/.claude.json).
        assert.equal(firstByProvider.get("claudeAgent")?.status, "needsAuth");

        // Now add non-oauthAccount .claude.json inside customClaudeHome -> still needsAuth.
        writeJsonFile(NodePath.join(customClaudeHome, ".claude.json"), { numStartups: 2 });
        const second = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        assert.equal(
          second.agents.find((agent) => agent.provider === "claudeAgent")?.status,
          "needsAuth",
        );

        // Add active oauthAccount to customClaudeHome/.claude.json AND Cursor SDK auth file!
        writeJsonFile(NodePath.join(customClaudeHome, ".claude.json"), {
          oauthAccount: { emailAddress: "dev@example.com", organizationUuid: "org-work" },
        });
        writeJsonFile(NodePath.join(sandbox.stateDir, "provider-auth", "cursor", "cursor.json"), {
          version: 1,
          backendUrl: "https://api2.cursor.sh",
          apiKey: "test-sdk-key",
          createdAtMs: 1,
        });

        const third = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        const thirdByProvider = new Map(third.agents.map((agent) => [agent.provider, agent]));
        assert.equal(thirdByProvider.get("claudeAgent")?.status, "ready");
        assert.equal(thirdByProvider.get("cursor")?.status, "ready");
        assert.isNull(thirdByProvider.get("cursor")?.binaryPath);
        assert.include(third.detectedProviders, "cursor");
        assert.include(third.readyProviders, "cursor");

        // Remove cursor.json and verify redacted `{ sensitive: true, valueRedacted: true }` env auth works.
        NodeFS.rmSync(NodePath.join(sandbox.stateDir, "provider-auth", "cursor", "cursor.json"));
        writeJsonFile(sandbox.settingsPath, {
          providerInstances: {
            cursor: {
              driver: "cursor",
              enabled: true,
              environment: [
                { name: "CURSOR_API_KEY", value: "", sensitive: true, valueRedacted: true },
              ],
            },
          },
        });
        const fourth = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        assert.equal(fourth.agents.find((agent) => agent.provider === "cursor")?.status, "ready");
        // Default ~/.claude.json WITH active oauthAccount works when custom homePath is removed.
        assert.equal(
          fourth.agents.find((agent) => agent.provider === "claudeAgent")?.status,
          "ready",
        );

        // CLAUDE_CONFIG_DIR isolates .claude.json from ~/.claude.json as well.
        const envClaudeDir = NodePath.join(sandbox.home, "claude-env");
        NodeFS.mkdirSync(envClaudeDir, { recursive: true });
        const fifth = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: {
              HOME: sandbox.home,
              PATH: sandbox.binDir,
              CLAUDE_CONFIG_DIR: envClaudeDir,
            },
            platform: "linux",
          },
        );
        assert.equal(
          fifth.agents.find((agent) => agent.provider === "claudeAgent")?.status,
          "needsAuth",
        );
        writeJsonFile(NodePath.join(envClaudeDir, ".claude.json"), {
          oauthAccount: { accountUuid: "acc-env" },
        });
        const sixth = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: {
              HOME: sandbox.home,
              PATH: sandbox.binDir,
              CLAUDE_CONFIG_DIR: envClaudeDir,
            },
            platform: "linux",
          },
        );
        assert.equal(
          sixth.agents.find((agent) => agent.provider === "claudeAgent")?.status,
          "ready",
        );

        // Migrated Cursor ServerSecretStore credential file also marks cursor ready without cursor.json.
        writeJsonFile(sandbox.settingsPath, {});
        const secretPath = NodePath.join(
          sandbox.stateDir,
          "secrets",
          "provider-auth-02a8ae355046b982b21f46e0b092be604758b64fa8ae971800289f628c780a54.bin",
        );
        NodeFS.mkdirSync(NodePath.dirname(secretPath), { recursive: true });
        NodeFS.writeFileSync(secretPath, "encrypted-cursor-secret");
        const seventh = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.detect({ stateDir: sandbox.stateDir })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        assert.equal(seventh.agents.find((agent) => agent.provider === "cursor")?.status, "ready");
        assert.include(seventh.detectedProviders, "cursor");
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );

  it.effect(
    "never auto-fills config.binaryPath, preserves legacy binaryPath/homePath and legacy defaultModelSelection.provider, and skips locking on no-ops",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;
        writeExecutableStub(sandbox.binDir, "claude");
        writeExecutableStub(sandbox.binDir, "agy");
        writeExecutableStub(sandbox.binDir, "pi");
        const legacyCodexBin = writeExecutableStub(NodePath.join(sandbox.root, "legacy"), "codex");
        writeJsonFile(NodePath.join(sandbox.home, ".claude", ".credentials.json"), {
          oauth: true,
        });

        writeJsonFile(sandbox.settingsPath, {
          defaultTheme: "ocean",
          enableProviderUpdateChecks: false,
          futureSetting: { keep: true },
          // Legacy defaultModelSelection using `provider` instead of `instanceId`.
          defaultModelSelection: { provider: "codex", model: "gpt-6.3-astra" },
          providerInstances: {
            codex: {
              driver: "codex",
              enabled: false,
              displayName: "Primary Codex",
              // Legacy top-level binaryPath beside driver.
              binaryPath: legacyCodexBin,
              config: {
                enabled: false,
                homePath: "~/.codex-primary",
              },
            },
            opencode: {
              driver: "opencode",
              enabled: false,
              config: {
                binaryPath: "/existing/opencode",
              },
            },
            claude_work: {
              driver: "claudeAgent",
              enabled: true,
              displayName: "Work Claude",
              environment: [
                { name: "CLAUDE_CONFIG_DIR", value: "~/.claude-work", sensitive: false },
              ],
            },
          },
        });

        const handoff = {
          schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
          archetype: AGENT_SETUP_ARCHETYPE,
          source: "tandem-setup",
          agents: [
            "claude",
            {
              provider: "codex",
              binaryPath: "/handoff/should-not-overwrite-legacy-codex",
              homePath: "~/.handoff-should-not-overwrite",
            },
            "agy",
            {
              provider: "pi",
              homePath: "~/.pi-fresh",
            },
            {
              provider: "opencode",
              binaryPath: "/handoff/should-not-overwrite-opencode",
            },
            {
              provider: "kiro",
              binaryPath: "/custom/kiro-cli",
            },
          ],
        } as const;

        const first = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) => service.apply({ stateDir: sandbox.stateDir, handoff })),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );

        assert.isTrue(first.changed);
        assert.isFalse(first.dryRun);
        assert.deepEqual(first.selectedProviders, [
          "claudeAgent",
          "codex",
          "antigravity",
          "pi",
          "opencode",
          "kiro",
        ]);
        assert.deepEqual(first.preservedCustomInstanceIds, [
          ProviderInstanceId.make("claude_work"),
        ]);
        // Legacy `defaultModelSelection.provider: "codex"` was preserved, not overwritten!
        assert.deepEqual(first.defaultModelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
        });
        assert.isFalse(first.defaultModelSelectionUpdated);
        // Legacy top-level binaryPath was probed during detect/apply.
        assert.equal(
          first.agents.find((agent) => agent.provider === "codex")?.binaryPath,
          legacyCodexBin,
        );

        const saved = readJsonFile(sandbox.settingsPath);
        assert.equal(saved.defaultTheme, "ocean");
        assert.equal(saved.enableProviderUpdateChecks, false);
        assert.deepEqual(saved.futureSetting, { keep: true });
        assert.deepEqual(saved.defaultModelSelection, {
          provider: "codex",
          model: "gpt-6.3-astra",
        });

        const instances = saved.providerInstances as Record<string, Record<string, unknown>>;
        // Custom instance is untouched.
        assert.deepEqual(instances.claude_work, {
          driver: "claudeAgent",
          enabled: true,
          displayName: "Work Claude",
          environment: [{ name: "CLAUDE_CONFIG_DIR", value: "~/.claude-work", sensitive: false }],
        });
        // Existing Codex instance keeps legacy top-level binaryPath and config.homePath untouched!
        assert.deepEqual(instances.codex, {
          driver: "codex",
          enabled: true,
          displayName: "Primary Codex",
          binaryPath: legacyCodexBin,
          config: {
            homePath: "~/.codex-primary",
          },
        });
        // Detected CLIs on PATH do NOT get config.binaryPath auto-filled (`canInstall` stays true!).
        assert.deepEqual(instances.claudeAgent, {
          driver: "claudeAgent",
          enabled: true,
        });
        assert.deepEqual(instances.antigravity, {
          driver: "antigravity",
          enabled: true,
        });
        // Explicit homePath from handoff IS applied when previously unset, without auto-filling binaryPath.
        assert.deepEqual(instances.pi, {
          driver: "pi",
          enabled: true,
          config: { homePath: "~/.pi-fresh" },
        });
        // Existing config.binaryPath is never overwritten by a handoff binaryPath.
        assert.deepEqual(instances.opencode, {
          driver: "opencode",
          enabled: true,
          config: { binaryPath: "/existing/opencode" },
        });
        // Explicit handoff binaryPath IS applied when no existing binaryPath is configured.
        assert.deepEqual(instances.kiro, {
          driver: "kiro",
          enabled: true,
          config: { binaryPath: "/custom/kiro-cli" },
        });

        // Second identical apply is a pure no-op and returns without acquiring `.settings.json.lock`.
        const mtimeBefore = NodeFS.statSync(sandbox.settingsPath).mtimeMs;
        NodeFS.chmodSync(sandbox.stateDir, 0o555);
        try {
          const second = yield* withHermeticHost(
            AgentSetupService.AgentSetupService.pipe(
              Effect.flatMap((service) => service.apply({ stateDir: sandbox.stateDir, handoff })),
            ),
            {
              home: sandbox.home,
              env: { HOME: sandbox.home, PATH: sandbox.binDir },
              platform: "linux",
            },
          );
          assert.isFalse(second.changed);
          assert.isFalse(second.defaultModelSelectionUpdated);
          assert.isTrue(second.changes.every((change) => change.action === "unchanged"));
          assert.equal(NodeFS.statSync(sandbox.settingsPath).mtimeMs, mtimeBefore);
          assert.isFalse(NodeFS.existsSync(NodePath.join(sandbox.stateDir, ".settings.json.lock")));
        } finally {
          NodeFS.chmodSync(sandbox.stateDir, 0o755);
        }
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );

  it.effect(
    "supports dry-run without writing and refuses --agents detected with --disable-unselected when 0 agents are detected",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;

        writeJsonFile(sandbox.settingsPath, {
          defaultModelSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
          providerInstances: {
            claude_custom: {
              driver: "claudeAgent",
              enabled: true,
              displayName: "Custom Claude",
            },
          },
        });

        // Zero detected agents -> applyDetected with disableUnselected fails cleanly and leaves settings untouched!
        const zeroDetectedError = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.applyDetected({
                stateDir: sandbox.stateDir,
                disableUnselected: true,
              }),
            ),
            Effect.flip,
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );
        assert.equal(zeroDetectedError._tag, "NoDetectedCodingAgentsError");
        if (zeroDetectedError._tag === "NoDetectedCodingAgentsError") {
          assert.isTrue(zeroDetectedError.disableUnselected);
        }
        assert.deepEqual(readJsonFile(sandbox.settingsPath), {
          defaultModelSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
          providerInstances: {
            claude_custom: {
              driver: "claudeAgent",
              enabled: true,
              displayName: "Custom Claude",
            },
          },
        });

        // Now add opencode and verify dry-run + apply with disableUnselected.
        writeExecutableStub(sandbox.binDir, "opencode");

        const dryRun = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.apply({
                stateDir: sandbox.stateDir,
                dryRun: true,
                handoff: {
                  schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
                  archetype: AGENT_SETUP_ARCHETYPE,
                  agents: ["opencode"],
                  disableUnselected: true,
                },
              }),
            ),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );

        assert.isTrue(dryRun.dryRun);
        assert.isTrue(dryRun.changed);
        assert.deepEqual(dryRun.preservedCustomInstanceIds, [
          ProviderInstanceId.make("claude_custom"),
        ]);

        const applied = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.apply({
                stateDir: sandbox.stateDir,
                handoff: {
                  schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
                  archetype: AGENT_SETUP_ARCHETYPE,
                  agents: ["opencode"],
                  disableUnselected: true,
                },
              }),
            ),
          ),
          {
            home: sandbox.home,
            env: { HOME: sandbox.home, PATH: sandbox.binDir },
            platform: "linux",
          },
        );

        assert.isTrue(applied.changed);
        assert.deepEqual(applied.defaultModelSelection, {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        });
        assert.isTrue(applied.defaultModelSelectionUpdated);

        const saved = readJsonFile(sandbox.settingsPath);
        const instances = saved.providerInstances as Record<string, Record<string, unknown>>;
        assert.equal(instances.opencode?.enabled, true);
        assert.equal(instances.codex?.enabled, false);
        assert.equal(instances.claudeAgent?.enabled, false);
        // Custom profile survives `--disable-unselected`.
        assert.equal(instances.claude_custom?.enabled, true);
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );

  it.effect(
    "enforces strict 64 KiB cap and regular-file check on applyFromSource for both files and chunked stdin",
    () =>
      Effect.gen(function* () {
        const sandbox = yield* makeTempSandbox;
        const env = { HOME: sandbox.home, PATH: sandbox.binDir };

        // Directory passed to --from -> AgentSetupHandoffNotRegularFileError.
        const dirError = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.applyFromSource({ stateDir: sandbox.stateDir, source: sandbox.root }),
            ),
            Effect.flip,
          ),
          { home: sandbox.home, env, platform: "linux" },
        );
        assert.equal(dirError._tag, "AgentSetupHandoffNotRegularFileError");

        // Oversized file (> 64 KiB) -> AgentSetupHandoffTooLargeError.
        const oversizedPath = NodePath.join(sandbox.root, "oversized.json");
        NodeFS.writeFileSync(oversizedPath, "a".repeat(AGENT_SETUP_HANDOFF_MAX_BYTES + 1));
        const fileTooLargeError = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.applyFromSource({ stateDir: sandbox.stateDir, source: oversizedPath }),
            ),
            Effect.flip,
          ),
          { home: sandbox.home, env, platform: "linux" },
        );
        assert.equal(fileTooLargeError._tag, "AgentSetupHandoffTooLargeError");

        // Oversized chunked stdin stops immediately on the chunk that crosses 64 KiB.
        let yieldedChunks = 0;
        const oversizedChunks = () =>
          (async function* () {
            const chunk = new Uint8Array(16 * 1024).fill(0x20);
            for (let index = 0; index < 10; index += 1) {
              yieldedChunks += 1;
              yield chunk;
            }
          })();

        const stdinTooLargeError = yield* withHermeticHost(
          AgentSetupService.AgentSetupService.pipe(
            Effect.flatMap((service) =>
              service.applyFromSource({ stateDir: sandbox.stateDir, source: "-" }),
            ),
            Effect.flip,
          ),
          { home: sandbox.home, env, platform: "linux", stdinChunks: oversizedChunks },
        );
        assert.equal(stdinTooLargeError._tag, "AgentSetupHandoffTooLargeError");
        // 4 chunks = 64 KiB; chunk 5 crosses the limit and must stop immediately (never pull all 10).
        assert.equal(yieldedChunks, 5);
        assert.isFalse(NodeFS.existsSync(sandbox.settingsPath));
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );

  it.effect("fails closed on malformed settings.json and unknown agent names without writing", () =>
    Effect.gen(function* () {
      const sandbox = yield* makeTempSandbox;
      NodeFS.writeFileSync(sandbox.settingsPath, "{ invalid json");

      const parseError = yield* withHermeticHost(
        AgentSetupService.AgentSetupService.pipe(
          Effect.flatMap((service) =>
            service.apply({
              stateDir: sandbox.stateDir,
              handoff: {
                schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
                archetype: AGENT_SETUP_ARCHETYPE,
                agents: ["claude"],
              },
            }),
          ),
          Effect.flip,
        ),
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
          platform: "linux",
        },
      );

      assert.equal(parseError._tag, "AgentSetupSettingsParseError");
      assert.equal(NodeFS.readFileSync(sandbox.settingsPath, "utf8"), "{ invalid json");

      const unknownError = yield* withHermeticHost(
        AgentSetupService.AgentSetupService.pipe(
          Effect.flatMap((service) =>
            service.apply({
              stateDir: sandbox.stateDir,
              handoff: {
                schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
                archetype: AGENT_SETUP_ARCHETYPE,
                agents: ["claude", "imaginary-agent"],
              },
            }),
          ),
          Effect.flip,
        ),
        {
          home: sandbox.home,
          env: { HOME: sandbox.home, PATH: sandbox.binDir },
          platform: "linux",
        },
      );

      assert.instanceOf(unknownError, UnknownCodingAgentError);
      assert.include(unknownError.message, "imaginary-agent");
      assert.include(unknownError.message, "claudeAgent");
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, ServiceLayer))),
  );
});
