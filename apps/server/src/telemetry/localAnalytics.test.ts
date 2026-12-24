import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import { expect } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { projectEvent } from "./eventProjection.ts";
import {
  ensureLocalAnalyticsToken,
  LOCAL_ANALYTICS_DIR_NAME,
  LOCAL_ANALYTICS_INGEST_PATH,
  LOCAL_ANALYTICS_TOKEN_HEADER,
  type LocalAnalyticsEventRecord,
} from "./localAnalytics.ts";

const layerLocalAnalyticsIngestDeps = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-local-ingest-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("LocalAnalytics", (it) => {
  it.effect(
    "writes full-tier events locally to daily NDJSON and blocks upstream ingest.t3.codes by default",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const upstreamRequests: Array<string> = [];
        const client = HttpClient.make((request) => {
          upstreamRequests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
          );
        });

        const serverConfigLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
          prefix: "t3-local-ana-",
        });
        yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const analytics = yield* AnalyticsService.AnalyticsService;
          // Upstream tier is off, and ingest host defaults to https://ingest.t3.codes.
          assert.isFalse(
            yield* analytics.record("client.connected", {
              surface: "mobile",
              clientOs: "visionOS",
              clientDeviceType: "tablet",
              deviceModel: "Apple Vision Pro",
              connectionMethod: "tailscale",
            }),
          );
          assert.isFalse(
            yield* analytics.record("feature.used", {
              feature: "terminal.open",
              surface: "mobile",
              deviceModel: "iPhone 17 Pro Max",
              clientOs: "iOS",
              clientDeviceType: "phone",
            }),
          );
          assert.isFalse(
            yield* analytics.record("client.disconnected", {
              surface: "mobile",
              deviceModel: "Apple Vision Pro",
              durationSeconds: 185,
            }),
          );
          yield* analytics.flush;

          // Zero requests ever left to upstream https://ingest.t3.codes.
          expect(upstreamRequests).toEqual([]);

          const analyticsDir = path.join(config.stateDir, LOCAL_ANALYTICS_DIR_NAME);
          const files = yield* fs.readDirectory(analyticsDir);
          expect(files.length).toBe(1);
          const raw = yield* fs.readFileString(path.join(analyticsDir, files[0]!));
          const rows = raw
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as LocalAnalyticsEventRecord);
          expect(rows.map((r) => r.event)).toEqual([
            "client.connected",
            "feature.used",
            "client.disconnected",
          ]);
          expect(rows[0]?.properties).toMatchObject({
            surface: "mobile",
            deviceModel: "Apple Vision Pro",
            connectionMethod: "tailscale",
          });
          expect(rows[1]?.properties).toMatchObject({
            feature: "terminal.open",
            surface: "mobile",
            deviceModel: "iPhone 17 Pro Max",
            clientOs: "iOS",
          });
          expect(rows[2]?.properties).toMatchObject({
            surface: "mobile",
            deviceModel: "Apple Vision Pro",
            durationSeconds: 185,
          });
        }).pipe(
          Effect.provide(
            AnalyticsService.layer.pipe(
              Layer.provideMerge(serverConfigLayer),
              Layer.provide(
                Layer.mergeAll(
                  ConfigProvider.layer(
                    ConfigProvider.fromUnknown({
                      T3CODE_TELEMETRY_HOST: "https://ingest.t3.codes",
                    }),
                  ),
                  Layer.succeed(HostProcess.Environment, {
                    T3CODE_LOCAL_ANALYTICS_ENABLED: "true",
                  }),
                  Layer.succeed(HostProcess.Platform, "darwin"),
                  Layer.succeed(HostProcess.Architecture, "arm64"),
                  Layer.succeed(HttpClient.HttpClient, client),
                  ManagedPolicy.layerTest(),
                  ServerSettings.layerTest({ telemetryTier: "off" }),
                ),
              ),
            ),
          ),
        );
      }),
  );

  it.effect("projects device metadata onto feature.used only at full tier", () =>
    Effect.sync(() => {
      const minimal = projectEvent("minimal", "feature.used", {
        feature: "terminal.open",
        surface: "mobile",
        deviceModel: "Apple Vision Pro",
      });
      const full = projectEvent("full", "feature.used", {
        feature: "terminal.open",
        surface: "mobile",
        deviceModel: "Apple Vision Pro",
        clientOs: "visionOS",
      });
      expect(minimal?.properties).toEqual({ feature: "terminal.open", surface: "mobile" });
      expect(full?.properties).toEqual({
        feature: "terminal.open",
        surface: "mobile",
        deviceModel: "Apple Vision Pro",
        clientOs: "visionOS",
      });
    }),
  );
});

it.layer(layerLocalAnalyticsIngestDeps)("LocalAnalytics HTTP ingest", (it) => {
  it.effect(
    "authenticates POST /api/local-analytics/ingest, rejects invalid tokens, and deduplicates forwarded UUIDs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const config = yield* ServerConfig.ServerConfig;
        const routeDeps = Layer.mergeAll(
          ServerConfig.layer(config),
          Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth),
        );
        const services = yield* Layer.build(
          HttpRouter.serve(ServerHttp.layerLocalAnalyticsIngestRoute, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.provide(routeDeps), Layer.provideMerge(NodeHttpServer.layerTest)),
        );
        const client = Context.get(services, HttpClient.HttpClient);
        const token = yield* ensureLocalAnalyticsToken(config.stateDir);

        const sampleBatch = {
          schemaVersion: 2 as const,
          events: [
            {
              schemaVersion: 2 as const,
              uuid: "019c0000-0000-7000-8000-000000000001",
              event: "client.connected",
              capturedAt: "2026-12-24T15:30:00.000Z",
              installId: "a".repeat(64),
              sourceHost: "laptop.local",
              source: "local" as const,
              context: { os: "macOS", arch: "arm64" },
              properties: { surface: "desktop", deviceModel: "MacBook Pro" },
            },
          ],
        };

        const post = (headers: Record<string, string>) =>
          client.execute(
            HttpClientRequest.post(LOCAL_ANALYTICS_INGEST_PATH, {
              headers: { "content-type": "application/json", ...headers },
              body: HttpBody.text(JSON.stringify(sampleBatch), "application/json"),
            }),
          );

        // Missing or wrong token is rejected.
        expect((yield* post({})).status).toBe(401);
        expect((yield* post({ [LOCAL_ANALYTICS_TOKEN_HEADER]: "wrong-token" })).status).toBe(401);

        // Valid token succeeds on first delivery and deduplicates on retry.
        const first = yield* post({ [LOCAL_ANALYTICS_TOKEN_HEADER]: token });
        expect(first.status).toBe(200);
        expect(yield* first.json).toEqual({ accepted: 1, skipped: 0 });

        const retry = yield* post({ [LOCAL_ANALYTICS_TOKEN_HEADER]: token });
        expect(retry.status).toBe(200);
        expect(yield* retry.json).toEqual({ accepted: 0, skipped: 1 });

        const raw = yield* fs.readFileString(
          path.join(config.stateDir, LOCAL_ANALYTICS_DIR_NAME, "events-2026-12-24.ndjson"),
        );
        const lines = raw
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as LocalAnalyticsEventRecord);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
          uuid: "019c0000-0000-7000-8000-000000000001",
          sourceHost: "laptop.local",
          source: "forwarded",
        });
      }),
  );
});
