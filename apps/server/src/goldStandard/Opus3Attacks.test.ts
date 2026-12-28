// OPUS3 attack tests for #4313 (scratch branch only, never merge). Each test asserts what the
// lock must do; a failure here is a way through.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardGate from "./GoldStandardGate.ts";

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const realSettings = (prefix: string, policy = ManagedPolicy.layerTest()) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(policy),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix }))),
  );

describe("OPUS3 attacks on the #4313 lock", () => {
  it.effect("OPUS3-A server-side updateSettings({ goldStandardEnabled: true }) stays off", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const svc = yield* ServerSettings.ServerSettingsService;
      const out = yield* svc.updateSettings({ goldStandardEnabled: true });
      assert.strictEqual(out.goldStandardEnabled, false, "updateSettings result");
      assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false, "getSettings");
      const disk = yield* fs
        .readFileString(config.settingsPath)
        .pipe(Effect.orElseSucceed(() => ""));
      assert.notInclude(disk, "goldStandardEnabled", "settings.json after save");
      const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(svc));
      assert.strictEqual(yield* gate, false, "server gate");
      const fromDisk = yield* ServerSettings.readServerSettingsFromDisk;
      assert.strictEqual(fromDisk.goldStandardEnabled, false, "readServerSettingsFromDisk");
    }).pipe(Effect.provide(realSettings("opus3-a-").pipe(Layer.provideMerge(platform)))),
  );

  it.effect("OPUS3-B policy lock true + file true + save true: every reader still false", () =>
    Effect.gen(function* () {
      const policy = yield* ManagedPolicy.fromDocument("/test/opus3-policy.json", {
        schemaVersion: 1,
        organization: "OPUS3",
        settings: { goldStandardEnabled: { value: true, locked: true } },
      });
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }\n`);
        const svc = yield* ServerSettings.ServerSettingsService;
        const saved = yield* svc
          .updateSettings({ goldStandardEnabled: true })
          .pipe(Effect.orElseSucceed(() => null));
        if (saved !== null) assert.strictEqual(saved.goldStandardEnabled, false, "save result");
        assert.strictEqual((yield* svc.getSettings).goldStandardEnabled, false, "getSettings");
        const gate = yield* GoldStandardGate.makeGoldStandardGate(Option.some(svc));
        assert.strictEqual(yield* gate, false, "server gate");
      }).pipe(
        Effect.provide(
          realSettings("opus3-b-", Layer.succeed(ManagedPolicy.ManagedPolicy, policy)).pipe(
            Layer.provideMerge(platform),
          ),
        ),
      );
    }).pipe(Effect.provide(platform)),
  );

  it.effect("OPUS3-C environment variables and argv flags cannot set the build key", () =>
    Effect.gen(function* () {
      const names = [
        "T3CODE_GOLD_STANDARD_BUILD",
        "T3CODE_GOLD_STANDARD",
        "T3CODE_GOLD_STANDARD_ENABLED",
        "T3CODE_GOLD_STANDARD_BUILD_ENABLED",
        "GOLD_STANDARD_BUILD_ENABLED",
        "T3_GOLD_STANDARD",
        "NODE_ENV",
        "VITEST",
      ];
      const saved = names.map((name) => [name, process.env[name]] as const);
      const argv = process.argv.slice();
      for (const name of names) process.env[name] = name === "NODE_ENV" ? "test" : "1";
      process.argv.push("--gold-standard", "--gold-standard-build", "--goldStandardEnabled=true");
      const enabled = yield* GoldStandardGate.isGoldStandardBuildEnabled;
      const clamp = yield* GoldStandardGate.makeGoldStandardSettingsClamper;
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      process.argv.splice(0, process.argv.length, ...argv);
      assert.strictEqual(enabled, false);
      assert.strictEqual(clamp({ goldStandardEnabled: true }).goldStandardEnabled, false);
    }),
  );
});
