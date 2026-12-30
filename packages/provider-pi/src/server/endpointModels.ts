import {
  SettingsSecretUnresolvedError,
  isSecretReference,
  settingsSecretLiteral,
} from "@t3tools/contracts/settingsSecretValue";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { PiSettings } from "../settings.ts";

export const PI_ENDPOINT_PROVIDER_ID = "openai-compatible";
export const T3_PI_ENDPOINT_API_KEY_ENV = "T3_PI_ENDPOINT_API_KEY";
export const T3_PI_DEFAULT_LOCAL_API_KEY = "local";
export const T3_PI_ENDPOINT_SIDECAR_FILENAME = ".t3-pi-endpoint.json";

const DEFAULT_ENDPOINT_PROBE_TIMEOUT_MS = 2_800;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const PI_EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

type PiEffortLevel = (typeof PI_EFFORT_LEVELS)[number];

export interface NormalizedPiEndpointUrls {
  readonly serverBaseUrl: string;
  readonly baseV1Url: string;
  readonly modelsUrl: string;
  readonly propsUrl: string;
}

export interface PiCompactionTuning {
  readonly reserveTokens: number;
  readonly keepRecentTokens: number;
}

export interface PiMaterializedEndpointModel {
  readonly id: string;
  readonly name: string;
  readonly reasoning: boolean;
  readonly input: ReadonlyArray<"text" | "image">;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly cost: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
  readonly compat?: Readonly<Record<string, unknown>>;
}

export type PiEndpointSyncResult =
  | { readonly status: "none" }
  | {
      readonly status: "synced";
      readonly serverBaseUrl: string;
      readonly baseV1Url: string;
      readonly models: ReadonlyArray<PiMaterializedEndpointModel>;
      readonly compaction: PiCompactionTuning;
    }
  | {
      readonly status: "cached";
      readonly serverBaseUrl: string;
      readonly warning: string;
    }
  | {
      readonly status: "unauthorized";
      readonly serverBaseUrl: string;
      readonly warning: string;
    }
  | {
      readonly status: "unreachable";
      readonly serverBaseUrl: string;
      readonly warning: string;
    }
  | {
      readonly status: "invalid";
      readonly warning: string;
    };

const PiEndpointSidecar = Schema.Struct({
  managedByT3: Schema.Literal(true),
  configFingerprint: Schema.String,
  touchedTopLevelCompaction: Schema.Boolean,
  hadUserCompaction: Schema.optional(Schema.Boolean),
});
type PiEndpointSidecar = typeof PiEndpointSidecar.Type;

const decodeJsonObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodePiEndpointSidecar = Schema.decodeUnknownOption(
  Schema.fromJsonString(PiEndpointSidecar),
);
const encodeJsonObject = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function sanitizePiInstanceDirectorySegment(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed) &&
    trimmed !== "." &&
    trimmed !== ".." &&
    !trimmed.includes("..")
  ) {
    return trimmed;
  }
  const safe = trimmed
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 48);
  return `${safe || "instance"}-${fnv1aHex(trimmed)}`;
}

export interface PiResolvedAgentDir {
  readonly agentDir: string;
  readonly isolated: boolean;
  readonly explicit: boolean;
}

export const resolvePiInstanceAgentDir = Effect.fnUntraced(function* (input: {
  readonly instanceId: string;
  readonly config: Pick<PiSettings, "homePath" | "endpointUrl"> | undefined;
  readonly environment: NodeJS.ProcessEnv;
  readonly launchHome: string;
}) {
  const path = yield* Path.Path;
  const defaultAgentDir = path.resolve(path.join(input.launchHome, ".pi", "agent"));
  const homePath = input.config?.homePath.trim() ?? "";
  if (homePath.length > 0) {
    const resolved = path.resolve(expandHomePath(homePath, input.launchHome));
    return {
      agentDir: resolved,
      isolated: resolved !== defaultAgentDir,
      explicit: true,
    } satisfies PiResolvedAgentDir;
  }
  const envAgentDir = input.environment.PI_CODING_AGENT_DIR?.trim() ?? "";
  if (envAgentDir.length > 0) {
    const resolved = path.resolve(expandHomePath(envAgentDir, input.launchHome));
    return {
      agentDir: resolved,
      isolated: resolved !== defaultAgentDir,
      explicit: true,
    } satisfies PiResolvedAgentDir;
  }
  const endpointUrl = input.config?.endpointUrl.trim() ?? "";
  if (endpointUrl.length > 0 || input.instanceId !== "pi") {
    const segment = sanitizePiInstanceDirectorySegment(input.instanceId);
    return {
      agentDir: path.resolve(path.join(input.launchHome, ".pi", "t3-instances", segment, "agent")),
      isolated: true,
      explicit: false,
    } satisfies PiResolvedAgentDir;
  }
  return {
    agentDir: defaultAgentDir,
    isolated: false,
    explicit: false,
  } satisfies PiResolvedAgentDir;
});

export const resolvePiInstanceEnvironment = Effect.fnUntraced(function* (input: {
  readonly instanceId: string;
  readonly config: PiSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly launchHome: string;
}) {
  const resolved = yield* resolvePiInstanceAgentDir(input);
  const env: NodeJS.ProcessEnv = { ...input.environment };
  delete env[T3_PI_ENDPOINT_API_KEY_ENV];
  if (resolved.isolated || resolved.explicit) {
    env.PI_CODING_AGENT_DIR = resolved.agentDir;
  }
  if (input.config.endpointUrl.trim().length > 0) {
    const apiKey = settingsSecretLiteral(input.config.apiKey).trim();
    if (apiKey.length > 0) {
      env[T3_PI_ENDPOINT_API_KEY_ENV] = apiKey;
    }
  }
  return {
    env,
    agentDir: resolved.agentDir,
    isolated: resolved.isolated,
  };
});

export function normalizePiEndpointUrls(rawUrl: string): NormalizedPiEndpointUrls | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  const parsed = URL.parse(trimmed);
  if (parsed === null) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (/\/v1$/i.test(pathname)) {
    const baseV1Url = `${parsed.origin}${pathname}`;
    const prefix = pathname.slice(0, -3);
    const serverBaseUrl = `${parsed.origin}${prefix}`;
    return {
      serverBaseUrl,
      baseV1Url,
      modelsUrl: `${baseV1Url}/models`,
      propsUrl: `${serverBaseUrl}/props`,
    };
  }
  const serverBaseUrl = `${parsed.origin}${pathname}`;
  const baseV1Url = `${serverBaseUrl}/v1`;
  return {
    serverBaseUrl,
    baseV1Url,
    modelsUrl: `${baseV1Url}/models`,
    propsUrl: `${serverBaseUrl}/props`,
  };
}

export function computePiEndpointConfigFingerprint(config: PiSettings): string | null {
  if (isSecretReference(config.apiKey)) return null;
  const urls = normalizePiEndpointUrls(config.endpointUrl);
  if (urls === null) return null;
  const apiKey = settingsSecretLiteral(config.apiKey).trim();
  const apiKeyMarker = apiKey.length > 0 ? `set:${fnv1aHex(apiKey)}` : "unset";
  const endpointModel = config.endpointModel.trim();
  const contextWindow = parsePositiveInteger(config.contextWindow) ?? "auto";
  const maxOutputTokens = parsePositiveInteger(config.maxOutputTokens) ?? "auto";
  return `${urls.baseV1Url}|${urls.propsUrl}|${apiKeyMarker}|${endpointModel}|${contextWindow}|${maxOutputTokens}`;
}

export function computePiCompactionSettings(
  contextWindow: number,
  maxTokens: number,
): PiCompactionTuning {
  const reserveTokens = Math.max(
    1,
    Math.min(Math.floor(contextWindow * 0.25), Math.max(16_384, maxTokens + 8_192)),
  );
  const usableBeforeCompaction = Math.max(0, contextWindow - reserveTokens);
  const keepRecentTokens = Math.min(
    20_000,
    Math.max(512, Math.floor(usableBeforeCompaction * 0.4)),
  );
  return { reserveTokens, keepRecentTokens };
}

function parsePositiveInteger(value: string | number | undefined): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^[1-9]\d{0,8}$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function recordObject(input: unknown, key: string): Record<string, unknown> | undefined {
  if (!Predicate.isObject(input)) return undefined;
  const value = input[key];
  return Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;
}

function recordString(input: unknown, key: string): string | undefined {
  if (!Predicate.isObject(input)) return undefined;
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function recordBoolean(input: unknown, key: string): boolean | undefined {
  if (!Predicate.isObject(input)) return undefined;
  const value = input[key];
  return typeof value === "boolean" ? value : undefined;
}

function positiveIntField(input: unknown, key: string): number | undefined {
  if (!Predicate.isObject(input)) return undefined;
  const value = input[key];
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string") return parsePositiveInteger(value);
  return undefined;
}

function stringArray(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function isLlamaCppProps(props: Record<string, unknown> | undefined): boolean {
  if (props === undefined) return false;
  return (
    "default_generation_settings" in props ||
    "chat_template_caps" in props ||
    "chat_template" in props ||
    "total_slots" in props ||
    "modalities" in props
  );
}

const LLAMA_BASE_COMPAT = {
  supportsStore: false,
  supportsUsageInStreaming: true,
  supportsStrictMode: false,
  maxTokensField: "max_tokens",
} as const;

function deriveEndpointThinkingAndCompat(input: {
  readonly baseV1Url: string;
  readonly rawModel: Record<string, unknown>;
  readonly props: Record<string, unknown> | undefined;
}): {
  readonly reasoning: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
  readonly compat?: Readonly<Record<string, unknown>>;
} {
  const { baseV1Url, rawModel, props } = input;
  if (isLlamaCppProps(props)) {
    const caps = recordObject(props, "chat_template_caps");
    const rawLevels = stringArray(caps?.["reasoning_effort_levels"]);
    const rejectedLevels = new Set(stringArray(caps?.["reasoning_effort_rejected"]));
    const supportedLevels: ReadonlyArray<PiEffortLevel> =
      rawLevels.length > 0
        ? PI_EFFORT_LEVELS.filter(
            (level) => rawLevels.includes(level) && !rejectedLevels.has(level),
          )
        : recordBoolean(caps, "supports_reasoning_effort") === true
          ? PI_EFFORT_LEVELS.filter((level) => !rejectedLevels.has(level))
          : [];

    if (supportedLevels.length > 0) {
      const thinkingLevelMap: Record<string, string | null> = {};
      if (rawLevels.includes("none")) {
        thinkingLevelMap.off = "none";
      } else if (rawLevels.includes("off")) {
        thinkingLevelMap.off = "off";
      }
      for (const level of PI_EFFORT_LEVELS) {
        thinkingLevelMap[level] = supportedLevels.includes(level) ? level : null;
      }
      return {
        reasoning: true,
        thinkingLevelMap,
        compat: {
          ...LLAMA_BASE_COMPAT,
          supportsReasoningEffort: false,
          thinkingFormat: "chat-template",
          chatTemplateKwargs: {
            enable_thinking: { $var: "thinking.enabled" },
            reasoning_effort: { $var: "thinking.effort" },
          },
        },
      };
    }

    const chatTemplate = recordString(props, "chat_template");
    if (chatTemplate !== undefined && chatTemplate.includes("enable_thinking")) {
      return {
        reasoning: true,
        thinkingLevelMap: {
          off: "off",
          minimal: null,
          low: null,
          medium: "medium",
          high: null,
          xhigh: null,
        },
        compat: {
          ...LLAMA_BASE_COMPAT,
          supportsReasoningEffort: false,
          thinkingFormat: "qwen-chat-template",
        },
      };
    }

    return {
      reasoning: false,
      compat: {
        ...LLAMA_BASE_COMPAT,
        supportsReasoningEffort: false,
      },
    };
  }

  const supportedParameters = stringArray(rawModel["supported_parameters"]);
  const capabilities = stringArray(rawModel["capabilities"]);
  const reasoning =
    recordBoolean(rawModel, "reasoning") === true ||
    supportedParameters.includes("reasoning") ||
    supportedParameters.includes("reasoning_effort") ||
    capabilities.includes("thinking") ||
    capabilities.includes("reasoning");
  return {
    reasoning,
    ...(baseV1Url.includes("api.openai.com") ? {} : { compat: { supportsStore: false } }),
  };
}

function buildMaterializedModel(input: {
  readonly modelId: string;
  readonly rawModel: Record<string, unknown>;
  readonly props: Record<string, unknown> | undefined;
  readonly baseV1Url: string;
  readonly config: Pick<PiSettings, "contextWindow" | "maxOutputTokens">;
}): PiMaterializedEndpointModel {
  const { modelId, rawModel, props, baseV1Url, config } = input;
  const defaultGenerationSettings = recordObject(props, "default_generation_settings");
  const meta = recordObject(rawModel, "meta");
  const architecture = recordObject(rawModel, "architecture");
  const modalities = recordObject(props, "modalities");

  const contextWindow =
    parsePositiveInteger(config.contextWindow) ??
    positiveIntField(defaultGenerationSettings, "n_ctx") ??
    positiveIntField(meta, "n_ctx") ??
    positiveIntField(rawModel, "context_length") ??
    positiveIntField(rawModel, "max_model_len") ??
    positiveIntField(meta, "n_ctx_train") ??
    DEFAULT_CONTEXT_WINDOW;

  const defaultMaxTokens = Math.min(16_384, Math.max(4_096, Math.floor(contextWindow / 4)));
  const maxTokens = Math.min(
    Math.max(1, contextWindow - 1),
    parsePositiveInteger(config.maxOutputTokens) ?? defaultMaxTokens,
  );

  const hasVision =
    recordBoolean(modalities, "vision") === true ||
    stringArray(architecture?.["input_modalities"]).includes("image") ||
    stringArray(rawModel["input_modalities"]).includes("image");

  const thinking = deriveEndpointThinkingAndCompat({ baseV1Url, rawModel, props });

  return {
    id: modelId,
    name: recordString(rawModel, "name")?.trim() || modelId,
    reasoning: thinking.reasoning,
    input: hasVision ? ["text", "image"] : ["text"],
    contextWindow,
    maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...(thinking.thinkingLevelMap === undefined
      ? {}
      : { thinkingLevelMap: thinking.thinkingLevelMap }),
    ...(thinking.compat === undefined ? {} : { compat: thinking.compat }),
  };
}

function parseOpenAiModelsList(payload: Record<string, unknown> | undefined): Array<{
  readonly id: string;
  readonly raw: Record<string, unknown>;
}> {
  if (payload === undefined) return [];
  const candidates = Array.isArray(payload["data"])
    ? payload["data"]
    : Array.isArray(payload["models"])
      ? payload["models"]
      : [];
  const seen = new Set<string>();
  const parsed: Array<{ readonly id: string; readonly raw: Record<string, unknown> }> = [];
  for (const item of candidates) {
    if (!Predicate.isObject(item) || Array.isArray(item)) continue;
    const architecture = recordObject(item, "architecture");
    const outputModalities = stringArray(architecture?.["output_modalities"]);
    if (outputModalities.includes("decisions") && !outputModalities.includes("text")) {
      continue;
    }
    const id = (
      recordString(item, "id") ??
      recordString(item, "model") ??
      recordString(item, "name") ??
      ""
    ).trim();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    parsed.push({ id, raw: item });
  }
  return parsed;
}

type EndpointJsonFetchResult =
  | { readonly kind: "ok"; readonly body: Record<string, unknown> }
  | { readonly kind: "unauthorized"; readonly status: number }
  | { readonly kind: "http_error"; readonly status: number }
  | { readonly kind: "unreachable" };

const fetchEndpointJson = Effect.fn("PiEndpointModels.fetchEndpointJson")(function* (
  url: string,
  apiKey: string,
  timeoutMs: number,
) {
  const client = yield* HttpClient.HttpClient;
  const baseRequest = HttpClientRequest.setHeader(
    HttpClientRequest.get(url),
    "accept",
    "application/json",
  );
  const request =
    apiKey.length > 0
      ? HttpClientRequest.setHeader(baseRequest, "authorization", `Bearer ${apiKey}`)
      : baseRequest;

  return yield* client.execute(request).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text): EndpointJsonFetchResult => {
        if (response.status === 401 || response.status === 403) {
          return { kind: "unauthorized", status: response.status };
        }
        if (response.status < 200 || response.status >= 300) {
          return { kind: "http_error", status: response.status };
        }
        const decoded = decodeJsonObject(text);
        return Option.isSome(decoded)
          ? { kind: "ok", body: decoded.value }
          : { kind: "http_error", status: response.status };
      }),
    ),
    Effect.timeoutOption(timeoutMs),
    Effect.map(Option.getOrElse((): EndpointJsonFetchResult => ({ kind: "unreachable" }))),
    Effect.catchCause(() => Effect.succeed<EndpointJsonFetchResult>({ kind: "unreachable" })),
  );
});

const readExistingJsonObject = Effect.fnUntraced(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  if (contents.trim().length === 0) return { raw: contents, object: undefined };
  return { raw: contents, object: Option.getOrUndefined(decodeJsonObject(contents)) };
});

const readEndpointSidecar = Effect.fnUntraced(function* (agentDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs
    .readFileString(path.join(agentDir, T3_PI_ENDPOINT_SIDECAR_FILENAME))
    .pipe(Effect.orElseSucceed(() => ""));
  if (raw.trim().length === 0) return { raw, sidecar: undefined };
  return { raw, sidecar: Option.getOrUndefined(decodePiEndpointSidecar(raw)) };
});

const writeJsonObjectAtomicIfChanged = Effect.fnUntraced(function* (
  directory: string,
  fileName: string,
  nextObject: Record<string, unknown>,
  previousRaw: string,
) {
  const nextContent = `${yield* encodeJsonObject(nextObject)}\n`;
  if (previousRaw === nextContent) return;
  const path = yield* Path.Path;
  yield* writeFileStringAtomically({
    filePath: path.join(directory, fileName),
    contents: nextContent,
  });
});

function readCachedEndpointModels(
  existingModelsObj: Record<string, unknown> | undefined,
): ReadonlyArray<Record<string, unknown>> {
  const providers = recordObject(existingModelsObj, "providers");
  const entry = recordObject(providers, PI_ENDPOINT_PROVIDER_ID);
  const models = entry?.["models"];
  if (!Array.isArray(models)) return [];
  return models.filter(
    (model): model is Record<string, unknown> => Predicate.isObject(model) && !Array.isArray(model),
  );
}

const removeManagedEndpointFromAgentDir = Effect.fnUntraced(function* (agentDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { sidecar } = yield* readEndpointSidecar(agentDir);
  // Never touch user-owned ~/.pi/agent files unless T3 materialized an endpoint here.
  if (sidecar?.managedByT3 !== true) return;

  const modelsPath = path.join(agentDir, "models.json");
  const existingModels = yield* readExistingJsonObject(modelsPath);
  const providers = recordObject(existingModels.object, "providers");
  if (providers !== undefined && PI_ENDPOINT_PROVIDER_ID in providers) {
    const { [PI_ENDPOINT_PROVIDER_ID]: _removed, ...remainingProviders } = providers;
    yield* writeJsonObjectAtomicIfChanged(
      agentDir,
      "models.json",
      {
        ...existingModels.object,
        providers: remainingProviders,
      },
      existingModels.raw,
    );
  }

  const settingsPath = path.join(agentDir, "settings.json");
  const existingSettings = yield* readExistingJsonObject(settingsPath);
  if (existingSettings.object !== undefined) {
    const nextSettings: Record<string, unknown> = { ...existingSettings.object };
    let settingsChanged = false;
    if (nextSettings["defaultProvider"] === PI_ENDPOINT_PROVIDER_ID) {
      delete nextSettings["defaultProvider"];
      delete nextSettings["defaultModel"];
      settingsChanged = true;
    }

    const existingCompaction = recordObject(nextSettings, "compaction");
    if (existingCompaction !== undefined) {
      const nextCompaction: Record<string, unknown> = { ...existingCompaction };
      const existingOverrides = recordObject(nextCompaction, "modelOverrides");
      if (existingOverrides !== undefined) {
        const retainedOverrides = Object.fromEntries(
          Object.entries(existingOverrides).filter(
            ([slug]) => !slug.startsWith(`${PI_ENDPOINT_PROVIDER_ID}/`),
          ),
        );
        if (Object.keys(retainedOverrides).length !== Object.keys(existingOverrides).length) {
          settingsChanged = true;
          if (Object.keys(retainedOverrides).length > 0) {
            nextCompaction["modelOverrides"] = retainedOverrides;
          } else {
            delete nextCompaction["modelOverrides"];
          }
        }
      }
      if (sidecar.touchedTopLevelCompaction) {
        if ("reserveTokens" in nextCompaction) {
          delete nextCompaction["reserveTokens"];
          settingsChanged = true;
        }
        if ("keepRecentTokens" in nextCompaction) {
          delete nextCompaction["keepRecentTokens"];
          settingsChanged = true;
        }
      }
      const remainingKeys = Object.keys(nextCompaction);
      if (sidecar.hadUserCompaction === false && remainingKeys.every((key) => key === "enabled")) {
        delete nextSettings["compaction"];
        settingsChanged = true;
      } else if (settingsChanged) {
        nextSettings["compaction"] = nextCompaction;
      }
    }

    if (settingsChanged) {
      yield* writeJsonObjectAtomicIfChanged(
        agentDir,
        "settings.json",
        nextSettings,
        existingSettings.raw,
      );
    }
  }

  yield* fs
    .remove(path.join(agentDir, T3_PI_ENDPOINT_SIDECAR_FILENAME), { force: true })
    .pipe(Effect.ignore);
});

const writeCompactionAndSidecar = Effect.fnUntraced(function* (input: {
  readonly agentDir: string;
  readonly configFingerprint: string;
  readonly models: ReadonlyArray<{
    readonly id: string;
    readonly contextWindow: number;
    readonly maxTokens: number;
  }>;
}) {
  const path = yield* Path.Path;
  const primary = input.models[0];
  const primaryCompaction =
    primary === undefined
      ? computePiCompactionSettings(DEFAULT_CONTEXT_WINDOW, 16_384)
      : computePiCompactionSettings(primary.contextWindow, primary.maxTokens);

  const [existingSettings, existingSidecarEntry] = yield* Effect.all(
    [
      readExistingJsonObject(path.join(input.agentDir, "settings.json")),
      readEndpointSidecar(input.agentDir),
    ],
    { concurrency: 2 },
  );

  const existingObj = existingSettings.object ?? {};
  const existingCompaction = recordObject(existingObj, "compaction");
  const hadUserCompaction =
    existingSidecarEntry.sidecar?.hadUserCompaction ?? existingCompaction !== undefined;
  const touchedTopLevelCompaction =
    existingSidecarEntry.sidecar?.touchedTopLevelCompaction ??
    (existingCompaction?.["reserveTokens"] === undefined &&
      existingCompaction?.["keepRecentTokens"] === undefined);

  if (primary !== undefined) {
    const existingOverrides = recordObject(existingCompaction, "modelOverrides") ?? {};
    const retainedOverrides = Object.fromEntries(
      Object.entries(existingOverrides).filter(
        ([slug]) => !slug.startsWith(`${PI_ENDPOINT_PROVIDER_ID}/`),
      ),
    );
    const endpointOverrides = Object.fromEntries(
      input.models.map((model) => [
        `${PI_ENDPOINT_PROVIDER_ID}/${model.id}`,
        computePiCompactionSettings(model.contextWindow, model.maxTokens),
      ]),
    );

    const nextSettings = {
      ...existingObj,
      defaultProvider: PI_ENDPOINT_PROVIDER_ID,
      defaultModel: primary.id,
      compaction: {
        ...existingCompaction,
        enabled: recordBoolean(existingCompaction, "enabled") ?? true,
        ...(touchedTopLevelCompaction
          ? {
              reserveTokens: primaryCompaction.reserveTokens,
              keepRecentTokens: primaryCompaction.keepRecentTokens,
            }
          : {}),
        modelOverrides: {
          ...retainedOverrides,
          ...endpointOverrides,
        },
      },
    };
    yield* writeJsonObjectAtomicIfChanged(
      input.agentDir,
      "settings.json",
      nextSettings,
      existingSettings.raw,
    );
  }

  const nextSidecar: PiEndpointSidecar = {
    managedByT3: true,
    configFingerprint: input.configFingerprint,
    touchedTopLevelCompaction,
    hadUserCompaction,
  };
  yield* writeJsonObjectAtomicIfChanged(
    input.agentDir,
    T3_PI_ENDPOINT_SIDECAR_FILENAME,
    nextSidecar,
    existingSidecarEntry.raw,
  );
  return primaryCompaction;
});

/**
 * Probes a configured OpenAI-compatible or `llama.cpp` endpoint and materializes
 * `<agentDir>/models.json` + `<agentDir>/settings.json` so Pi works identically across live RPC,
 * `--no-extensions` background compaction, and `--no-extensions` text generation.
 */
export const syncPiEndpointModels = Effect.fn("syncPiEndpointModels")(function* (input: {
  readonly config: PiSettings;
  readonly agentDir: string;
  readonly environment?: NodeJS.ProcessEnv;
}): Effect.fn.Return<
  PiEndpointSyncResult,
  never,
  FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
> {
  return yield* Effect.gen(function* () {
    const rawEndpointUrl = input.config.endpointUrl.trim();
    if (rawEndpointUrl.length === 0) {
      yield* removeManagedEndpointFromAgentDir(input.agentDir).pipe(Effect.ignore);
      return { status: "none" } satisfies PiEndpointSyncResult;
    }

    if (isSecretReference(input.config.apiKey)) {
      return {
        status: "invalid",
        warning: new SettingsSecretUnresolvedError({ provider: input.config.apiKey.provider })
          .message,
      } satisfies PiEndpointSyncResult;
    }

    const urls = normalizePiEndpointUrls(rawEndpointUrl);
    const configFingerprint = computePiEndpointConfigFingerprint(input.config);
    if (urls === null || configFingerprint === null) {
      return {
        status: "invalid",
        warning: "Pi Server URL is not a valid http:// or https:// address.",
      } satisfies PiEndpointSyncResult;
    }

    const apiKey = settingsSecretLiteral(input.config.apiKey).trim();
    const modelsJsonApiKey =
      apiKey.length > 0 ? `$${T3_PI_ENDPOINT_API_KEY_ENV}` : T3_PI_DEFAULT_LOCAL_API_KEY;
    const timeoutMs = Math.min(
      DEFAULT_ENDPOINT_PROBE_TIMEOUT_MS,
      resolveProviderProbeTimeoutMs(
        "pi",
        DEFAULT_ENDPOINT_PROBE_TIMEOUT_MS,
        input.environment ?? process.env,
      ),
    );

    const [modelsFetch, propsFetch] = yield* Effect.all(
      [
        fetchEndpointJson(urls.modelsUrl, apiKey, timeoutMs),
        fetchEndpointJson(urls.propsUrl, apiKey, timeoutMs),
      ],
      { concurrency: 2 },
    );

    if (modelsFetch.kind === "unauthorized" || propsFetch.kind === "unauthorized") {
      const status =
        modelsFetch.kind === "unauthorized"
          ? modelsFetch.status
          : propsFetch.kind === "unauthorized"
            ? propsFetch.status
            : 401;
      return {
        status: "unauthorized",
        serverBaseUrl: urls.serverBaseUrl,
        warning: `The model server at ${urls.serverBaseUrl} rejected the API key (HTTP ${status}). Check API key in Pi settings.`,
      } satisfies PiEndpointSyncResult;
    }

    const props = propsFetch.kind === "ok" ? propsFetch.body : undefined;
    const discoveredList = modelsFetch.kind === "ok" ? parseOpenAiModelsList(modelsFetch.body) : [];
    const pinnedModelId = input.config.endpointModel.trim();
    const serverResponded = modelsFetch.kind === "ok" || props !== undefined;

    // Re-read existing disk files AFTER the network probe completes so concurrent updates across
    // the probe window are never clobbered.
    const path = yield* Path.Path;
    const modelsPath = path.join(input.agentDir, "models.json");
    const initialExistingModels = yield* readExistingJsonObject(modelsPath);
    const cachedModels = readCachedEndpointModels(initialExistingModels.object);

    let selectedRawModels: ReadonlyArray<{
      readonly id: string;
      readonly raw: Record<string, unknown>;
    }> = [];

    if (pinnedModelId.length > 0) {
      const matched = discoveredList.find((entry) => entry.id === pinnedModelId);
      if (matched !== undefined) {
        selectedRawModels = [matched];
      } else if (serverResponded || cachedModels.length === 0) {
        selectedRawModels = [{ id: pinnedModelId, raw: { id: pinnedModelId } }];
      }
    } else if (discoveredList.length > 0) {
      selectedRawModels = discoveredList;
    }

    if (selectedRawModels.length === 0) {
      if (cachedModels.length > 0) {
        const explicitContext = parsePositiveInteger(input.config.contextWindow);
        const explicitMaxTokens = parsePositiveInteger(input.config.maxOutputTokens);
        const updatedCached = cachedModels.map((cached) => {
          const contextWindow =
            explicitContext ?? positiveIntField(cached, "contextWindow") ?? DEFAULT_CONTEXT_WINDOW;
          const maxTokens = Math.min(
            Math.max(1, contextWindow - 1),
            explicitMaxTokens ??
              positiveIntField(cached, "maxTokens") ??
              Math.min(16_384, Math.max(4_096, Math.floor(contextWindow / 4))),
          );
          return {
            ...cached,
            contextWindow,
            maxTokens,
          };
        });
        const existingProviders = recordObject(initialExistingModels.object, "providers") ?? {};
        const existingProviderEntry =
          recordObject(existingProviders, PI_ENDPOINT_PROVIDER_ID) ?? {};
        const nextModelsJson = {
          ...initialExistingModels.object,
          providers: {
            ...existingProviders,
            [PI_ENDPOINT_PROVIDER_ID]: {
              ...existingProviderEntry,
              baseUrl: urls.baseV1Url,
              api: "openai-completions",
              apiKey: modelsJsonApiKey,
              models: updatedCached,
            },
          },
        };
        yield* writeJsonObjectAtomicIfChanged(
          input.agentDir,
          "models.json",
          nextModelsJson,
          initialExistingModels.raw,
        );
        yield* writeCompactionAndSidecar({
          agentDir: input.agentDir,
          configFingerprint,
          models: updatedCached.flatMap((cached) => {
            const id = recordString(cached, "id")?.trim();
            return id
              ? [
                  {
                    id,
                    contextWindow:
                      positiveIntField(cached, "contextWindow") ?? DEFAULT_CONTEXT_WINDOW,
                    maxTokens: positiveIntField(cached, "maxTokens") ?? 16_384,
                  },
                ]
              : [];
          }),
        });
        return {
          status: "cached",
          serverBaseUrl: urls.serverBaseUrl,
          warning: `Pi could not reach ${urls.serverBaseUrl}; using cached model catalog.`,
        } satisfies PiEndpointSyncResult;
      }

      return {
        status: "unreachable",
        serverBaseUrl: urls.serverBaseUrl,
        warning:
          modelsFetch.kind === "ok"
            ? `The model server at ${urls.serverBaseUrl} returned no models. Set Model ID in Pi settings.`
            : `Pi could not reach the model server at ${urls.serverBaseUrl}. Make sure it is running, or set Model ID in Pi settings.`,
      } satisfies PiEndpointSyncResult;
    }

    // In llama.cpp router mode (`modelsFetch` has multiple models and top-level `/props` has no
    // per-model `chat_template_caps`), probe loaded per-model `/props?model=<id>&autoload=false`
    // only when top-level `/props` lacked `chat_template_caps`.
    const perModelProps = new Map<string, Record<string, unknown> | undefined>();
    if (
      props !== undefined &&
      recordObject(props, "chat_template_caps") === undefined &&
      selectedRawModels.length <= 8
    ) {
      const entries = yield* Effect.forEach(
        selectedRawModels,
        (entry) => {
          const statusValue = recordString(recordObject(entry.raw, "status"), "value");
          if (statusValue !== undefined && statusValue !== "loaded") {
            return Effect.succeed([entry.id, props] as const);
          }
          const modelPropsUrl = `${urls.propsUrl}?model=${encodeURIComponent(entry.id)}&autoload=false`;
          return fetchEndpointJson(modelPropsUrl, apiKey, timeoutMs).pipe(
            Effect.map((result) => [entry.id, result.kind === "ok" ? result.body : props] as const),
          );
        },
        { concurrency: 4 },
      );
      for (const [id, modelProps] of entries) {
        perModelProps.set(id, modelProps);
      }
    }

    const materializedModels = selectedRawModels.map((entry) =>
      buildMaterializedModel({
        modelId: entry.id,
        rawModel: entry.raw,
        props: perModelProps.get(entry.id) ?? props,
        baseV1Url: urls.baseV1Url,
        config: input.config,
      }),
    );

    // Re-read models.json immediately before writing in case per-model router probes ran above.
    const latestExistingModels =
      perModelProps.size > 0 ? yield* readExistingJsonObject(modelsPath) : initialExistingModels;
    const existingProviders = recordObject(latestExistingModels.object, "providers") ?? {};
    const nextModelsJson = {
      ...latestExistingModels.object,
      providers: {
        ...existingProviders,
        [PI_ENDPOINT_PROVIDER_ID]: {
          baseUrl: urls.baseV1Url,
          api: "openai-completions",
          apiKey: modelsJsonApiKey,
          models: materializedModels,
        },
      },
    };

    yield* writeJsonObjectAtomicIfChanged(
      input.agentDir,
      "models.json",
      nextModelsJson,
      latestExistingModels.raw,
    );
    const compaction = yield* writeCompactionAndSidecar({
      agentDir: input.agentDir,
      configFingerprint,
      models: materializedModels,
    });

    return {
      status: "synced",
      serverBaseUrl: urls.serverBaseUrl,
      baseV1Url: urls.baseV1Url,
      models: materializedModels,
      compaction,
    } satisfies PiEndpointSyncResult;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Pi endpoint model discovery failed unexpectedly.", { cause }).pipe(
        Effect.as({
          status: "unreachable",
          serverBaseUrl: input.config.endpointUrl.trim(),
          warning: "Pi could not refresh models from the configured server URL.",
        } satisfies PiEndpointSyncResult),
      ),
    ),
  );
});

/**
 * Ensures an endpoint instance has materialized `<agentDir>/models.json` matching the current
 * `PiSettings` fingerprint before starting a session or text generation request.
 */
export const ensurePiEndpointModelsMaterialized = Effect.fn("ensurePiEndpointModelsMaterialized")(
  function* (input: {
    readonly config: PiSettings;
    readonly agentDir: string;
    readonly environment?: NodeJS.ProcessEnv;
  }): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient> {
    if (input.config.endpointUrl.trim().length === 0) {
      yield* removeManagedEndpointFromAgentDir(input.agentDir).pipe(Effect.ignore);
      return;
    }
    const expectedFingerprint = computePiEndpointConfigFingerprint(input.config);
    if (expectedFingerprint !== null) {
      const path = yield* Path.Path;
      const [sidecarEntry, existingModels] = yield* Effect.all(
        [
          readEndpointSidecar(input.agentDir),
          readExistingJsonObject(path.join(input.agentDir, "models.json")),
        ],
        { concurrency: 2 },
      );
      if (
        sidecarEntry.sidecar?.managedByT3 === true &&
        sidecarEntry.sidecar.configFingerprint === expectedFingerprint &&
        readCachedEndpointModels(existingModels.object).length > 0
      ) {
        return;
      }
    }
    yield* syncPiEndpointModels(input);
  },
);
