// Review probe for #4313 (scratch branch only, never merge).
// Question: can a plain write to settings.json, with no call through any API, turn the
// Gold Standard switch on in the real settings service?
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const layerServerSettings = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "sr4313-file-edit-" })),
    ),
  );

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.effect("sr4313 file edit: the next settings save keeps and loads the hand-written key", () =>
  Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const before = (yield* service.getSettings).goldStandardEnabled;
      yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }`);
      const cachedBeforeAnyReload = (yield* service.getSettings).goldStandardEnabled;
      yield* service.updateSettings({ threadGroupsEnabled: true });
      const afterUnrelatedSave = (yield* service.getSettings).goldStandardEnabled;
      const file = yield* fs.readFileString(config.settingsPath);
      console.log(
        "SR4313 file-edit save:",
        JSON.stringify({
          before,
          cachedBeforeAnyReload,
          afterUnrelatedSave,
          fileStillHasKey: /"goldStandardEnabled"\s*:\s*true/.test(file),
        }),
      );
    }).pipe(Effect.provide(layerServerSettings()));
  }).pipe(Effect.provide(platform)),
);

it.effect("sr4313 file edit: a server start reads the hand-written key", () =>
  Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }`);
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const atStart = (yield* service.getSettings).goldStandardEnabled;
      console.log("SR4313 file-edit start:", JSON.stringify({ atStart }));
    }).pipe(Effect.provide(layerServerSettings()));
  }).pipe(Effect.provide(platform)),
);

it.live("sr4313 file edit: the running server reloads it with no restart (real watcher)", () =>
  Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* service.start;
      const before = (yield* service.getSettings).goldStandardEnabled;
      const changes = yield* service.subscribeChanges;
      yield* fs.writeFileString(config.settingsPath, `{ "goldStandardEnabled": true }`);
      const published = yield* changes.pipe(
        Stream.filter((settings) => settings.goldStandardEnabled === true),
        Stream.runHead,
        Effect.timeoutOption(Duration.seconds(20)),
      );
      const after = (yield* service.getSettings).goldStandardEnabled;
      console.log(
        "SR4313 file-edit watcher:",
        JSON.stringify({
          before,
          published: Option.isSome(published) ? "published" : "TIMEOUT",
          after,
        }),
      );
    }).pipe(Effect.provide(layerServerSettings()));
  }).pipe(Effect.scoped, Effect.provide(platform)),
);
