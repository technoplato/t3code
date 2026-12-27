// Review attacks for #4313 (scratch branch only, never merged): try to reach Gold Standard
// while the server switch `goldStandardEnabled` is off, and try to turn the switch on as a client.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import {
  ClientServerSettingsPatch,
  ServerSettings as ServerSettingsSchema,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { createGoldStandardRun } from "@t3tools/shared/goldStandard";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const NOW = IsoDateTime.make("2026-12-27T21:00:00.000Z");
const THREAD = ThreadId.make("thread:sr4313-attack");

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:test"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test",
  interactionMode: "gold-standard",
  thread: {
    threadId: THREAD,
    providerSessionId: "session:test",
    providerInstanceId: ProviderInstanceId.make("claude_main"),
  },
  client: undefined,
};

const seedVerifiedRun = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = createGoldStandardRun({
      runId: "gs:preexisting",
      threadId: THREAD,
      rootClaim: "Preexisting verified run",
      rootSummary: "Verified before the switch existed.",
      now: NOW,
    });
    const verified = {
      ...base,
      phase: "verified",
      cells: { "cell:root": { ...base.cells["cell:root"], status: "verified" } },
      metaAudit: {
        passed: true,
        sourceCaptured: true,
        totalCells: 1,
        verifiedCells: 1,
        maxDepthReached: 0,
        understandingComplete: true,
        readingCount: 1,
        allRoutesBlindAndCalibrated: true,
        isolationDisjoint: true,
        isolationVerifiedFromThreads: true,
        crossFamilyVerified: true,
        receiptsCount: 1,
        receiptsFresh: true,
        ideasTotal: 0,
        ideasHandled: 0,
        canaryPassed: true,
        metaAuditorPassed: true,
        violations: [],
        auditedAt: NOW,
      },
    };
    yield* fs.writeFileString(
      path.join(dir, `${GoldStandardService.safeRunBasename("gs:preexisting")}.json`),
      JSON.stringify(verified),
    );
  });

describe("sr4313 attacks: service", () => {
  it.effect("on -> off -> on -> off: a run marked verified on disk shows only while on", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-toggle-" });
      yield* seedVerifiedRun(dir);
      const settings = yield* ServerSettings.ServerSettingsService;
      const service = yield* GoldStandardService.makeGoldStandardService(dir);
      const read = service
        .getForThread(THREAD)
        .pipe(Effect.map((r) => `${r.status}/${r.summary === null ? "null" : r.summary.phase}`));
      const seen: Array<string> = [];
      seen.push(yield* read);
      yield* settings.updateSettings({ goldStandardEnabled: false });
      seen.push(yield* read);
      const denied: Array<string> = [];
      for (const [name, call] of [
        ["status", service.status(SCOPE, { runId: "gs:preexisting" })],
        ["init", service.init(SCOPE, { runId: "gs:new-while-off", rootClaim: "Should not start" })],
        ["understand", service.understand(SCOPE, { runId: "gs:preexisting" })],
        [
          "evaluate",
          service.evaluate(SCOPE, { runId: "gs:preexisting", cellId: "cell:root", summary: "x" }),
        ],
        [
          "decompose",
          service.decompose(SCOPE, {
            runId: "gs:preexisting",
            cellId: "cell:root",
            children: [{ claim: "a" }, { claim: "b" }],
          }),
        ],
        [
          "recompose",
          service.recompose(SCOPE, {
            runId: "gs:preexisting",
            cellId: "cell:root",
            synthesizedSummary: "x",
          }),
        ],
        ["audit", service.audit(SCOPE, { runId: "gs:preexisting" })],
      ] as const) {
        const exit = yield* Effect.exit(call as Effect.Effect<unknown, { readonly code: string }>);
        denied.push(
          `${name}=${Exit.isSuccess(exit) ? "SERVED" : (JSON.stringify(exit.cause).match(/capability_denied/)?.[0] ?? "other-failure")}`,
        );
      }
      const created = yield* fs.exists(
        path.join(dir, `${GoldStandardService.safeRunBasename("gs:new-while-off")}.json`),
      );
      yield* settings.updateSettings({ goldStandardEnabled: true });
      seen.push(yield* read);
      yield* settings.updateSettings({ goldStandardEnabled: false });
      seen.push(yield* read);
      console.log("SR4313 service-toggle:", seen.join(" -> "));
      console.log("SR4313 service-off-calls:", denied.join(" "), `fileCreated=${created}`);
      assert.strictEqual(seen[1], "off/null");
      assert.strictEqual(seen[3], "off/null");
      assert.isFalse(created);
      assert.isTrue(denied.every((entry) => entry.endsWith("=capability_denied")));
    }).pipe(
      Effect.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.live("an open status subscription turns to off when the switch flips off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-sub-" });
      yield* seedVerifiedRun(dir);
      const settings = yield* ServerSettings.ServerSettingsService;
      const service = yield* GoldStandardService.makeGoldStandardService(dir);
      const fiber = yield* service.subscribeForThread(THREAD).pipe(
        Stream.map((r) => `${r.status}/${r.summary === null ? "null" : r.summary.phase}`),
        Stream.takeUntil((entry) => entry.startsWith("off")),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.sleep("300 millis");
      yield* settings.updateSettings({ goldStandardEnabled: false });
      const exit = yield* Fiber.join(fiber).pipe(Effect.timeout("5 seconds"), Effect.exit);
      const got = Exit.isSuccess(exit) ? Array.from(exit.value) : ["TIMEOUT-or-failure"];
      console.log("SR4313 service-subscription:", got.join(" -> "));
      assert.strictEqual(got[got.length - 1], "off/null");
    }).pipe(
      Effect.provide(ServerSettings.layerTest({ goldStandardEnabled: true })),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect("no settings service in reach means off, not on", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sr4313-nosettings-" });
      yield* seedVerifiedRun(dir);
      const service = yield* GoldStandardService.makeGoldStandardService(dir);
      const run = yield* service.getForThread(THREAD);
      const init = yield* Effect.exit(
        service.init(SCOPE, { runId: "gs:no-settings", rootClaim: "Should not start" }),
      );
      console.log(
        "SR4313 service-no-settings:",
        `${run.status}/${run.summary === null ? "null" : run.summary.phase}`,
        Exit.isSuccess(init) ? "init=SERVED" : "init=refused",
      );
      assert.strictEqual(run.status, "off");
      assert.isNull(run.summary);
      assert.isTrue(Exit.isFailure(init));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("the tool-visibility check needs the request scope to say the switch is on", () =>
    Effect.gen(function* () {
      const check = (scope: McpInvocationScope) =>
        Effect.sync(() => McpInvocationContext.goldStandardThreadsOnly()).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        );
      const unset = yield* check(SCOPE);
      const off = yield* check({ ...SCOPE, goldStandard: false });
      const on = yield* check({ ...SCOPE, goldStandard: true });
      console.log("SR4313 tool-visibility:", JSON.stringify({ unset, off, on }));
      assert.isFalse(unset);
      assert.isFalse(off);
      assert.isTrue(on);
    }),
  );
});

describe("sr4313 attacks: who can write the setting", () => {
  it("a client settings patch over WebSocket naming goldStandardEnabled", () => {
    const rpc = WsRpcGroup.requests.get(WS_METHODS.serverUpdateSettings);
    if (rpc === undefined) throw new Error("server.updateSettings is not registered");
    const decode = Schema.decodeUnknownExit(rpc.payloadSchema);
    const direct = decode({ patch: { goldStandardEnabled: true, threadGroupsEnabled: true } });
    console.log("SR4313 ws-patch direct:", JSON.stringify(direct));
    assert.isTrue(Exit.isSuccess(direct));
    if (Exit.isSuccess(direct)) {
      const patch = (direct.value as { readonly patch: Record<string, unknown> }).patch;
      assert.isFalse("goldStandardEnabled" in patch);
      assert.strictEqual(patch.threadGroupsEnabled, true);
    }
    const nested = decode({
      patch: {
        projectSettingsOverrides: { "project:x": { goldStandardEnabled: true } },
      },
    });
    console.log("SR4313 ws-patch project-override:", JSON.stringify(nested).slice(0, 400));
    const strict = Schema.decodeUnknownExit(ClientServerSettingsPatch)({
      goldStandardEnabled: true,
    });
    console.log("SR4313 client-patch schema:", JSON.stringify(strict));
    const serverSide = Schema.decodeUnknownExit(ServerSettingsPatch)({ goldStandardEnabled: true });
    console.log("SR4313 server-patch schema (server-internal):", JSON.stringify(serverSide));
  });

  it("the settings file: only a real boolean true turns it on", () => {
    const out: Array<string> = [];
    for (const value of [true, false, "true", 1, null, undefined]) {
      const exit = Schema.decodeUnknownExit(ServerSettingsSchema)(
        value === undefined ? {} : { goldStandardEnabled: value },
      );
      out.push(
        `${JSON.stringify(value)}=>${Exit.isSuccess(exit) ? String((exit.value as { goldStandardEnabled: boolean }).goldStandardEnabled) : "REJECTED"}`,
      );
    }
    console.log("SR4313 settings-file values:", out.join(" "));
    assert.strictEqual(out[1], "false=>false");
    assert.strictEqual(out[5], "undefined=>false");
  });
});
