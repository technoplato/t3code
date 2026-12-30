import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { PiSettings } from "../settings.ts";
import {
  PI_ENDPOINT_PROVIDER_ID,
  T3_PI_DEFAULT_LOCAL_API_KEY,
  T3_PI_ENDPOINT_API_KEY_ENV,
  T3_PI_ENDPOINT_SIDECAR_FILENAME,
  computePiCompactionSettings,
  ensurePiEndpointModelsMaterialized,
  normalizePiEndpointUrls,
  resolvePiInstanceEnvironment,
  syncPiEndpointModels,
} from "./endpointModels.ts";
import { piModelCapabilities } from "./modelCapabilities.ts";

const decodePiSettings = Schema.decodeUnknownSync(PiSettings);
const decodeEndpointUrl = Schema.decodeOption(PiSettings.fields.endpointUrl);
const decodeContextWindow = Schema.decodeOption(PiSettings.fields.contextWindow);

function makeJsonHttpClient(
  routes: Readonly<
    Record<
      string,
      | { readonly status?: number; readonly body: unknown }
      | ((headers: Readonly<Record<string, string>>) => {
          readonly status?: number;
          readonly body: unknown;
        })
    >
  >,
): HttpClient.HttpClient {
  return HttpClient.make((request) => {
    const handler = routes[request.url];
    if (handler === undefined) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } }),
        ),
      );
    }
    const resolved = typeof handler === "function" ? handler(request.headers) : handler;
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(resolved.body), {
          status: resolved.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });
}

const unreachableHttpClient = HttpClient.make(() => Effect.die(new Error("ECONNREFUSED")));

const NEMO_CHONK_ID = "OBLITERATUS/NemoChonk-Nano-95B-A7B-OBLITERATED";

const NEMO_CHONK_MODELS_PAYLOAD = {
  object: "list",
  data: [
    {
      id: NEMO_CHONK_ID,
      object: "model",
      architecture: {
        input_modalities: ["text", "image", "video"],
        output_modalities: ["text"],
      },
      meta: {
        n_ctx: 131_072,
        n_ctx_train: 1_048_576,
      },
    },
  ],
};

const NEMO_CHONK_PROPS_PAYLOAD = {
  default_generation_settings: {
    n_ctx: 131_072,
  },
  total_slots: 2,
  modalities: {
    vision: true,
    video: true,
  },
  chat_template_caps: {
    supports_reasoning_effort: true,
    reasoning_effort_levels: ["low", "high", "max"],
    reasoning_effort_rejected: ["minimal", "medium", "xhigh"],
  },
};

describe("PiSettings schema", () => {
  it("accepts clean URLs and positive integer strings or numbers while rejecting invalid input", () => {
    const decoded = decodePiSettings({
      enabled: true,
      endpointUrl: " http://127.0.0.1:18106/v1/ ",
      endpointModel: " custom-model ",
      contextWindow: 131072,
      maxOutputTokens: "16384",
      homePath: " ~/.pi/colab ",
    });
    assert.equal(decoded.endpointUrl, "http://127.0.0.1:18106/v1/");
    assert.equal(decoded.endpointModel, "custom-model");
    assert.equal(decoded.contextWindow, "131072");
    assert.equal(decoded.maxOutputTokens, "16384");
    assert.equal(decoded.homePath, "~/.pi/colab");

    assert.isTrue(decodeEndpointUrl("https://api.example.com")._tag === "Some");
    assert.isTrue(decodeEndpointUrl("ftp://api.example.com")._tag === "None");
    assert.isTrue(decodeEndpointUrl("http://user:pass@127.0.0.1:8080")._tag === "None");
    assert.isTrue(decodeContextWindow("0")._tag === "None");
    assert.isTrue(decodeContextWindow("abc")._tag === "None");
  });
});

describe("normalizePiEndpointUrls", () => {
  it("normalizes bare origins, trailing slashes, and explicit /v1 paths without double /v1/v1", () => {
    assert.deepEqual(normalizePiEndpointUrls("http://127.0.0.1:18106"), {
      serverBaseUrl: "http://127.0.0.1:18106",
      baseV1Url: "http://127.0.0.1:18106/v1",
      modelsUrl: "http://127.0.0.1:18106/v1/models",
      propsUrl: "http://127.0.0.1:18106/props",
    });
    assert.deepEqual(normalizePiEndpointUrls("http://127.0.0.1:18106/v1/"), {
      serverBaseUrl: "http://127.0.0.1:18106",
      baseV1Url: "http://127.0.0.1:18106/v1",
      modelsUrl: "http://127.0.0.1:18106/v1/models",
      propsUrl: "http://127.0.0.1:18106/props",
    });
    assert.deepEqual(normalizePiEndpointUrls("https://router.example.com/api/v1"), {
      serverBaseUrl: "https://router.example.com/api",
      baseV1Url: "https://router.example.com/api/v1",
      modelsUrl: "https://router.example.com/api/v1/models",
      propsUrl: "https://router.example.com/api/props",
    });
    assert.isNull(normalizePiEndpointUrls(""));
    assert.isNull(normalizePiEndpointUrls("not-a-url"));
  });
});

describe("resolvePiInstanceEnvironment", () => {
  it.effect(
    "isolates PI_CODING_AGENT_DIR per endpoint/non-default instance and keeps secrets in env",
    () =>
      Effect.gen(function* () {
        const defaultPi = yield* resolvePiInstanceEnvironment({
          instanceId: "pi",
          config: decodePiSettings({}),
          environment: { [T3_PI_ENDPOINT_API_KEY_ENV]: "leaked" },
          launchHome: "/home/ada",
        });
        assert.isFalse(defaultPi.isolated);
        assert.isUndefined(defaultPi.env.PI_CODING_AGENT_DIR);
        assert.isUndefined(defaultPi.env[T3_PI_ENDPOINT_API_KEY_ENV]);

        const colab = yield* resolvePiInstanceEnvironment({
          instanceId: "colab",
          config: decodePiSettings({
            endpointUrl: "http://127.0.0.1:18106",
            apiKey: "sk-secret-key",
          }),
          environment: {},
          launchHome: "/home/ada",
        });
        assert.isTrue(colab.isolated);
        assert.equal(colab.agentDir, "/home/ada/.pi/t3-instances/colab/agent");
        assert.equal(colab.env.PI_CODING_AGENT_DIR, "/home/ada/.pi/t3-instances/colab/agent");
        assert.equal(colab.env[T3_PI_ENDPOINT_API_KEY_ENV], "sk-secret-key");

        const customHome = yield* resolvePiInstanceEnvironment({
          instanceId: "colab",
          config: decodePiSettings({
            endpointUrl: "http://127.0.0.1:18106",
            homePath: "~/custom-pi-agent",
          }),
          environment: {},
          launchHome: "/home/ada",
        });
        assert.isTrue(customHome.isolated);
        assert.equal(customHome.agentDir, "/home/ada/custom-pi-agent");
        assert.equal(customHome.env.PI_CODING_AGENT_DIR, "/home/ada/custom-pi-agent");
        assert.isUndefined(customHome.env[T3_PI_ENDPOINT_API_KEY_ENV]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("syncPiEndpointModels", () => {
  it.effect(
    "discovers single-model llama-server /v1/models + /props, maps supported thinking levels, and configures 24,576-token reserve compaction",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-endpoint-test-" });
        const client = makeJsonHttpClient({
          "http://127.0.0.1:18106/v1/models": { body: NEMO_CHONK_MODELS_PAYLOAD },
          "http://127.0.0.1:18106/props": { body: NEMO_CHONK_PROPS_PAYLOAD },
        });

        const result = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "http://127.0.0.1:18106/v1",
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));

        assert.equal(result.status, "synced");
        if (result.status !== "synced") return;
        assert.equal(result.baseV1Url, "http://127.0.0.1:18106/v1");
        assert.equal(result.models.length, 1);
        const model = result.models[0]!;
        assert.equal(model.id, NEMO_CHONK_ID);
        assert.equal(model.contextWindow, 131_072);
        assert.equal(model.maxTokens, 16_384);
        assert.deepEqual(model.input, ["text", "image"]);
        assert.isTrue(model.reasoning);
        assert.deepEqual(model.thinkingLevelMap, {
          minimal: null,
          low: "low",
          medium: null,
          high: "high",
          xhigh: null,
          max: "max",
        });

        // Verify T3 modelCapabilities only advertises valid levels (no medium/minimal/xhigh) and clamps default "medium" -> "high".
        const capabilities = piModelCapabilities(model, "medium");
        const thinkingOption = capabilities.optionDescriptors?.find(
          (descriptor) => descriptor.id === "thinking",
        );
        assert.isDefined(thinkingOption);
        if (thinkingOption?.type === "select") {
          assert.deepEqual(
            thinkingOption.options.map((choice) => [choice.id, choice.isDefault ?? false]),
            [
              ["off", false],
              ["low", false],
              ["high", true],
              ["max", false],
            ],
          );
        }

        const modelsJson = JSON.parse(yield* fs.readFileString(path.join(agentDir, "models.json")));
        assert.equal(
          modelsJson.providers[PI_ENDPOINT_PROVIDER_ID].apiKey,
          T3_PI_DEFAULT_LOCAL_API_KEY,
        );
        assert.equal(
          modelsJson.providers[PI_ENDPOINT_PROVIDER_ID].baseUrl,
          "http://127.0.0.1:18106/v1",
        );

        const settingsJson = JSON.parse(
          yield* fs.readFileString(path.join(agentDir, "settings.json")),
        );
        assert.equal(settingsJson.defaultProvider, PI_ENDPOINT_PROVIDER_ID);
        assert.equal(settingsJson.defaultModel, NEMO_CHONK_ID);
        assert.deepEqual(settingsJson.compaction, {
          enabled: true,
          reserveTokens: 24_576,
          keepRecentTokens: 20_000,
          modelOverrides: {
            [`${PI_ENDPOINT_PROVIDER_ID}/${NEMO_CHONK_ID}`]: {
              reserveTokens: 24_576,
              keepRecentTokens: 20_000,
            },
          },
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "never writes plaintext API keys to models.json and sends Bearer auth during endpoint discovery",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-secret-test-" });
        const rawSecret = "sk-top-secret-never-on-disk-987654";
        let seenAuthHeader: string | undefined;
        const client = makeJsonHttpClient({
          "https://llm.example.com/v1/models": (headers) => {
            seenAuthHeader = headers["authorization"];
            return {
              body: {
                data: [{ id: "qwen-coder-32b", context_length: 65_536 }],
              },
            };
          },
        });

        const result = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "https://llm.example.com",
            apiKey: rawSecret,
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));

        assert.equal(result.status, "synced");
        assert.equal(seenAuthHeader, `Bearer ${rawSecret}`);
        const modelsRaw = yield* fs.readFileString(path.join(agentDir, "models.json"));
        const settingsRaw = yield* fs.readFileString(path.join(agentDir, "settings.json"));
        assert.notInclude(modelsRaw, rawSecret);
        assert.notInclude(settingsRaw, rawSecret);
        assert.equal(
          JSON.parse(modelsRaw).providers[PI_ENDPOINT_PROVIDER_ID].apiKey,
          `$${T3_PI_ENDPOINT_API_KEY_ENV}`,
        );

        const unresolved = yield* syncPiEndpointModels({
          config: {
            ...decodePiSettings({ enabled: true, endpointUrl: "https://llm.example.com" }),
            apiKey: {
              provider: SecretProviderId.make("keychain"),
              reference: "op://Private/LLM/key",
            },
          },
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        assert.equal(unresolved.status, "invalid");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retains cached models.json when the server goes offline and reports an actionable warning when uncached",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-offline-test-" });

        // First probe when uncached and offline -> clear warning.
        const coldOffline = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "http://127.0.0.1:18106",
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, unreachableHttpClient));
        assert.equal(coldOffline.status, "unreachable");

        // Online probe populates models.json.
        const onlineClient = makeJsonHttpClient({
          "http://127.0.0.1:18106/v1/models": { body: NEMO_CHONK_MODELS_PAYLOAD },
          "http://127.0.0.1:18106/props": { body: NEMO_CHONK_PROPS_PAYLOAD },
        });
        const synced = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "http://127.0.0.1:18106",
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, onlineClient));
        assert.equal(synced.status, "synced");

        // Subsequent offline probe retains cached models.json instead of wiping it.
        const warmOffline = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "http://127.0.0.1:18106",
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, unreachableHttpClient));
        assert.equal(warmOffline.status, "cached");

        const retainedModels = JSON.parse(
          yield* fs.readFileString(path.join(agentDir, "models.json")),
        );
        assert.equal(
          retainedModels.providers[PI_ENDPOINT_PROVIDER_ID].models[0]?.id,
          NEMO_CHONK_ID,
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("scales compaction reserveTokens and keepRecentTokens cleanly across small and large windows", () => {
    assert.deepEqual(computePiCompactionSettings(131_072, 16_384), {
      reserveTokens: 24_576,
      keepRecentTokens: 20_000,
    });
    assert.deepEqual(computePiCompactionSettings(6_000, 1_024), {
      reserveTokens: 1_500,
      keepRecentTokens: 1_800,
    });
  });

  it.effect(
    "leaves user-owned ~/.pi/agent openai-compatible config untouched when no T3 ownership sidecar exists",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-user-owned-" });
        const userModels = {
          providers: {
            [PI_ENDPOINT_PROVIDER_ID]: {
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: "ollama",
              api: "openai-completions",
              models: [{ id: "qwen2.5-coder:32b" }],
            },
          },
        };
        const userSettings = {
          defaultProvider: PI_ENDPOINT_PROVIDER_ID,
          defaultModel: "qwen2.5-coder:32b",
          compaction: {
            enabled: true,
            reserveTokens: 12_000,
            modelOverrides: {
              [`${PI_ENDPOINT_PROVIDER_ID}/qwen2.5-coder:32b`]: { reserveTokens: 12_000 },
            },
          },
        };
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          `${JSON.stringify(userModels, null, 2)}\n`,
        );
        yield* fs.writeFileString(
          path.join(agentDir, "settings.json"),
          `${JSON.stringify(userSettings, null, 2)}\n`,
        );

        const disabled = yield* syncPiEndpointModels({
          config: decodePiSettings({ enabled: true, endpointUrl: "" }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, unreachableHttpClient));
        assert.equal(disabled.status, "none");

        yield* ensurePiEndpointModelsMaterialized({
          config: decodePiSettings({ enabled: true, endpointUrl: "" }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, unreachableHttpClient));

        assert.deepEqual(
          JSON.parse(yield* fs.readFileString(path.join(agentDir, "models.json"))),
          userModels,
        );
        assert.deepEqual(
          JSON.parse(yield* fs.readFileString(path.join(agentDir, "settings.json"))),
          userSettings,
        );
        assert.isFalse(yield* fs.exists(path.join(agentDir, T3_PI_ENDPOINT_SIDECAR_FILENAME)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "cleans models.json, settings.json compaction overrides, and sidecar independently when clearing a T3-managed endpointUrl",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-cleanup-" });
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          JSON.stringify({ providers: { custom: { baseUrl: "https://custom.invalid/v1" } } }),
        );
        yield* fs.writeFileString(
          path.join(agentDir, "settings.json"),
          JSON.stringify({
            theme: "dark",
            compaction: {
              enabled: true,
              modelOverrides: {
                "anthropic/claude-sonnet-4-6": { reserveTokens: 32_000 },
              },
            },
          }),
        );

        const client = makeJsonHttpClient({
          "http://127.0.0.1:18106/v1/models": { body: NEMO_CHONK_MODELS_PAYLOAD },
          "http://127.0.0.1:18106/props": { body: NEMO_CHONK_PROPS_PAYLOAD },
        });
        const synced = yield* syncPiEndpointModels({
          config: decodePiSettings({
            enabled: true,
            endpointUrl: "http://127.0.0.1:18106",
          }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        assert.equal(synced.status, "synced");
        assert.isTrue(yield* fs.exists(path.join(agentDir, T3_PI_ENDPOINT_SIDECAR_FILENAME)));

        // Simulate models.json already lacking "openai-compatible" before clearing endpointUrl.
        yield* fs.writeFileString(
          path.join(agentDir, "models.json"),
          JSON.stringify({ providers: { custom: { baseUrl: "https://custom.invalid/v1" } } }),
        );

        yield* ensurePiEndpointModelsMaterialized({
          config: decodePiSettings({ enabled: true, endpointUrl: "" }),
          agentDir,
        }).pipe(Effect.provideService(HttpClient.HttpClient, unreachableHttpClient));

        assert.isFalse(yield* fs.exists(path.join(agentDir, T3_PI_ENDPOINT_SIDECAR_FILENAME)));
        assert.deepEqual(JSON.parse(yield* fs.readFileString(path.join(agentDir, "models.json"))), {
          providers: { custom: { baseUrl: "https://custom.invalid/v1" } },
        });
        assert.deepEqual(
          JSON.parse(yield* fs.readFileString(path.join(agentDir, "settings.json"))),
          {
            theme: "dark",
            compaction: {
              enabled: true,
              modelOverrides: {
                "anthropic/claude-sonnet-4-6": { reserveTokens: 32_000 },
              },
            },
          },
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "re-syncs in ensurePiEndpointModelsMaterialized whenever endpointUrl, apiKey, endpointModel, contextWindow, or maxOutputTokens changes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const agentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-fingerprint-" });
        let modelHits = 0;
        const client = HttpClient.make((request) => {
          if (request.url.endsWith("/v1/models")) {
            modelHits += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    data: [{ id: NEMO_CHONK_ID }, { id: "alt-model" }],
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("Not found", { status: 404 })),
          );
        });

        const runEnsure = (patch: Record<string, unknown>) =>
          ensurePiEndpointModelsMaterialized({
            config: decodePiSettings({
              enabled: true,
              endpointUrl: "http://127.0.0.1:18106",
              ...patch,
            }),
            agentDir,
          }).pipe(Effect.provideService(HttpClient.HttpClient, client));

        yield* runEnsure({});
        assert.equal(modelHits, 1);

        // Identical config (including trailing /v1 normalization) fast-returns without probing.
        yield* runEnsure({ endpointUrl: "http://127.0.0.1:18106/v1/" });
        assert.equal(modelHits, 1);

        // Each config dimension invalidates the fingerprint and triggers a fresh sync.
        yield* runEnsure({ endpointUrl: "http://127.0.0.1:18107" });
        assert.equal(modelHits, 2);

        yield* runEnsure({ endpointUrl: "http://127.0.0.1:18107", apiKey: "sk-1" });
        assert.equal(modelHits, 3);

        yield* runEnsure({
          endpointUrl: "http://127.0.0.1:18107",
          apiKey: "sk-1",
          endpointModel: "alt-model",
        });
        assert.equal(modelHits, 4);

        yield* runEnsure({
          endpointUrl: "http://127.0.0.1:18107",
          apiKey: "sk-1",
          endpointModel: "alt-model",
          contextWindow: "65536",
        });
        assert.equal(modelHits, 5);

        yield* runEnsure({
          endpointUrl: "http://127.0.0.1:18107",
          apiKey: "sk-1",
          endpointModel: "alt-model",
          contextWindow: "65536",
          maxOutputTokens: "8192",
        });
        assert.equal(modelHits, 6);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
