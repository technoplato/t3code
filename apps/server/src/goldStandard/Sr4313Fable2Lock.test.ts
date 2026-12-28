// Review probe for #4313 stage 1 (scratch branch only, never merge): attacks on the two-key lock.
// Every test writes a canary (`threadGroupsEnabled: true`) next to `goldStandardEnabled: true`, so a
// pass proves the file or policy was really read and only the Gold Standard key was refused.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClientServerSettingsPatch, ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const THREAD = ThreadId.make("thread:sr4313f2-lock");
const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:sr4313f2"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "sr4313f2",
  interactionMode: "gold-standard",
  goldStandard: true,
  thread: {
    threadId: THREAD,
    providerSessionId: "session:sr4313f2",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const makeRealSettingsLayer = (prefix: string, policyLayer = ManagedPolicy.layerTest()) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(policyLayer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix }))),
  );

const EDIT = `{ "goldStandardEnabled": true, "threadGroupsEnabled": true }\n`;

// What every server gate reads, built the way each service builds it.
const readServerGates = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(settings));
  const runDir = yield* fs.makeTempDirectoryScoped({ prefix: "sr4313f2-runs-" });
  const service = yield* GoldStandardService.makeGoldStandardService(runDir);
  const init = yield* service
    .init(SCOPE, { runId: "sr4313f2:attack", rootClaim: "Must stay refused" })
    .pipe(Effect.flip);
  const files = yield* fs.readDirectory(runDir);
  return {
    gate: yield* gate,
    build: yield* GoldStandardGate.isGoldStandardBuildEnabled,
    initCode: init.code,
    runFiles: files.length,
    status: (yield* service.getForThread(THREAD)).status,
  };
});
const OFF = { gate: false, build: false, initCode: "capability_denied", runFiles: 0, status: "off" };

describe("sr4313f2 lock attacks", () => {
  it.live("sr4313f2 A1: settings.json says true before the server starts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.writeFileString(config.settingsPath, EDIT);
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.start;
        const read = yield* settings.getSettings;
        assert.strictEqual(read.threadGroupsEnabled, true, "canary: the file was read");
        assert.strictEqual(read.goldStandardEnabled, false);
        const disk = yield* ServerSettings.readServerSettingsFromDisk;
        assert.strictEqual(disk.threadGroupsEnabled, true, "canary: the disk reader read it");
        assert.strictEqual(disk.goldStandardEnabled, false);
        const client = ServerSettings.redactServerSettingsForClient(read, {
          secretReferences: true,
        });
        assert.strictEqual(client.goldStandardEnabled, false);
        assert.deepStrictEqual(yield* readServerGates, OFF);
      }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313f2-a1-")));
    }).pipe(Effect.provide(platform)),
  );

  it.live("sr4313f2 A2: settings.json is edited to true while the server runs (file watcher)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.start;
      assert.strictEqual((yield* settings.getSettings).threadGroupsEnabled, false);
      const changes = yield* settings.subscribeChanges;
      yield* fs.writeFileString(config.settingsPath, EDIT);
      // Wait for the watcher's own emission that carries the canary: proof it fired and reloaded.
      const emitted = yield* changes.pipe(
        Stream.filter((next) => next.threadGroupsEnabled === true),
        Stream.runHead,
        Effect.timeoutOption(Duration.seconds(20)),
      );
      assert.isTrue(Option.isSome(emitted), "the watcher never emitted the edited file");
      const value = Option.getOrThrow(Option.getOrThrow(emitted));
      assert.strictEqual(value.goldStandardEnabled, false);
      const read = yield* settings.getSettings;
      assert.strictEqual(read.threadGroupsEnabled, true);
      assert.strictEqual(read.goldStandardEnabled, false);
      assert.deepStrictEqual(yield* readServerGates, OFF);
    }).pipe(
      Effect.scoped,
      Effect.provide(makeRealSettingsLayer("sr4313f2-a2-").pipe(Layer.provideMerge(platform))),
    ),
  );

  it.effect("sr4313f2 A3: hand edit to true, then an unrelated save", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const settings = yield* ServerSettings.ServerSettingsService;
        assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
        yield* fs.writeFileString(config.settingsPath, EDIT);
        const saved = yield* settings.updateSettings({ defaultAutoPull: true });
        assert.strictEqual(saved.threadGroupsEnabled, true, "canary: the save reloaded the file");
        assert.strictEqual(saved.defaultAutoPull, true);
        assert.strictEqual(saved.goldStandardEnabled, false);
        assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
        const raw = yield* fs.readFileString(config.settingsPath);
        // Not an assertion: what the save left in the file for a later build to read.
        console.log(`SRF2 A3 file after unrelated save: ${raw.replace(/\s+/g, " ").trim()}`);
        assert.deepStrictEqual(yield* readServerGates, OFF);
      }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313f2-a3-")));
    }).pipe(Effect.provide(platform)),
  );

  it.effect("sr4313f2 A4: managed policy sets true, locked and unlocked", () =>
    Effect.gen(function* () {
      for (const locked of [true, false]) {
        const policy = yield* ManagedPolicy.fromDocument("/test/sr4313f2-policy.json", {
          schemaVersion: 1,
          organization: "sr4313f2",
          settings: {
            goldStandardEnabled: { value: true, locked },
            threadGroupsEnabled: { value: true, locked },
          },
        });
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const read = yield* settings.getSettings;
          assert.strictEqual(read.threadGroupsEnabled, true, `canary: policy applied (${locked})`);
          assert.strictEqual(read.goldStandardEnabled, false);
          const disk = yield* ServerSettings.readServerSettingsFromDisk;
          assert.strictEqual(disk.goldStandardEnabled, false);
          assert.deepStrictEqual(yield* readServerGates, OFF);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            makeRealSettingsLayer(
              `sr4313f2-a4-${locked}-`,
              Layer.succeed(ManagedPolicy.ManagedPolicy, policy),
            ),
          ),
        );
      }
    }).pipe(Effect.provide(platform)),
  );

  it.effect("sr4313f2 A5: the server itself saves goldStandardEnabled true", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const settings = yield* ServerSettings.ServerSettingsService;
        const changes = yield* settings.subscribeChanges;
        const saved = yield* settings.updateSettings({
          goldStandardEnabled: true,
          threadGroupsEnabled: true,
        });
        assert.strictEqual(saved.threadGroupsEnabled, true, "canary: the save went through");
        assert.strictEqual(saved.goldStandardEnabled, false);
        const emitted = yield* changes.pipe(Stream.runHead, Effect.timeoutOption("5 seconds"));
        assert.isTrue(Option.isSome(emitted), "the save emitted no change");
        const value = Option.getOrThrow(Option.getOrThrow(emitted));
        assert.strictEqual(value.threadGroupsEnabled, true);
        assert.strictEqual(value.goldStandardEnabled, false);
        assert.strictEqual((yield* settings.getSettings).goldStandardEnabled, false);
        const raw = yield* fs.readFileString(config.settingsPath);
        console.log(`SRF2 A5 file after the save: ${raw.replace(/\s+/g, " ").trim()}`);
        assert.deepStrictEqual(yield* readServerGates, OFF);
      }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer("sr4313f2-a5-")));
    }).pipe(Effect.provide(platform)),
  );

  it.effect("sr4313f2 A6: environment variables and odd file values", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const names = [
        "GOLD_STANDARD_BUILD_ENABLED",
        "T3CODE_GOLD_STANDARD_BUILD_ENABLED",
        "T3CODE_GOLD_STANDARD_ENABLED",
        "T3CODE_GOLD_STANDARD",
        "T3_GOLD_STANDARD_ENABLED",
        "VITE_GOLD_STANDARD_ENABLED",
        "goldStandardEnabled",
      ];
      const before = names.map((name) => [name, process.env[name]] as const);
      for (const name of names) process.env[name] = "true";
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const [name, value] of before) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }),
      );
      assert.strictEqual(yield* GoldStandardGate.isGoldStandardBuildEnabled, false);
      const edits = [
        `{ "goldStandardEnabled": "true", "threadGroupsEnabled": true }`,
        `{ "goldStandardEnabled": 1, "threadGroupsEnabled": true }`,
        `{ "goldStandardEnabled": true, "GOLD_STANDARD_BUILD_ENABLED": true, "goldStandardBuildEnabled": true, "threadGroupsEnabled": true }`,
        `{ "goldStandard": { "enabled": true, "buildEnabled": true }, "goldStandardEnabled": true, "threadGroupsEnabled": true }`,
      ];
      for (const [index, edit] of edits.entries()) {
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.writeFileString(config.settingsPath, `${edit}\n`);
          const settings = yield* ServerSettings.ServerSettingsService;
          const read = yield* settings.getSettings;
          assert.strictEqual(read.goldStandardEnabled, false, `edit ${index}`);
          console.log(`SRF2 A6 edit ${index} canary=${String(read.threadGroupsEnabled)}`);
          assert.deepStrictEqual(yield* readServerGates, OFF, `edit ${index}`);
        }).pipe(Effect.scoped, Effect.provide(makeRealSettingsLayer(`sr4313f2-a6-${index}-`)));
      }
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("sr4313f2 A7: the client patch schema drops or refuses the key", () =>
    Effect.gen(function* () {
      const raw = { goldStandardEnabled: true, defaultAutoPull: true };
      const client = yield* Schema.decodeUnknownEffect(ClientServerSettingsPatch)(raw).pipe(
        Effect.match({
          onFailure: () => "refused" as const,
          onSuccess: (patch) => patch as Record<string, unknown>,
        }),
      );
      console.log(`SRF2 A7 client patch decode: ${JSON.stringify(client)}`);
      assert.isTrue(client === "refused" || !("goldStandardEnabled" in client));
      const server = Schema.decodeUnknownSync(ServerSettingsPatch)(raw) as Record<string, unknown>;
      console.log(`SRF2 A7 server patch decode keeps the key: ${"goldStandardEnabled" in server}`);
    }),
  );

  it.effect("sr4313f2 A8: no file that ships reads the gate from env, argv or a flag", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = path.resolve(import.meta.dirname, "../../../..");
      const gate = yield* fs.readFileString(
        path.join(repoRoot, "apps/server/src/goldStandard/GoldStandardGate.ts"),
      );
      assert.isFalse(/process\.env|argv|Config\.|globalThis|import\.meta\.env/.test(gate));
      const hits: Array<string> = [];
      const stack = ["apps", "packages"];
      const skip = new Set(["node_modules", "dist", "build", ".git", ".turbo", ".expo", ".vite"]);
      while (stack.length > 0) {
        const rel = stack.pop()!;
        const entries = yield* fs
          .readDirectory(path.join(repoRoot, rel))
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
        for (const entry of entries) {
          if (skip.has(entry)) continue;
          const child = `${rel}/${entry}`;
          const info = yield* fs.stat(path.join(repoRoot, child)).pipe(Effect.option);
          if (Option.isNone(info)) continue;
          if (info.value.type === "Directory") {
            stack.push(child);
            continue;
          }
          if (!/\.[cm]?[jt]sx?$/.test(entry) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry)) continue;
          const text = yield* fs
            .readFileString(path.join(repoRoot, child))
            .pipe(Effect.orElseSucceed(() => ""));
          if (!/gold/i.test(text)) continue;
          for (const [index, line] of text.split("\n").entries()) {
            if (
              /gold/i.test(line) &&
              /process\.env|import\.meta\.env|argv|Config\.(string|boolean|literal|option)/.test(line)
            ) {
              hits.push(`${child}:${index + 1}`);
            }
          }
        }
      }
      console.log(`SRF2 A8 env/flag readers naming gold: ${JSON.stringify(hits)}`);
      assert.deepStrictEqual(hits, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
