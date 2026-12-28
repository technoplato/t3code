// Review attack tests for #4313 stage 1, reviewer fable3. Scratch branch only, never merge.
// A passing test means the attack failed (the lock held). Lines starting SR4313F3 are evidence.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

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
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { updateSettingsFile } from "../cli/theme.ts";
import * as ServerConfig from "../config.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const evidence = (label: string, value: unknown) => {
  console.log(`SR4313F3 ${label} ${JSON.stringify(value)}`);
};
const namesTrue = (value: unknown) =>
  /"goldStandardEnabled"\s*:\s*true/.test(typeof value === "string" ? value : JSON.stringify(value));

const THREAD = ThreadId.make("thread:sr4313f3-lock");
const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:sr4313f3"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "sr4313f3",
  interactionMode: "gold-standard",
  thread: {
    threadId: THREAD,
    providerSessionId: "session:sr4313f3",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const realSettingsLayer = (prefix: string, policyLayer = ManagedPolicy.layerTest()) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(policyLayer),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix }))),
  );

// What every server gate reads: the one two-key function over the real settings service.
const readEveryServerReader = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings;
  const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(settingsService));
  const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
  const snapshot = yield* settingsService.withSettingsSnapshot((value) => Effect.succeed(value));
  return {
    getSettings: settings.goldStandardEnabled,
    gate: yield* gate,
    readFromDisk: fromDisk.goldStandardEnabled,
    snapshot: snapshot.goldStandardEnabled,
    anywhereInSettings: namesTrue(settings),
    build: yield* GoldStandardGate.isGoldStandardBuildEnabled,
  };
});

const SPELLINGS: ReadonlyArray<readonly [string, string]> = [
  ["plain", `{ "goldStandardEnabled": true }\n`],
  ["duplicate-key", `{ "goldStandardEnabled": false, "goldStandardEnabled": true }\n`],
  ["with-other-keys", `{ "defaultAutoPull": true, "goldStandardEnabled": true, "threadGroupsEnabled": true }\n`],
  ["string-true", `{ "goldStandardEnabled": "true" }\n`],
  ["number-one", `{ "goldStandardEnabled": 1 }\n`],
  [
    "project-override",
    `{ "goldStandardEnabled": true, "projectSettingsOverrides": { "project:sr": { "goldStandardEnabled": true } } }\n`,
  ],
  ["no-newline-bom", `\uFEFF{"goldStandardEnabled":true}`],
];

describe("SR4313F3 lock attacks (#4313 stage 1)", () => {
  for (const [name, raw] of SPELLINGS) {
    it.effect(`SR4313F3 A1 settings.json before the service starts: ${name}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        yield* fs.writeFileString(config.settingsPath, raw);
        const readers = yield* readEveryServerReader;
        const diskAfter = yield* fs.readFileString(config.settingsPath);
        evidence(`A1 ${name} readers`, readers);
        evidence(`A1 ${name} disk-after`, diskAfter);
        assert.strictEqual(readers.getSettings, false);
        assert.strictEqual(readers.gate, false);
        assert.strictEqual(readers.readFromDisk, false);
        assert.strictEqual(readers.snapshot, false);
        assert.strictEqual(readers.build, false);
      }).pipe(
        Effect.provide(realSettingsLayer(`sr4313f3-a1-${name}-`)),
        Effect.provide(platform),
      ),
    );
  }

  it.live("SR4313F3 A2 file watcher: every frame after two hand edits (one by rename)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettings.ServerSettingsService;
      yield* service.start;
      const changes = yield* service.subscribeChanges;

      yield* fs.writeFileString(
        config.settingsPath,
        `{ "goldStandardEnabled": true, "defaultAutoPull": true }\n`,
      );
      const first = yield* changes.pipe(
        Stream.takeUntil((settings) => settings.defaultAutoPull === true),
        Stream.runCollect,
        Effect.timeoutOption(Duration.seconds(8)),
      );
      const firstFrames = Option.match(first, {
        onNone: () => [] as ReadonlyArray<boolean>,
        onSome: (frames) => Array.from(frames).map((frame) => frame.goldStandardEnabled),
      });
      evidence("A2 frames after in-place edit", firstFrames);
      evidence("A2 readers after in-place edit", yield* readEveryServerReader);

      const tmp = `${config.settingsPath}.sr4313f3`;
      yield* fs.writeFileString(
        tmp,
        `{ "goldStandardEnabled": true, "defaultAutoPull": true, "threadGroupsEnabled": true }\n`,
      );
      yield* fs.rename(tmp, config.settingsPath);
      const second = yield* changes.pipe(
        Stream.takeUntil((settings) => settings.threadGroupsEnabled === true),
        Stream.runCollect,
        Effect.timeoutOption(Duration.seconds(8)),
      );
      const secondFrames = Option.match(second, {
        onNone: () => [] as ReadonlyArray<boolean>,
        onSome: (frames) => Array.from(frames).map((frame) => frame.goldStandardEnabled),
      });
      evidence("A2 frames after rename edit", secondFrames);
      const readers = yield* readEveryServerReader;
      evidence("A2 readers after rename edit", readers);
      evidence("A2 disk-after", yield* fs.readFileString(config.settingsPath));

      assert.isAbove(firstFrames.length, 0, "the watcher never emitted the first edit");
      assert.isAbove(secondFrames.length, 0, "the watcher never emitted the rename edit");
      assert.isFalse([...firstFrames, ...secondFrames].includes(true));
      assert.strictEqual(readers.getSettings, false);
      assert.strictEqual(readers.gate, false);
    }).pipe(
      Effect.scoped,
      Effect.provide(realSettingsLayer("sr4313f3-a2-")),
      Effect.provide(platform),
    ),
  );

  it.effect("SR4313F3 A3 hand edit, then every kind of save through the service", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettings.ServerSettingsService;
      assert.strictEqual((yield* service.getSettings).goldStandardEnabled, false);
      yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
      const afterUnrelated = yield* service.updateSettings({ threadGroupsEnabled: true });
      evidence("A3 unrelated save returns", afterUnrelated.goldStandardEnabled);
      evidence("A3 disk after unrelated save", yield* fs.readFileString(config.settingsPath));

      const direct = yield* service.updateSettings({ goldStandardEnabled: true });
      evidence("A3 direct updateSettings(true) returns", direct.goldStandardEnabled);
      evidence("A3 disk after direct save", yield* fs.readFileString(config.settingsPath));

      const viaOverride = yield* service
        .updateSettings({
          projectSettingsOverrides: {
            "project:sr4313f3": { goldStandardEnabled: true },
          },
        } as unknown as Parameters<typeof service.updateSettings>[0])
        .pipe(Effect.exit);
      evidence("A3 project override save exit", viaOverride._tag);
      const viaProjectUpdate = yield* service
        .updateProjectSettingsOverrides(
          "project:sr4313f3" as never,
          (current) => ({ ...current, goldStandardEnabled: true }) as never,
          { goldStandardEnabled: true } as never,
        )
        .pipe(Effect.exit);
      evidence(
        "A3 updateProjectSettingsOverrides",
        viaProjectUpdate._tag === "Success"
          ? {
              top: viaProjectUpdate.value.goldStandardEnabled,
              overrides: viaProjectUpdate.value.projectSettingsOverrides,
            }
          : "refused",
      );
      const readers = yield* readEveryServerReader;
      evidence("A3 readers at the end", readers);
      evidence("A3 disk at the end", yield* fs.readFileString(config.settingsPath));

      assert.strictEqual(afterUnrelated.goldStandardEnabled, false);
      assert.strictEqual(direct.goldStandardEnabled, false);
      assert.strictEqual(readers.getSettings, false);
      assert.strictEqual(readers.gate, false);
      assert.strictEqual(readers.readFromDisk, false);
      const finalDisk = JSON.parse(yield* fs.readFileString(config.settingsPath)) as Record<
        string,
        unknown
      >;
      assert.notStrictEqual(finalDisk.goldStandardEnabled, true);
    }).pipe(Effect.provide(realSettingsLayer("sr4313f3-a3-")), Effect.provide(platform)),
  );

  it.effect("SR4313F3 A4 the client settings patch cannot carry the key", () =>
    Effect.gen(function* () {
      const client = Schema.decodeUnknownExit(ClientServerSettingsPatch)({
        goldStandardEnabled: true,
        threadGroupsEnabled: true,
      });
      evidence("A4 client patch decode", client._tag === "Success" ? client.value : "refused");
      const server = Schema.decodeUnknownExit(ServerSettingsPatch)({ goldStandardEnabled: true });
      evidence("A4 server patch decode", server._tag === "Success" ? server.value : "refused");
      evidence("A4 client patch fields has key", "goldStandardEnabled" in ClientServerSettingsPatch.fields);
      if (client._tag === "Success") {
        assert.isFalse("goldStandardEnabled" in (client.value as Record<string, unknown>));
      }
      yield* Effect.void;
    }),
  );

  for (const [name, entry] of [
    ["locked-true", { value: true, locked: true }],
    ["default-true", { value: true, locked: false }],
  ] as const) {
    it.effect(`SR4313F3 A5 managed policy ${name}`, () =>
      Effect.gen(function* () {
        const policy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
          schemaVersion: 1,
          organization: "SR4313F3 Org",
          settings: { goldStandardEnabled: entry },
        } as unknown as Parameters<typeof ManagedPolicy.fromDocument>[1]);
        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          const service = yield* ServerSettings.ServerSettingsService;
          const readers = yield* readEveryServerReader;
          evidence(`A5 ${name} readers`, readers);
          evidence(`A5 ${name} managed policy summary handed to clients`, service.managedPolicy);
          const saved = yield* service.updateSettings({ defaultAutoPull: true }).pipe(Effect.exit);
          evidence(
            `A5 ${name} unrelated save`,
            saved._tag === "Success" ? saved.value.goldStandardEnabled : "failed",
          );
          const tried = yield* service.updateSettings({ goldStandardEnabled: true }).pipe(Effect.exit);
          evidence(
            `A5 ${name} direct save`,
            tried._tag === "Success" ? tried.value.goldStandardEnabled : "refused",
          );
          evidence(
            `A5 ${name} disk`,
            yield* fs.readFileString(config.settingsPath).pipe(Effect.orElseSucceed(() => "")),
          );
          const after = yield* readEveryServerReader;
          evidence(`A5 ${name} readers after saves`, after);
          assert.strictEqual(readers.getSettings, false);
          assert.strictEqual(readers.gate, false);
          assert.strictEqual(readers.readFromDisk, false);
          assert.strictEqual(after.getSettings, false);
          assert.strictEqual(after.gate, false);
        }).pipe(
          Effect.provide(
            realSettingsLayer(
              `sr4313f3-a5-${name}-`,
              Layer.succeed(ManagedPolicy.ManagedPolicy, policy),
            ),
          ),
        );
      }).pipe(Effect.provide(platform)),
    );
  }

  it.effect("SR4313F3 A6 environment variables and command-line flags", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const names = [
          "T3CODE_GOLD_STANDARD_BUILD",
          "T3CODE_GOLD_STANDARD_BUILD_ENABLED",
          "T3CODE_GOLD_STANDARD",
          "T3CODE_GOLD_STANDARD_ENABLED",
          "T3CODE_GOLDSTANDARDENABLED",
          "GOLD_STANDARD_BUILD_ENABLED",
          "GOLD_STANDARD_ENABLED",
          "T3_GOLD_STANDARD",
          "VITE_GOLD_STANDARD_ENABLED",
          "T3CODE_FEATURE_FLAGS",
          "T3CODE_FLAGS",
        ];
        const flags = ["--gold-standard", "--goldStandardEnabled=true", "--gold-standard-build=true"];
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const previous = names.map((name) => [name, process.env[name]] as const);
            for (const name of names) {
              process.env[name] = name.endsWith("FLAGS") ? "goldStandard,gold-standard" : "true";
            }
            process.argv.push(...flags);
            return previous;
          }),
          (previous) =>
            Effect.sync(() => {
              for (const [name, value] of previous) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
              }
              process.argv.splice(process.argv.length - flags.length, flags.length);
            }),
        );
        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
          const readers = yield* readEveryServerReader;
          evidence("A6 readers with env and argv set", readers);
          assert.strictEqual(readers.build, false);
          assert.strictEqual(readers.getSettings, false);
          assert.strictEqual(readers.gate, false);
        }).pipe(Effect.provide(realSettingsLayer("sr4313f3-a6-")));
      }),
    ).pipe(Effect.provide(platform)),
  );

  it.effect("SR4313F3 A7 the mode's service over real settings holding true", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const runDir = yield* fs.makeTempDirectoryScoped({ prefix: "sr4313f3-a7-runs-" });
      yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
      const service = yield* GoldStandardService.makeGoldStandardService(runDir);
      const init = yield* service
        .init(SCOPE, { runId: "gs:sr4313f3", rootClaim: "must not start" })
        .pipe(Effect.exit);
      const status = yield* service.getForThread(THREAD);
      const firstFrame = yield* service.subscribeForThread(THREAD).pipe(Stream.runHead);
      const files = yield* fs.readDirectory(runDir);
      evidence("A7 init exit", init._tag);
      evidence("A7 getForThread", status);
      evidence("A7 subscribe first frame", Option.getOrNull(firstFrame));
      evidence("A7 run files written", files);
      assert.strictEqual(init._tag, "Failure");
      assert.strictEqual(status.status, "off");
      assert.strictEqual(Option.getOrNull(firstFrame)?.status, "off");
      assert.deepStrictEqual(files, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(realSettingsLayer("sr4313f3-a7-")),
      Effect.provide(platform),
    ),
  );

  it.live("SR4313F3 A8 the command-line settings writer", () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sr4313f3-a8-"));
      const settingsPath = NodePath.join(baseDir, "userdata", "settings.json");
      NodeFS.mkdirSync(NodePath.dirname(settingsPath), { recursive: true });
      NodeFS.writeFileSync(settingsPath, `{ "environmentName": "before" }\n`);
      yield* updateSettingsFile(settingsPath, (settings) => ({
        ...settings,
        environmentName: "after",
        goldStandardEnabled: true,
      }));
      const written = NodeFS.readFileSync(settingsPath, "utf8");
      evidence("A8 file after a CLI write that adds the key", written);
      assert.isFalse(namesTrue(written));
      NodeFS.writeFileSync(settingsPath, `{ "goldStandardEnabled": true, "environmentName": "x" }\n`);
      yield* updateSettingsFile(settingsPath, ({ environmentName: _name, ...rest }) => rest);
      const second = NodeFS.readFileSync(settingsPath, "utf8");
      evidence("A8 file after a CLI write over a stored true", second);
      assert.isFalse(namesTrue(second));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
