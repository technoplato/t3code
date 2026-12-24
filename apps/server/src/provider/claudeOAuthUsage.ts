// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 prefix matches Claude Code's macOS Keychain service name without adding a service requirement.
import * as NodeCrypto from "node:crypto";
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { claudeResetCreditsToContract } from "./claudeResetCredits.ts";

const API_BASE = "https://api.anthropic.com";
const KEYCHAIN_READ_TIMEOUT = "3 seconds";
const USAGE_HTTP_TIMEOUT = "10 seconds";
/** Avoid using an OAuth token within 60 s of expiry so the CLI fallback can refresh it cleanly. */
const TOKEN_EXPIRY_SKEW_MS = 60_000;

const OAuthCredentialsFile = Schema.Struct({
  claudeAiOauth: Schema.optional(
    Schema.Struct({
      accessToken: Schema.optional(Schema.String),
      expiresAt: Schema.optional(Schema.NullOr(Schema.Number)),
      subscriptionType: Schema.optional(Schema.NullOr(Schema.String)),
      rateLimitTier: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const decodeOAuthCredentialsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(OAuthCredentialsFile),
);

const AccountConfigFile = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      emailAddress: Schema.optional(Schema.NullOr(Schema.String)),
      organizationUuid: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const decodeAccountConfigJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(AccountConfigFile),
);

const RawRateLimitWindow = Schema.Struct({
  utilization: Schema.NullOr(Schema.Number),
  resets_at: Schema.optional(Schema.NullOr(Schema.String)),
});

const RawScopedLimit = Schema.Struct({
  kind: Schema.optional(Schema.NullOr(Schema.String)),
  group: Schema.optional(Schema.NullOr(Schema.String)),
  percent: Schema.optional(Schema.NullOr(Schema.Number)),
  percent_precise: Schema.optional(Schema.NullOr(Schema.Number)),
  resets_at: Schema.optional(Schema.NullOr(Schema.String)),
  scope: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        model: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              display_name: Schema.optional(Schema.NullOr(Schema.String)),
            }),
          ),
        ),
      }),
    ),
  ),
});

const RawDirectUsageResponse = Schema.Struct({
  five_hour: Schema.optional(Schema.NullOr(RawRateLimitWindow)),
  seven_day: Schema.optional(Schema.NullOr(RawRateLimitWindow)),
  limits: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  extra_usage: Schema.optional(Schema.NullOr(Schema.Unknown)),
  spend: Schema.optional(Schema.NullOr(Schema.Unknown)),
  cedar_ember: Schema.optional(Schema.NullOr(Schema.Unknown)),
});
const decodeScopedLimit = Schema.decodeUnknownOption(RawScopedLimit);

export interface ClaudeOAuthCredentials {
  readonly accessToken: string;
  readonly expiresAt: number | undefined;
  readonly subscriptionType: string | undefined;
  readonly rateLimitTier: string | undefined;
}

export interface ClaudeDirectOAuthUsageReading {
  readonly usage: Pick<SDKControlGetUsageResponse, "rate_limits_available" | "rate_limits">;
  readonly resetCredits: ServerProviderResetCredits | undefined;
  readonly email: string | undefined;
  readonly workspaceId: string | undefined;
  readonly subscriptionType: string | undefined;
  readonly checkedAt: string;
}

export function claudeKeychainServiceSuffix(configDir: string): string {
  return NodeCrypto.createHash("sha256").update(configDir).digest("hex").slice(0, 8);
}

export function claudeMacKeychainServiceNames(
  configDir: string,
  isDefaultHome: boolean,
): ReadonlyArray<string> {
  const hashed = `Claude Code-credentials-${claudeKeychainServiceSuffix(configDir)}`;
  return isDefaultHome ? ["Claude Code-credentials", hashed] : [hashed];
}

export function claudeOAuthSubscriptionType(input: {
  readonly subscriptionType?: string | undefined;
  readonly rateLimitTier?: string | undefined;
}): string | undefined {
  const tier = input.rateLimitTier?.trim().toLowerCase() ?? "";
  if (tier.includes("max_20x") || tier.includes("max20")) {
    return "claudemax20xsubscription";
  }
  if (tier.includes("max_5x") || tier.includes("max5")) {
    return "claudemax5xsubscription";
  }
  if (tier.includes("enterprise")) {
    return "claudeenterprisesubscription";
  }
  if (tier.includes("team")) {
    return "claudeteamsubscription";
  }
  if (tier.includes("pro")) {
    return "claudeprosubscription";
  }
  return input.subscriptionType?.trim() || undefined;
}

function parseOAuthCredentials(raw: string, nowMs: number): ClaudeOAuthCredentials | undefined {
  const parsed = decodeOAuthCredentialsJson(raw);
  if (Option.isNone(parsed)) return undefined;
  const oauth = parsed.value.claudeAiOauth;
  const accessToken = oauth?.accessToken?.trim();
  if (!accessToken) return undefined;
  const expiresAt =
    typeof oauth?.expiresAt === "number" && Number.isFinite(oauth.expiresAt)
      ? oauth.expiresAt
      : undefined;
  if (expiresAt !== undefined && expiresAt <= nowMs + TOKEN_EXPIRY_SKEW_MS) {
    return undefined;
  }
  return {
    accessToken,
    expiresAt,
    subscriptionType: oauth?.subscriptionType?.trim() || undefined,
    rateLimitTier: oauth?.rateLimitTier?.trim() || undefined,
  };
}

const readKeychainServicePayload = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  serviceName: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make("/usr/bin/security", ["find-generic-password", "-s", serviceName, "-w"], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
        }),
      );
      const [stdout, exitCode] = yield* Effect.all(
        [collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1024 }), child.exitCode],
        { concurrency: "unbounded" },
      );
      return exitCode === 0 ? stdout.text.trim() : undefined;
    }),
  ).pipe(
    Effect.timeout(KEYCHAIN_READ_TIMEOUT),
    Effect.orElseSucceed(() => undefined),
  );

export const readClaudeOAuthCredentials = Effect.fn("claudeOAuthUsage.readClaudeOAuthCredentials")(
  function* (input: {
    readonly configDir: string;
    readonly isDefaultHome?: boolean | undefined;
  }): Effect.fn.Return<
    ClaudeOAuthCredentials | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const spawnerOption = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);

    if (platform === "darwin" && Option.isSome(spawnerOption)) {
      const resolvedDir = yield* fs
        .realPath(input.configDir)
        .pipe(Effect.orElseSucceed(() => path.resolve(input.configDir)));
      const homeDir = yield* HostProcess.HomeDirectory;
      const defaultClaudeDir = yield* fs
        .realPath(path.join(homeDir, ".claude"))
        .pipe(Effect.orElseSucceed(() => path.resolve(homeDir, ".claude")));
      const isDefaultHome = input.isDefaultHome ?? resolvedDir === defaultClaudeDir;
      const candidateDirs =
        resolvedDir === input.configDir ? [resolvedDir] : [resolvedDir, input.configDir];
      const serviceNames = new Set<string>();
      for (const candidate of candidateDirs) {
        for (const name of claudeMacKeychainServiceNames(candidate, isDefaultHome)) {
          serviceNames.add(name);
        }
      }
      for (const serviceName of serviceNames) {
        const raw = yield* readKeychainServicePayload(spawnerOption.value, serviceName);
        if (!raw) continue;
        const parsed = parseOAuthCredentials(raw, nowMs);
        if (parsed !== undefined) return parsed;
      }
    }

    const rawFile = yield* fs
      .readFileString(path.join(input.configDir, ".credentials.json"))
      .pipe(Effect.orElseSucceed(() => undefined));
    return rawFile ? parseOAuthCredentials(rawFile, nowMs) : undefined;
  },
);

export function mapDirectOAuthUsageResponse(
  body: typeof RawDirectUsageResponse.Type,
  nowMs: number,
): {
  readonly usage: Pick<SDKControlGetUsageResponse, "rate_limits_available" | "rate_limits">;
  readonly resetCredits: ServerProviderResetCredits | undefined;
} {
  const modelScoped: Array<{
    readonly display_name: string;
    readonly utilization: number | null;
    readonly resets_at: string | null;
  }> = [];
  for (const rawEntry of body.limits ?? []) {
    const entry = decodeScopedLimit(rawEntry);
    if (Option.isNone(entry)) continue;
    const value = entry.value;
    if (value.kind !== "weekly_scoped") continue;
    const displayName = value.scope?.model?.display_name?.trim();
    const utilization =
      typeof value.percent_precise === "number" && Number.isFinite(value.percent_precise)
        ? value.percent_precise
        : typeof value.percent === "number" && Number.isFinite(value.percent)
          ? value.percent
          : null;
    if (!displayName || utilization === null) continue;
    modelScoped.push({
      display_name: displayName,
      utilization,
      resets_at: value.resets_at ?? null,
    });
  }

  const normalizeWindow = (
    window: typeof RawRateLimitWindow.Type | null | undefined,
  ): { readonly utilization: number; readonly resets_at: string | null } | null => {
    if (!window || typeof window.utilization !== "number" || !Number.isFinite(window.utilization)) {
      return null;
    }
    return {
      utilization: window.utilization,
      resets_at: window.resets_at ?? null,
    };
  };

  const fiveHour = normalizeWindow(body.five_hour);
  const sevenDay = normalizeWindow(body.seven_day);
  const rateLimits = {
    five_hour: fiveHour,
    seven_day: sevenDay,
    ...(modelScoped.length > 0 ? { model_scoped: modelScoped } : {}),
    ...(body.extra_usage !== undefined ? { extra_usage: body.extra_usage } : {}),
    ...(body.spend !== undefined ? { spend: body.spend } : {}),
  } as NonNullable<SDKControlGetUsageResponse["rate_limits"]>;

  const hasAnySignal =
    fiveHour !== null ||
    sevenDay !== null ||
    modelScoped.length > 0 ||
    body.extra_usage != null ||
    body.spend != null;

  return {
    usage: hasAnySignal
      ? { rate_limits_available: true, rate_limits: rateLimits }
      : { rate_limits_available: false, rate_limits: null },
    resetCredits: claudeResetCreditsToContract(body.cedar_ember, nowMs),
  };
}

export const readClaudeDirectOAuthUsage = Effect.fn("claudeOAuthUsage.readClaudeDirectOAuthUsage")(
  function* (input: {
    readonly configDir: string;
    readonly accountConfigPath: string;
    readonly isDefaultHome?: boolean | undefined;
    readonly version?: string | undefined;
  }): Effect.fn.Return<
    ClaudeDirectOAuthUsageReading | undefined,
    never,
    FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
  > {
    const credentials = yield* readClaudeOAuthCredentials({
      configDir: input.configDir,
      isDefaultHome: input.isDefaultHome,
    });
    if (!credentials) return undefined;

    const fs = yield* FileSystem.FileSystem;
    const accountJson = yield* fs
      .readFileString(input.accountConfigPath)
      .pipe(Effect.orElseSucceed(() => undefined));
    const account = accountJson
      ? Option.getOrUndefined(decodeAccountConfigJson(accountJson))?.oauthAccount
      : undefined;

    const client = yield* HttpClient.HttpClient;
    const version = input.version?.trim() || "2.1.0";
    const response = yield* client
      .execute(
        HttpClientRequest.get(`${API_BASE}/api/oauth/usage`, {
          urlParams: { cedar_ember: "1" },
        }).pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${credentials.accessToken}`,
            "anthropic-beta": "oauth-2025-04-20",
            "user-agent": `claude-cli/${version} (external, cli)`,
          }),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(RawDirectUsageResponse)),
        Effect.timeout(USAGE_HTTP_TIMEOUT),
        Effect.orElseSucceed(() => undefined),
      );

    if (!response) return undefined;
    const now = yield* DateTime.now;
    const mapped = mapDirectOAuthUsageResponse(response, DateTime.toEpochMillis(now));
    if (!mapped.usage.rate_limits_available) return undefined;

    return {
      usage: mapped.usage,
      resetCredits: mapped.resetCredits,
      email: account?.emailAddress?.trim() || undefined,
      workspaceId: account?.organizationUuid?.trim() || undefined,
      subscriptionType: claudeOAuthSubscriptionType(credentials),
      checkedAt: DateTime.formatIso(now),
    };
  },
);
