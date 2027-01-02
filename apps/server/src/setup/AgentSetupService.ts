import {
  AGENT_SETUP_ARCHETYPE,
  AGENT_SETUP_HANDOFF_MAX_BYTES,
  AGENT_SETUP_SCHEMA_VERSION,
  AgentSetupHandoffJson,
  CODING_AGENT_CATALOG,
  CODING_AGENT_PROVIDERS,
  type AgentSetupApplyResult,
  type AgentSetupDefaultSelection,
  type AgentSetupDetectResult,
  type AgentSetupHandoff,
  type AgentSetupHandoffValidationError,
  type AgentSetupProviderAction,
  type AgentSetupProviderChange,
  type CodingAgentDescriptor,
  type CodingAgentDetectionEntry,
  type CodingAgentProvider,
  type CodingAgentReadinessStatus,
  type NormalizedAgentSetupHandoff,
  getCodingAgentDescriptor,
  normalizeAgentSetupHandoff,
} from "@t3tools/contracts/agentSetup";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import { resolveCommandPath } from "@t3tools/shared/shell";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import {
  vendorCliInstallCommand,
  vendorCliInstallDirectories,
  type VendorCliInstallDriver,
} from "@t3tools/shared/vendorCliInstall";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { lock } from "proper-lockfile";

import * as ServerConfig from "../config.ts";
import { expandHomePath, resolveBaseDir } from "../os-jank.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";

const SparseSettings = Schema.Record(Schema.String, Schema.Unknown);
const decodeSettingsJson = Schema.decodeUnknownEffect(fromLenientJson(SparseSettings));
const encodeSettingsJson = Schema.encodeEffect(fromJsonStringPretty(SparseSettings));
const decodeHandoffJson = Schema.decodeUnknownEffect(AgentSetupHandoffJson);
const decodeProviderInstanceIdOption = Schema.decodeUnknownOption(ProviderInstanceId);

const ClaudeAccountConfigJson = Schema.fromJsonString(
  Schema.Struct({
    oauthAccount: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          accountUuid: Schema.optional(Schema.NullOr(Schema.String)),
          emailAddress: Schema.optional(Schema.NullOr(Schema.String)),
          organizationUuid: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  }),
);
const decodeClaudeAccountConfigOption = Schema.decodeUnknownOption(ClaudeAccountConfigJson);

const DEV_STATE_PLACEHOLDER_URL = new URL("http://localhost");
const CONCURRENT_WRITE_ATTEMPTS = 5;
const SETTINGS_LOCK_RETRIES = 20;
const SETTINGS_LOCK_STALE_MS = 30_000;
const HANDOFF_READ_CHUNK_BYTES = 16 * 1024;
const CLAUDE_ACCOUNT_CONFIG_MAX_BYTES = 4 * 1024 * 1024;

// Matches `ProviderCredentialStore.make("cursor", "cursor")`: sha256("6:cursorcursor").
const CURSOR_DEFAULT_CREDENTIAL_SECRET_FILE =
  "provider-auth-02a8ae355046b982b21f46e0b092be604758b64fa8ae971800289f628c780a54.bin";

export class AgentSetupSettingsReadError extends Schema.TaggedError<AgentSetupSettingsReadError>()(
  "AgentSetupSettingsReadError",
  {
    settingsPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not read ${this.settingsPath}. Check its permissions and try again.`;
  }
}

export class AgentSetupSettingsParseError extends Schema.TaggedError<AgentSetupSettingsParseError>()(
  "AgentSetupSettingsParseError",
  {
    settingsPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `${this.settingsPath} is not a valid JSON object. Fix or remove it before running setup.`;
  }
}

export class AgentSetupSettingsWriteError extends Schema.TaggedError<AgentSetupSettingsWriteError>()(
  "AgentSetupSettingsWriteError",
  {
    settingsPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not write ${this.settingsPath}.`;
  }
}

export class AgentSetupSettingsBusyError extends Schema.TaggedError<AgentSetupSettingsBusyError>()(
  "AgentSetupSettingsBusyError",
  {
    settingsPath: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `${this.settingsPath} kept changing while writing. Try again.`;
  }
}

export type AgentSetupSettingsError =
  | AgentSetupSettingsReadError
  | AgentSetupSettingsParseError
  | AgentSetupSettingsWriteError
  | AgentSetupSettingsBusyError;

export class AgentSetupHandoffEmptySourceError extends Schema.TaggedError<AgentSetupHandoffEmptySourceError>()(
  "AgentSetupHandoffEmptySourceError",
  {},
) {
  override get message(): string {
    return "Pass a file path or `-` for standard input to --from.";
  }
}

export class AgentSetupHandoffNotFoundError extends Schema.TaggedError<AgentSetupHandoffNotFoundError>()(
  "AgentSetupHandoffNotFoundError",
  {
    source: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Setup handoff file not found: ${this.source}.`;
  }
}

export class AgentSetupHandoffNotRegularFileError extends Schema.TaggedError<AgentSetupHandoffNotRegularFileError>()(
  "AgentSetupHandoffNotRegularFileError",
  {
    source: Schema.String,
    fileType: Schema.String,
  },
) {
  override get message(): string {
    return `Setup handoff path must be a regular file (${this.fileType}): ${this.source}.`;
  }
}

export class AgentSetupHandoffTooLargeError extends Schema.TaggedError<AgentSetupHandoffTooLargeError>()(
  "AgentSetupHandoffTooLargeError",
  {
    source: Schema.String,
    maxBytes: Schema.Number,
    actualBytes: Schema.optional(Schema.Number),
  },
) {
  override get message(): string {
    return `Setup handoff from ${this.source} exceeds the ${this.maxBytes}-byte limit.`;
  }
}

export class AgentSetupHandoffReadError extends Schema.TaggedError<AgentSetupHandoffReadError>()(
  "AgentSetupHandoffReadError",
  {
    source: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not read setup handoff from ${this.source}.`;
  }
}

export class AgentSetupHandoffDecodeError extends Schema.TaggedError<AgentSetupHandoffDecodeError>()(
  "AgentSetupHandoffDecodeError",
  {
    source: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Invalid setup handoff JSON from ${this.source}. Expected {"schemaVersion":1,"archetype":"coding","agents":[...]}.`;
  }
}

export type AgentSetupHandoffLoadError =
  | AgentSetupHandoffEmptySourceError
  | AgentSetupHandoffNotFoundError
  | AgentSetupHandoffNotRegularFileError
  | AgentSetupHandoffTooLargeError
  | AgentSetupHandoffReadError
  | AgentSetupHandoffDecodeError;

export class NoDetectedCodingAgentsError extends Schema.TaggedError<NoDetectedCodingAgentsError>()(
  "NoDetectedCodingAgentsError",
  {
    disableUnselected: Schema.Boolean,
  },
) {
  override get message(): string {
    return this.disableUnselected
      ? "No coding agents were detected on this machine; refusing --agents detected with --disable-unselected so existing providers are not disabled. Install a coding agent or pass explicit providers with --agents."
      : "No coding agents were detected on this machine. Install a coding agent or pass explicit providers with --agents.";
  }
}

export type AgentSetupApplyError = AgentSetupHandoffValidationError | AgentSetupSettingsError;
export type AgentSetupApplyFromSourceError = AgentSetupHandoffLoadError | AgentSetupApplyError;
export type AgentSetupApplyDetectedError = NoDetectedCodingAgentsError | AgentSetupApplyError;

/**
 * Overrideable system binary folders appended after PATH and vendor install folders during
 * detection. Undefined falls back to OS defaults; tests pass `[]` for hermetic isolation.
 */
export const SystemStandardBinDirectories = Context.Reference<ReadonlyArray<string> | undefined>(
  "t3/setup/AgentSetupService/SystemStandardBinDirectories",
  { defaultValue: () => undefined },
);

/**
 * Overrideable chunked stdin source for `--from -`. Defaults to `process.stdin`; tests pass
 * synthetic chunk iterables to exercise the 64 KiB byte cap without attaching to real stdin.
 */
export const SetupStdinChunks = Context.Reference<() => AsyncIterable<Uint8Array | string>>(
  "t3/setup/AgentSetupService/SetupStdinChunks",
  { defaultValue: () => () => process.stdin },
);

export interface AgentSetupLocationInput {
  readonly stateDir?: string | undefined;
  readonly baseDir?: string | undefined;
}

export interface AgentSetupApplyInput extends AgentSetupLocationInput {
  readonly handoff: AgentSetupHandoff;
  readonly dryRun?: boolean | undefined;
}

export interface AgentSetupApplyFromSourceInput extends AgentSetupLocationInput {
  readonly source: string;
  readonly defaultProvider?: string | undefined;
  readonly disableUnselected?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface AgentSetupApplyDetectedInput extends AgentSetupLocationInput {
  readonly defaultProvider?: string | undefined;
  readonly disableUnselected?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
}

export class AgentSetupService extends Context.Service<
  AgentSetupService,
  {
    readonly detect: (
      input?: AgentSetupLocationInput,
    ) => Effect.Effect<AgentSetupDetectResult, AgentSetupSettingsError>;
    readonly apply: (
      input: AgentSetupApplyInput,
    ) => Effect.Effect<AgentSetupApplyResult, AgentSetupApplyError>;
    readonly applyFromSource: (
      input: AgentSetupApplyFromSourceInput,
    ) => Effect.Effect<AgentSetupApplyResult, AgentSetupApplyFromSourceError>;
    readonly applyDetected: (
      input?: AgentSetupApplyDetectedInput,
    ) => Effect.Effect<AgentSetupApplyResult, AgentSetupApplyDetectedError>;
  }
>()("t3/setup/AgentSetupService") {}

interface RawSettingsRecord {
  readonly [key: string]: unknown;
}

type InstanceEnvEntry =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "secret" };

const isPlainRecord = (value: unknown): value is RawSettingsRecord =>
  Predicate.isObject(value) && !Array.isArray(value);

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }
  if (Array.isArray(left)) {
    const rightArray = right as ReadonlyArray<unknown>;
    if (left.length !== rightArray.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], rightArray[index])) return false;
    }
    return true;
  }
  const leftRecord = left as RawSettingsRecord;
  const rightRecord = right as RawSettingsRecord;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRecord, key)) return false;
    if (!sameJsonValue(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

const isLockedError = (cause: unknown): boolean =>
  (cause as { readonly code?: unknown } | null)?.code === "ELOCKED";

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const hasConfiguredSecretValue = (value: unknown): boolean =>
  nonEmptyString(value) !== undefined || isSecretReference(value);

const readEnv = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  name: string,
): string | undefined => {
  if (platform !== "win32") {
    return nonEmptyString(env[name]);
  }
  const upper = name.toUpperCase();
  const match = Object.entries(env).findLast(([key]) => key.toUpperCase() === upper);
  return nonEmptyString(match?.[1]);
};

const toInstallPlatform = (
  platform: NodeJS.Platform,
): "darwin" | "linux" | "windows" | "unknown" => {
  if (platform === "darwin") return "darwin";
  if (platform === "linux") return "linux";
  if (platform === "win32") return "windows";
  return "unknown";
};

const hasLiveServer = (statePath: string) =>
  readPersistedServerRuntimeState(statePath).pipe(
    Effect.map((state) => Option.isSome(state) && isProcessAlive(state.value.pid)),
    Effect.orElseSucceed(() => false),
  );

const resolveSettingsPath = Effect.fnUntraced(function* (
  input: AgentSetupLocationInput | undefined,
  path: Path.Path,
) {
  // Span is owned by the enclosing AgentSetupService operation.
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const explicitStateDir = nonEmptyString(input?.stateDir);
  if (explicitStateDir !== undefined) {
    const expanded = yield* expandHomePath(explicitStateDir);
    return path.join(path.resolve(expanded), "settings.json");
  }

  const explicitBaseDir = nonEmptyString(input?.baseDir);
  const envHome = readEnv(env, platform, "T3CODE_HOME");
  const configuredBaseDir = explicitBaseDir ?? envHome;
  const baseDir = yield* resolveBaseDir(configuredBaseDir);
  const userdataPaths = yield* ServerConfig.deriveServerPaths(baseDir, undefined, {
    baseDirIsExplicit: configuredBaseDir !== undefined,
  });

  if (
    configuredBaseDir === undefined &&
    !(yield* hasLiveServer(userdataPaths.serverRuntimeStatePath))
  ) {
    const devPaths = yield* ServerConfig.deriveServerPaths(baseDir, DEV_STATE_PLACEHOLDER_URL);
    if (yield* hasLiveServer(devPaths.serverRuntimeStatePath)) {
      return devPaths.settingsPath;
    }
  }
  return userdataPaths.settingsPath;
});

const readSettingsFile = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  settingsPath: string,
) {
  // Span is owned by the enclosing AgentSetupService operation.
  const exists = yield* fs
    .exists(settingsPath)
    .pipe(Effect.mapError((cause) => new AgentSetupSettingsReadError({ settingsPath, cause })));
  if (!exists) return { raw: "", settings: {} as RawSettingsRecord };

  const raw = yield* fs
    .readFileString(settingsPath)
    .pipe(Effect.mapError((cause) => new AgentSetupSettingsReadError({ settingsPath, cause })));
  if (raw.trim().length === 0) return { raw, settings: {} as RawSettingsRecord };

  const settings = yield* decodeSettingsJson(raw).pipe(
    Effect.mapError((cause) => new AgentSetupSettingsParseError({ settingsPath, cause })),
  );
  return { raw, settings: settings as RawSettingsRecord };
});

function readProviderInstancesMap(
  settings: RawSettingsRecord,
): Readonly<Record<string, RawSettingsRecord>> {
  const raw = settings.providerInstances;
  if (!isPlainRecord(raw)) return {};
  const entries: Record<string, RawSettingsRecord> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (isPlainRecord(value)) entries[id] = value;
  }
  return entries;
}

function readInstanceConfig(instance: RawSettingsRecord | undefined): RawSettingsRecord {
  if (instance === undefined || !isPlainRecord(instance.config)) return {};
  return instance.config;
}

function readConfiguredBinaryPath(instance: RawSettingsRecord | undefined): string | undefined {
  return (
    nonEmptyString(readInstanceConfig(instance).binaryPath) ?? nonEmptyString(instance?.binaryPath)
  );
}

function readInstanceEnvMap(
  instance: RawSettingsRecord | undefined,
  platform: NodeJS.Platform,
): ReadonlyMap<string, InstanceEnvEntry> {
  const result = new Map<string, InstanceEnvEntry>();
  const raw = instance?.environment;
  if (!Array.isArray(raw)) return result;
  const windows = platform === "win32";
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const name = nonEmptyString(item.name);
    if (name === undefined) continue;
    const key = windows ? name.toUpperCase() : name;
    if (typeof item.value === "string" && item.value.trim().length > 0) {
      result.set(key, { kind: "literal", value: item.value.trim() });
    } else if (
      (item.sensitive === true && item.valueRedacted === true) ||
      isSecretReference(item.value) ||
      isSecretReference(item.secret)
    ) {
      result.set(key, { kind: "secret" });
    }
  }
  return result;
}

function hasConfiguredEnvVar(
  env: NodeJS.ProcessEnv,
  instanceEnv: ReadonlyMap<string, InstanceEnvEntry>,
  platform: NodeJS.Platform,
  name: string,
): boolean {
  const key = platform === "win32" ? name.toUpperCase() : name;
  return readEnv(env, platform, name) !== undefined || instanceEnv.has(key);
}

function readInstanceEnvLiteral(
  instanceEnv: ReadonlyMap<string, InstanceEnvEntry>,
  platform: NodeJS.Platform,
  name: string,
): string | undefined {
  const key = platform === "win32" ? name.toUpperCase() : name;
  const entry = instanceEnv.get(key);
  return entry?.kind === "literal" ? entry.value : undefined;
}

function isDefaultInstanceEnabled(
  provider: CodingAgentProvider,
  instances: Readonly<Record<string, RawSettingsRecord>>,
): boolean {
  const driver = ProviderDriverKind.make(provider);
  const instanceId = defaultInstanceIdForDriver(driver);
  const instance = instances[instanceId];
  if (instance === undefined) {
    return resolveProviderInstanceEnabled({ driver, config: {} });
  }
  const enabled = typeof instance.enabled === "boolean" ? instance.enabled : undefined;
  return resolveProviderInstanceEnabled({
    driver,
    ...(enabled === undefined ? {} : { enabled }),
    config: instance.config,
  });
}

function buildSearchEnv(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly systemStandardDirs: ReadonlyArray<string>;
  readonly path: Path.Path;
}): NodeJS.ProcessEnv {
  const windows = input.platform === "win32";
  const delimiter = windows ? ";" : ":";
  const currentPath = readEnv(input.env, input.platform, "PATH") ?? "";
  const vendorDirs = vendorCliInstallDirectories({
    platform: input.platform,
    home: input.home,
    env: input.env,
  });
  const userStandardDirs = windows
    ? []
    : [
        input.path.join(input.home, ".local", "bin"),
        input.path.join(input.home, ".npm-global", "bin"),
        input.path.join(input.home, ".bun", "bin"),
      ];

  const seen = new Set<string>();
  const combined: Array<string> = [];
  const append = (dir: string) => {
    const trimmed = dir.trim();
    if (trimmed.length === 0) return;
    const key = windows ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    combined.push(trimmed);
  };

  for (const entry of currentPath.split(delimiter)) {
    append(entry);
  }
  for (const dir of [...vendorDirs, ...userStandardDirs, ...input.systemStandardDirs]) {
    append(dir);
  }

  const nextEnv: NodeJS.ProcessEnv = { ...input.env };
  if (windows) {
    for (const key of Object.keys(nextEnv)) {
      if (key.toUpperCase() === "PATH") delete nextEnv[key];
    }
  }
  nextEnv.PATH = combined.join(delimiter);
  return nextEnv;
}

function defaultSystemStandardDirs(platform: NodeJS.Platform): ReadonlyArray<string> {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin"];
  if (platform === "linux") return ["/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin"];
  return [];
}

interface PassiveAuthContext {
  readonly home: string;
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly instanceEnv: ReadonlyMap<string, InstanceEnvEntry>;
  readonly platform: NodeJS.Platform;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly config: RawSettingsRecord;
}

interface PassiveAuthSpec {
  readonly envVars: ReadonlyArray<string>;
  readonly credentialFiles: (ctx: PassiveAuthContext) => ReadonlyArray<string>;
  readonly extraAuthCheck?: (ctx: PassiveAuthContext) => Effect.Effect<boolean>;
  readonly keychainStateDirs?: (ctx: PassiveAuthContext) => ReadonlyArray<string>;
  readonly hasConfiguredSettingsAuth?: (config: RawSettingsRecord) => boolean;
  readonly loginHint: string;
  readonly verifyHint: string;
  readonly installHint: (platform: NodeJS.Platform) => string;
}

const resolveHomeOverride = (
  raw: string | undefined,
  home: string,
  path: Path.Path,
  fallbackSegments: ReadonlyArray<string>,
): string => {
  if (raw === undefined || raw.length === 0) return path.join(home, ...fallbackSegments);
  if (raw === "~") return home;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(home, raw.slice(2));
  return path.resolve(raw);
};

function resolveClaudePaths(ctx: PassiveAuthContext): {
  readonly configDir: string;
  readonly accountConfigPath: string;
} {
  const configuredHome = nonEmptyString(ctx.config.homePath);
  if (configuredHome !== undefined) {
    const configDir = resolveHomeOverride(configuredHome, ctx.home, ctx.path, [".claude"]);
    return { configDir, accountConfigPath: ctx.path.join(configDir, ".claude.json") };
  }
  const instanceConfigDir = readInstanceEnvLiteral(
    ctx.instanceEnv,
    ctx.platform,
    "CLAUDE_CONFIG_DIR",
  );
  if (instanceConfigDir !== undefined) {
    const configDir = resolveHomeOverride(instanceConfigDir, ctx.home, ctx.path, [".claude"]);
    return { configDir, accountConfigPath: ctx.path.join(configDir, ".claude.json") };
  }
  const envConfigDir = readEnv(ctx.env, ctx.platform, "CLAUDE_CONFIG_DIR");
  if (envConfigDir !== undefined) {
    const configDir = ctx.path.resolve(envConfigDir);
    return { configDir, accountConfigPath: ctx.path.join(configDir, ".claude.json") };
  }
  return {
    configDir: ctx.path.join(ctx.home, ".claude"),
    accountConfigPath: ctx.path.join(ctx.home, ".claude.json"),
  };
}

const hasActiveClaudeOauthAccount = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  accountConfigPath: string,
) {
  // Span is owned by the enclosing AgentSetupService operation.
  const info = yield* fs.stat(accountConfigPath).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") return false;
  const size = Number(info.value.size);
  if (!Number.isFinite(size) || size <= 0 || size > CLAUDE_ACCOUNT_CONFIG_MAX_BYTES) return false;
  const raw = yield* fs.readFileString(accountConfigPath).pipe(Effect.option);
  if (Option.isNone(raw)) return false;
  const parsed = decodeClaudeAccountConfigOption(raw.value);
  if (Option.isNone(parsed)) return false;
  const account = parsed.value.oauthAccount;
  if (account === undefined || account === null) return false;
  return (
    nonEmptyString(account.accountUuid) !== undefined ||
    nonEmptyString(account.emailAddress) !== undefined ||
    nonEmptyString(account.organizationUuid) !== undefined
  );
});

const xdgDataHome = (home: string, env: NodeJS.ProcessEnv, path: Path.Path): string =>
  nonEmptyString(env.XDG_DATA_HOME) ?? path.join(home, ".local", "share");

const xdgConfigHome = (home: string, env: NodeJS.ProcessEnv, path: Path.Path): string =>
  nonEmptyString(env.XDG_CONFIG_HOME) ?? path.join(home, ".config");

const vendorInstallHint =
  (driver: VendorCliInstallDriver, label: string) => (platform: NodeJS.Platform) =>
    `Install ${label} (\`${vendorCliInstallCommand(driver, toInstallPlatform(platform))}\`), or install it from T3 Code Settings → Providers.`;

const PASSIVE_AUTH_SPECS: Readonly<Record<CodingAgentProvider, PassiveAuthSpec>> = {
  claudeAgent: {
    envVars: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
    credentialFiles: (ctx) => [
      ctx.path.join(resolveClaudePaths(ctx).configDir, ".credentials.json"),
    ],
    extraAuthCheck: (ctx) =>
      hasActiveClaudeOauthAccount(ctx.fs, resolveClaudePaths(ctx).accountConfigPath),
    keychainStateDirs: (ctx) => [resolveClaudePaths(ctx).configDir],
    loginHint: "Run `claude auth login` (or sign in from T3 Code Settings → Providers → Claude).",
    verifyHint:
      "Verify sign-in with `claude auth status` or open T3 Code Settings → Providers → Claude.",
    installHint: vendorInstallHint("claudeAgent", "Claude Code"),
  },
  codex: {
    envVars: ["OPENAI_API_KEY"],
    credentialFiles: ({ home, env, instanceEnv, platform, path, config }) => {
      const codexHome = resolveHomeOverride(
        nonEmptyString(config.shadowHomePath) ??
          nonEmptyString(config.homePath) ??
          readInstanceEnvLiteral(instanceEnv, platform, "CODEX_HOME") ??
          readEnv(env, platform, "CODEX_HOME"),
        home,
        path,
        [".codex"],
      );
      return [path.join(codexHome, "auth.json")];
    },
    loginHint: "Run `codex login` (or sign in from T3 Code Settings → Providers → Codex).",
    verifyHint:
      "Verify sign-in with `codex login status` or open T3 Code Settings → Providers → Codex.",
    installHint: vendorInstallHint("codex", "Codex"),
  },
  antigravity: {
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    credentialFiles: ({ home, env, instanceEnv, platform, path }) => {
      const geminiHome = resolveHomeOverride(
        readInstanceEnvLiteral(instanceEnv, platform, "GEMINI_HOME") ??
          readEnv(env, platform, "GEMINI_HOME"),
        home,
        path,
        [".gemini"],
      );
      return [
        path.join(geminiHome, "acp_token.json"),
        path.join(geminiHome, "antigravity-oauth-token"),
        path.join(geminiHome, "antigravity-oauth-token-unified"),
        path.join(geminiHome, "oauth_creds.json"),
      ];
    },
    keychainStateDirs: ({ home, env, instanceEnv, platform, path }) => [
      resolveHomeOverride(
        readInstanceEnvLiteral(instanceEnv, platform, "GEMINI_HOME") ??
          readEnv(env, platform, "GEMINI_HOME"),
        home,
        path,
        [".gemini"],
      ),
    ],
    hasConfiguredSettingsAuth: (config) => hasConfiguredSecretValue(config.apiKey),
    loginHint:
      "Run `agy login` or sign in with Google in T3 Code Settings → Providers → Antigravity.",
    verifyHint:
      "Verify sign-in or sign in with Google in T3 Code Settings → Providers → Antigravity.",
    installHint: vendorInstallHint("antigravity", "Antigravity"),
  },
  cursor: {
    envVars: ["CURSOR_API_KEY"],
    credentialFiles: ({ stateDir, path }) => [
      path.join(stateDir, "provider-auth", "cursor", "cursor.json"),
      path.join(stateDir, "secrets", CURSOR_DEFAULT_CREDENTIAL_SECRET_FILE),
    ],
    loginHint: "Sign in or set `CURSOR_API_KEY` in T3 Code Settings → Providers → Grok Build.",
    verifyHint: "Verify sign-in in T3 Code Settings → Providers → Grok Build.",
    installHint: () =>
      "Sign in or set `CURSOR_API_KEY` in T3 Code Settings → Providers → Grok Build.",
  },
  opencode: {
    envVars: ["OPENCODE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"],
    credentialFiles: ({ home, env, path }) => [
      path.join(xdgDataHome(home, env, path), "opencode", "auth.json"),
      path.join(home, ".local", "share", "opencode", "auth.json"),
    ],
    hasConfiguredSettingsAuth: (config) => nonEmptyString(config.serverUrl) !== undefined,
    loginHint: "Run `opencode auth login` (or configure an API key for OpenCode).",
    verifyHint: "Run `opencode auth list` to confirm an active model provider.",
    installHint: () => "Install OpenCode so `opencode` is on PATH, then run `opencode auth login`.",
  },
  pi: {
    envVars: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"],
    credentialFiles: ({ home, env, instanceEnv, platform, path, config }) => {
      const piHome = resolveHomeOverride(
        nonEmptyString(config.homePath) ??
          readInstanceEnvLiteral(instanceEnv, platform, "PI_CODING_AGENT_DIR") ??
          readEnv(env, platform, "PI_CODING_AGENT_DIR"),
        home,
        path,
        [".pi", "agent"],
      );
      return [path.join(piHome, "auth.json"), path.join(piHome, "models.json")];
    },
    hasConfiguredSettingsAuth: (config) =>
      hasConfiguredSecretValue(config.apiKey) || nonEmptyString(config.endpointUrl) !== undefined,
    loginHint:
      "Run `pi` to configure a provider key, or set an endpoint in T3 Code Settings → Providers → Pi.",
    verifyHint:
      "Run `pi` or open T3 Code Settings → Providers → Pi to confirm your model provider.",
    installHint: vendorInstallHint("pi", "Pi"),
  },
  githubCopilot: {
    envVars: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
    credentialFiles: ({ home, env, path }) => [
      path.join(xdgConfigHome(home, env, path), "gh", "hosts.yml"),
      path.join(home, ".copilot", "config.json"),
    ],
    keychainStateDirs: ({ home, path }) => [path.join(home, ".copilot")],
    loginHint: "Run `copilot auth login` (or `gh auth login`) on this machine.",
    verifyHint: "Run `copilot auth status` to verify your GitHub Copilot sign-in.",
    installHint: () => "Install the GitHub Copilot CLI (`copilot`) so it is on PATH.",
  },
  kiro: {
    envVars: ["KIRO_API_KEY"],
    credentialFiles: ({ home, env, path }) => [
      path.join(home, ".kiro", "credentials.json"),
      path.join(xdgDataHome(home, env, path), "kiro-cli", "data.sqlite3"),
    ],
    loginHint: "Run `kiro-cli login` (or set `KIRO_API_KEY`).",
    verifyHint: "Run `kiro-cli whoami` to verify your Kiro sign-in.",
    installHint: () => "Install Kiro CLI (`kiro-cli`) so it is on PATH.",
  },
  fx: {
    envVars: ["FX_API_KEY", "VERCEL_AI_GATEWAY_API_KEY"],
    credentialFiles: ({ home, env, instanceEnv, platform, path }) => {
      const fxHome = resolveHomeOverride(
        readInstanceEnvLiteral(instanceEnv, platform, "FX_HOME") ??
          readEnv(env, platform, "FX_HOME"),
        home,
        path,
        [".fx"],
      );
      return [
        path.join(fxHome, "auth.json"),
        path.join(fxHome, "credentials.json"),
        path.join(fxHome, "settings.json"),
      ];
    },
    loginHint: "Run `fx login` on this machine.",
    verifyHint: "Run `fx status` to verify your `fx` backend sign-in.",
    installHint: () => "Install `fx` so it is on PATH, then run `fx login`.",
  },
  muse: {
    envVars: ["MUSE_API_KEY"],
    credentialFiles: ({ home, env, path }) => [
      path.join(home, ".muse", "auth.json"),
      path.join(xdgConfigHome(home, env, path), "muse", "auth.json"),
    ],
    loginHint: "Run `muse login` on this machine.",
    verifyHint: "Run `muse whoami` or open T3 Code Settings → Providers → Muse Code.",
    installHint: () => "Install Muse Code (`muse`) so it is on PATH, then run `muse login`.",
  },
};

const nonEmptyFileExists = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.stat(filePath).pipe(
    Effect.map((info) => info.type === "File" && Number(info.size) > 0),
    Effect.orElseSucceed(() => false),
  );

const directoryExists = (fs: FileSystem.FileSystem, dirPath: string) =>
  fs.stat(dirPath).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );

const probeSingleProvider = Effect.fnUntraced(function* (input: {
  readonly descriptor: CodingAgentDescriptor;
  readonly instances: Readonly<Record<string, RawSettingsRecord>>;
  readonly searchEnv: NodeJS.ProcessEnv;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly stateDir: string;
  readonly platform: NodeJS.Platform;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<CodingAgentDetectionEntry, never, FileSystem.FileSystem | Path.Path> {
  // Span is owned by the enclosing AgentSetupService operation.
  const { descriptor, instances, searchEnv, env, home, stateDir, platform, fs, path } = input;
  const driver = ProviderDriverKind.make(descriptor.provider);
  const instanceId = defaultInstanceIdForDriver(driver);
  const instance = instances[instanceId];
  const config = readInstanceConfig(instance);
  const instanceEnv = readInstanceEnvMap(instance, platform);
  const enabled = isDefaultInstanceEnabled(descriptor.provider, instances);
  const authSpec = PASSIVE_AUTH_SPECS[descriptor.provider];

  let binaryPath: string | null = null;
  let installed: boolean;

  if (descriptor.runtime === "sdk") {
    // Bundled SDK providers (such as `@cursor/sdk`) do not require an external CLI binary.
    installed = true;
  } else {
    const configuredBinary = readConfiguredBinaryPath(instance);
    const candidates: Array<string> = [];
    if (configuredBinary !== undefined) {
      candidates.push(yield* expandHomePath(configuredBinary));
    }
    for (const binary of descriptor.binaryCandidates) {
      if (!candidates.includes(binary)) candidates.push(binary);
    }

    for (const candidate of candidates) {
      const resolved = yield* resolveCommandPath(candidate, { env: searchEnv });
      if (resolved !== null) {
        binaryPath = resolved;
        break;
      }
    }
    installed = binaryPath !== null;
  }

  if (!installed) {
    return {
      provider: descriptor.provider,
      instanceId,
      label: descriptor.label,
      status: "missing",
      installed: false,
      binaryPath: null,
      authenticated: false,
      ready: false,
      enabled,
      nextAction: authSpec.installHint(platform),
    };
  }

  const authCtx: PassiveAuthContext = {
    home,
    stateDir,
    env,
    instanceEnv,
    platform,
    fs,
    path,
    config,
  };

  // Strictly passive presence checks — never read secret contents or launch login flows.
  const hasEnvAuth = authSpec.envVars.some((name) =>
    hasConfiguredEnvVar(env, instanceEnv, platform, name),
  );
  const hasSettingsAuth = authSpec.hasConfiguredSettingsAuth?.(config) === true;

  let hasFileAuth = false;
  if (!hasEnvAuth && !hasSettingsAuth) {
    for (const filePath of authSpec.credentialFiles(authCtx)) {
      if (yield* nonEmptyFileExists(fs, filePath)) {
        hasFileAuth = true;
        break;
      }
    }
  }

  const hasExtraAuth =
    !hasEnvAuth && !hasSettingsAuth && !hasFileAuth && authSpec.extraAuthCheck !== undefined
      ? yield* authSpec.extraAuthCheck(authCtx)
      : false;

  if (hasEnvAuth || hasSettingsAuth || hasFileAuth || hasExtraAuth) {
    return {
      provider: descriptor.provider,
      instanceId,
      label: descriptor.label,
      status: "ready",
      installed: true,
      binaryPath,
      authenticated: true,
      ready: true,
      enabled,
      nextAction: null,
    };
  }

  let keychainPossiblyActive = false;
  if (platform === "darwin" && authSpec.keychainStateDirs !== undefined) {
    for (const dirPath of authSpec.keychainStateDirs(authCtx)) {
      if (yield* directoryExists(fs, dirPath)) {
        keychainPossiblyActive = true;
        break;
      }
    }
  }

  const status: CodingAgentReadinessStatus = keychainPossiblyActive ? "installed" : "needsAuth";
  return {
    provider: descriptor.provider,
    instanceId,
    label: descriptor.label,
    status,
    installed: true,
    binaryPath,
    authenticated: keychainPossiblyActive ? null : false,
    ready: false,
    enabled,
    nextAction: keychainPossiblyActive ? authSpec.verifyHint : authSpec.loginHint,
  };
});

function readDefaultModelSelection(settings: RawSettingsRecord): AgentSetupDefaultSelection | null {
  const raw = settings.defaultModelSelection;
  if (!isPlainRecord(raw)) return null;
  const rawInstanceId = nonEmptyString(raw.instanceId) ?? nonEmptyString(raw.provider);
  const model = nonEmptyString(raw.model);
  if (rawInstanceId === undefined || model === undefined) return null;
  const instanceId = decodeProviderInstanceIdOption(rawInstanceId);
  if (Option.isNone(instanceId)) return null;
  return { instanceId: instanceId.value, model };
}

function collectPreservedCustomInstanceIds(
  instances: Readonly<Record<string, RawSettingsRecord>>,
): ReadonlyArray<ProviderInstanceId> {
  const preserved: Array<ProviderInstanceId> = [];
  for (const [rawId, entry] of Object.entries(instances)) {
    const driver = nonEmptyString(entry.driver);
    const isBuiltInDefault =
      driver !== undefined &&
      (CODING_AGENT_PROVIDERS as ReadonlyArray<string>).includes(driver) &&
      rawId === defaultInstanceIdForDriver(ProviderDriverKind.make(driver));
    if (isBuiltInDefault) continue;
    const parsed = decodeProviderInstanceIdOption(rawId);
    if (Option.isSome(parsed)) preserved.push(parsed.value);
  }
  return preserved;
}

function computeNextSettings(input: {
  readonly currentSettings: RawSettingsRecord;
  readonly handoff: NormalizedAgentSetupHandoff;
  readonly detected: ReadonlyArray<CodingAgentDetectionEntry>;
}): {
  readonly nextSettings: RawSettingsRecord;
  readonly changed: boolean;
  readonly defaultModelSelection: AgentSetupDefaultSelection | null;
  readonly defaultModelSelectionUpdated: boolean;
  readonly preservedCustomInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly changes: ReadonlyArray<AgentSetupProviderChange>;
  readonly updatedAgents: ReadonlyArray<CodingAgentDetectionEntry>;
} {
  const { currentSettings, handoff, detected } = input;
  const detectedByProvider = new Map(detected.map((entry) => [entry.provider, entry]));
  const currentInstances = readProviderInstancesMap(currentSettings);
  const nextInstances: Record<string, RawSettingsRecord> = {};
  for (const [id, entry] of Object.entries(currentInstances)) {
    nextInstances[id] = entry;
  }

  const preservedCustomInstanceIds = collectPreservedCustomInstanceIds(currentInstances);
  const selectedByProvider = new Map(handoff.selections.map((item) => [item.provider, item]));
  const changes: Array<AgentSetupProviderChange> = [];
  let instancesChanged = false;

  for (const selection of handoff.selections) {
    const descriptor = getCodingAgentDescriptor(selection.provider);
    const probe = detectedByProvider.get(selection.provider)!;
    const existing = currentInstances[selection.instanceId];
    const wasEnabled = isDefaultInstanceEnabled(selection.provider, currentInstances);
    const existingConfig = readInstanceConfig(existing);

    const nextConfig: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(existingConfig)) {
      // Lift stale nested `config.enabled` onto the top-level instance flag so enablement stays consistent.
      if (key === "enabled") continue;
      nextConfig[key] = value;
    }

    // Never auto-fill `config.binaryPath` for detected binaries (managed runtimes and `canInstall`
    // require unset/default `binaryPath`), and never overwrite an existing `binaryPath` or `homePath`.
    const existingBinary = readConfiguredBinaryPath(existing);
    if (
      selection.binaryPath !== undefined &&
      descriptor.runtime === "cli" &&
      existingBinary === undefined
    ) {
      nextConfig.binaryPath = selection.binaryPath;
    }

    const existingHome = nonEmptyString(existingConfig.homePath);
    if (
      selection.homePath !== undefined &&
      descriptor.supportsHomePath &&
      existingHome === undefined
    ) {
      nextConfig.homePath = selection.homePath;
    }

    const nextInstance: Record<string, unknown> = {
      ...existing,
      driver: selection.provider,
      enabled: selection.enabled,
    };
    if (Object.keys(nextConfig).length > 0) {
      nextInstance.config = nextConfig;
    } else if ("config" in nextInstance) {
      delete nextInstance.config;
    }

    const entryChanged = existing === undefined || !sameJsonValue(existing, nextInstance);
    if (entryChanged) {
      nextInstances[selection.instanceId] = nextInstance;
      instancesChanged = true;
    }

    const action: AgentSetupProviderAction = !entryChanged
      ? "unchanged"
      : !wasEnabled && selection.enabled
        ? "enabled"
        : wasEnabled && !selection.enabled
          ? "disabled"
          : "updated";

    changes.push({
      provider: selection.provider,
      instanceId: selection.instanceId,
      label: descriptor.label,
      action,
      status: probe.status,
      installed: probe.installed,
      binaryPath: probe.binaryPath,
      authenticated: probe.authenticated,
      ready: probe.ready,
      nextAction: probe.nextAction,
    });
  }

  if (handoff.disableUnselected) {
    for (const descriptor of CODING_AGENT_CATALOG) {
      if (selectedByProvider.has(descriptor.provider)) continue;
      const instanceId = defaultInstanceIdForDriver(ProviderDriverKind.make(descriptor.provider));
      const wasEnabled = isDefaultInstanceEnabled(descriptor.provider, currentInstances);
      if (!wasEnabled) continue;

      const existing = currentInstances[instanceId];
      const existingConfig = readInstanceConfig(existing);
      const nextConfig: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(existingConfig)) {
        if (key === "enabled") continue;
        nextConfig[key] = value;
      }

      const nextInstance: Record<string, unknown> = {
        ...existing,
        driver: descriptor.provider,
        enabled: false,
      };
      if (Object.keys(nextConfig).length > 0) {
        nextInstance.config = nextConfig;
      } else if ("config" in nextInstance) {
        delete nextInstance.config;
      }

      nextInstances[instanceId] = nextInstance;
      instancesChanged = true;
      const probe = detectedByProvider.get(descriptor.provider)!;
      changes.push({
        provider: descriptor.provider,
        instanceId,
        label: descriptor.label,
        action: "disabled",
        status: probe.status,
        installed: probe.installed,
        binaryPath: probe.binaryPath,
        authenticated: probe.authenticated,
        ready: probe.ready,
        nextAction: probe.nextAction,
      });
    }
  }

  const existingDefault = readDefaultModelSelection(currentSettings);
  const existingDefaultDisabled =
    existingDefault !== null &&
    changes.some(
      (change) => change.action === "disabled" && change.instanceId === existingDefault.instanceId,
    );
  let defaultModelSelection = existingDefault;
  let defaultModelSelectionUpdated = false;

  const enabledSelections = handoff.selections.filter((item) => item.enabled);
  const targetDefaultSelection =
    handoff.defaultProvider !== undefined
      ? enabledSelections.find((item) => item.provider === handoff.defaultProvider)
      : existingDefault === null || existingDefaultDisabled
        ? (enabledSelections.find((item) => detectedByProvider.get(item.provider)?.ready) ??
          enabledSelections.find((item) => detectedByProvider.get(item.provider)?.installed) ??
          enabledSelections[0])
        : undefined;

  if (targetDefaultSelection !== undefined) {
    const descriptor = getCodingAgentDescriptor(targetDefaultSelection.provider);
    const candidateModel =
      targetDefaultSelection.defaultModel ??
      (existingDefault !== null && existingDefault.instanceId === targetDefaultSelection.instanceId
        ? existingDefault.model
        : descriptor.defaultModel);
    const candidate: AgentSetupDefaultSelection = {
      instanceId: targetDefaultSelection.instanceId,
      model: candidateModel,
    };
    if (
      existingDefault === null ||
      existingDefault.instanceId !== candidate.instanceId ||
      existingDefault.model !== candidate.model
    ) {
      defaultModelSelection = candidate;
      defaultModelSelectionUpdated = true;
    }
  }

  const changed = instancesChanged || defaultModelSelectionUpdated;
  const nextSettings: Record<string, unknown> = { ...currentSettings };
  if (instancesChanged) {
    nextSettings.providerInstances = nextInstances;
  }
  if (defaultModelSelectionUpdated && defaultModelSelection !== null) {
    nextSettings.defaultModelSelection = defaultModelSelection;
  }

  const updatedAgents = detected.map((entry) => ({
    ...entry,
    enabled: isDefaultInstanceEnabled(entry.provider, nextInstances),
  }));

  return {
    nextSettings,
    changed,
    defaultModelSelection,
    defaultModelSelectionUpdated,
    preservedCustomInstanceIds,
    changes,
    updatedAgents,
  };
}

function decodeUtf8Strict(bytes: Uint8Array, source: string) {
  return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) => new AgentSetupHandoffReadError({ source, cause }),
  });
}

function combineChunks(chunks: ReadonlyArray<Uint8Array>, totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

const readCappedStdinText = Effect.fnUntraced(function* (
  getChunks: () => AsyncIterable<Uint8Array | string>,
) {
  // Span is owned by AgentSetupService.applyFromSource.
  const source = "stdin";
  const outcome = yield* Effect.tryPromise({
    try: async (): Promise<
      | { readonly _tag: "ok"; readonly bytes: Uint8Array }
      | { readonly _tag: "tooLarge"; readonly actualBytes: number }
    > => {
      const encoder = new TextEncoder();
      const chunks: Array<Uint8Array> = [];
      let totalBytes = 0;
      for await (const rawChunk of getChunks()) {
        const chunk =
          typeof rawChunk === "string"
            ? encoder.encode(rawChunk)
            : rawChunk instanceof Uint8Array
              ? rawChunk
              : new Uint8Array(rawChunk);
        totalBytes += chunk.byteLength;
        if (totalBytes > AGENT_SETUP_HANDOFF_MAX_BYTES) {
          return { _tag: "tooLarge", actualBytes: totalBytes };
        }
        chunks.push(chunk);
      }
      return { _tag: "ok", bytes: combineChunks(chunks, totalBytes) };
    },
    catch: (cause) => new AgentSetupHandoffReadError({ source, cause }),
  });
  if (outcome._tag === "tooLarge") {
    return yield* new AgentSetupHandoffTooLargeError({
      source,
      maxBytes: AGENT_SETUP_HANDOFF_MAX_BYTES,
      actualBytes: outcome.actualBytes,
    });
  }
  return yield* decodeUtf8Strict(outcome.bytes, source);
});

const readCappedRegularFileText = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  source: string,
  expandedPath: string,
) {
  // Span is owned by AgentSetupService.applyFromSource.
  const info = yield* fs.stat(expandedPath).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.fail(new AgentSetupHandoffNotFoundError({ source, cause }))
          : Effect.fail(new AgentSetupHandoffReadError({ source, cause })),
    }),
  );
  if (info.type !== "File") {
    return yield* new AgentSetupHandoffNotRegularFileError({ source, fileType: info.type });
  }
  const declaredSize = Number(info.size);
  if (!Number.isFinite(declaredSize) || declaredSize > AGENT_SETUP_HANDOFF_MAX_BYTES) {
    return yield* new AgentSetupHandoffTooLargeError({
      source,
      maxBytes: AGENT_SETUP_HANDOFF_MAX_BYTES,
      ...(Number.isFinite(declaredSize) ? { actualBytes: declaredSize } : {}),
    });
  }

  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(expandedPath, { flag: "r" }).pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.fail(new AgentSetupHandoffNotFoundError({ source, cause }))
              : Effect.fail(new AgentSetupHandoffReadError({ source, cause })),
        }),
      );
      const openedInfo = yield* file.stat.pipe(
        Effect.mapError((cause) => new AgentSetupHandoffReadError({ source, cause })),
      );
      if (openedInfo.type !== "File") {
        return yield* new AgentSetupHandoffNotRegularFileError({
          source,
          fileType: openedInfo.type,
        });
      }
      const openedSize = Number(openedInfo.size);
      if (!Number.isFinite(openedSize) || openedSize > AGENT_SETUP_HANDOFF_MAX_BYTES) {
        return yield* new AgentSetupHandoffTooLargeError({
          source,
          maxBytes: AGENT_SETUP_HANDOFF_MAX_BYTES,
          ...(Number.isFinite(openedSize) ? { actualBytes: openedSize } : {}),
        });
      }

      const chunks: Array<Uint8Array> = [];
      let totalBytes = 0;
      while (true) {
        const remainingAllowance = AGENT_SETUP_HANDOFF_MAX_BYTES + 1 - totalBytes;
        const readSize = Math.min(HANDOFF_READ_CHUNK_BYTES, remainingAllowance);
        const chunk = yield* file
          .readAlloc(readSize)
          .pipe(Effect.mapError((cause) => new AgentSetupHandoffReadError({ source, cause })));
        if (Option.isNone(chunk) || chunk.value.byteLength === 0) {
          break;
        }
        totalBytes += chunk.value.byteLength;
        if (totalBytes > AGENT_SETUP_HANDOFF_MAX_BYTES) {
          return yield* new AgentSetupHandoffTooLargeError({
            source,
            maxBytes: AGENT_SETUP_HANDOFF_MAX_BYTES,
            actualBytes: totalBytes,
          });
        }
        chunks.push(chunk.value);
      }
      return combineChunks(chunks, totalBytes);
    }),
  );

  return yield* decodeUtf8Strict(bytes, source);
});

const writeLockedSettingsUpdate = Effect.fnUntraced(function* <A>(input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly settingsPath: string;
  readonly compute: (settings: RawSettingsRecord) => Effect.Effect<{
    readonly nextSettings: RawSettingsRecord;
    readonly changed: boolean;
    readonly result: A;
  }>;
}): Effect.fn.Return<A, AgentSetupSettingsError, FileSystem.FileSystem | Path.Path> {
  // Span is owned by AgentSetupService.apply.
  const { fs, path, settingsPath, compute } = input;
  const targetPath = yield* resolveSymlinkTarget(settingsPath).pipe(
    Effect.mapError((cause) => new AgentSetupSettingsWriteError({ settingsPath, cause })),
  );
  const targetDirectory = path.dirname(targetPath);
  yield* fs
    .makeDirectory(targetDirectory, { recursive: true })
    .pipe(Effect.mapError((cause) => new AgentSetupSettingsWriteError({ settingsPath, cause })));
  const canonicalDirectory = yield* fs
    .realPath(targetDirectory)
    .pipe(Effect.mapError((cause) => new AgentSetupSettingsWriteError({ settingsPath, cause })));
  const lockTargetPath = path.join(canonicalDirectory, path.basename(targetPath));
  const lockfilePath = path.join(canonicalDirectory, `.${path.basename(targetPath)}.lock`);

  const attemptUpdate = Effect.gen(function* () {
    const { raw, settings } = yield* readSettingsFile(fs, settingsPath);
    const computed = yield* compute(settings);
    if (!computed.changed) {
      return computed.result;
    }
    const contents = yield* encodeSettingsJson(computed.nextSettings).pipe(
      Effect.mapError((cause) => new AgentSetupSettingsWriteError({ settingsPath, cause })),
    );
    yield* writeFileStringAtomically({
      filePath: lockTargetPath,
      contents: `${contents}\n`,
      beforeRename: fs.readFileString(lockTargetPath).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((current) =>
          current === raw
            ? Effect.void
            : Effect.fail(new AgentSetupSettingsBusyError({ settingsPath })),
        ),
      ),
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new AgentSetupSettingsWriteError({ settingsPath, cause })),
      }),
    );
    return computed.result;
  });

  return yield* Effect.scoped(
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          lock(lockTargetPath, {
            realpath: false,
            lockfilePath,
            stale: SETTINGS_LOCK_STALE_MS,
            retries: {
              retries: SETTINGS_LOCK_RETRIES,
              factor: 1.5,
              minTimeout: 20,
              maxTimeout: 200,
            },
            onCompromised: () => {},
          }),
        catch: (cause) =>
          isLockedError(cause)
            ? new AgentSetupSettingsBusyError({ settingsPath, cause })
            : new AgentSetupSettingsWriteError({ settingsPath, cause }),
      }),
      (release) => Effect.promise(() => release().catch(() => undefined)),
    ).pipe(
      Effect.andThen(
        attemptUpdate.pipe(
          Effect.retry({
            times: CONCURRENT_WRITE_ATTEMPTS - 1,
            while: (error) => error._tag === "AgentSetupSettingsBusyError",
          }),
        ),
      ),
    ),
  );
});

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const probeAll = Effect.fnUntraced(function* (settings: RawSettingsRecord, stateDir: string) {
    // Span is owned by the enclosing AgentSetupService operation.
    const env = yield* HostProcess.Environment;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const configuredStandardDirs = yield* SystemStandardBinDirectories;
    const systemStandardDirs = configuredStandardDirs ?? defaultSystemStandardDirs(platform);
    const searchEnv = buildSearchEnv({ env, platform, home, systemStandardDirs, path });
    const instances = readProviderInstancesMap(settings);

    return yield* Effect.forEach(CODING_AGENT_CATALOG, (descriptor) =>
      probeSingleProvider({
        descriptor,
        instances,
        searchEnv,
        env,
        home,
        stateDir,
        platform,
        fs,
        path,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    );
  });

  const detectAt = Effect.fnUntraced(function* (input?: AgentSetupLocationInput) {
    // Span is owned by the enclosing AgentSetupService operation.
    const settingsPath = yield* resolveSettingsPath(input, path).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const stateDir = path.dirname(settingsPath);
    const { settings } = yield* readSettingsFile(fs, settingsPath);
    const agents = yield* probeAll(settings, stateDir);
    return {
      schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
      archetype: AGENT_SETUP_ARCHETYPE,
      settingsPath,
      agents,
      detectedProviders: agents
        .filter((agent) =>
          getCodingAgentDescriptor(agent.provider).runtime === "sdk"
            ? agent.ready
            : agent.installed,
        )
        .map((agent) => agent.provider),
      readyProviders: agents.filter((agent) => agent.ready).map((agent) => agent.provider),
    } satisfies AgentSetupDetectResult;
  });

  const applyHandoff = Effect.fnUntraced(function* (
    input: AgentSetupApplyInput,
  ): Effect.fn.Return<AgentSetupApplyResult, AgentSetupApplyError> {
    // Span is owned by the enclosing AgentSetupService operation.
    const normalized = yield* normalizeAgentSetupHandoff(input.handoff);
    const dryRun = input.dryRun ?? false;
    const settingsPath = yield* resolveSettingsPath(input, path).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const stateDir = path.dirname(settingsPath);

    const buildResult = Effect.fnUntraced(function* (currentSettings: RawSettingsRecord) {
      // Span is owned by the enclosing AgentSetupService operation.
      const detected = yield* probeAll(currentSettings, stateDir);
      const computed = computeNextSettings({
        currentSettings,
        handoff: normalized,
        detected,
      });
      const result: AgentSetupApplyResult = {
        schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
        archetype: AGENT_SETUP_ARCHETYPE,
        dryRun,
        changed: computed.changed,
        settingsPath,
        selectedProviders: normalized.selections.map((selection) => selection.provider),
        defaultModelSelection: computed.defaultModelSelection,
        defaultModelSelectionUpdated: computed.defaultModelSelectionUpdated,
        preservedCustomInstanceIds: computed.preservedCustomInstanceIds,
        changes: computed.changes,
        agents: computed.updatedAgents,
      };
      return {
        nextSettings: computed.nextSettings,
        changed: computed.changed,
        result,
      };
    });

    // Check dry-run and no-ops before creating directories or acquiring `.settings.json.lock`.
    const { settings: initialSettings } = yield* readSettingsFile(fs, settingsPath);
    const initial = yield* buildResult(initialSettings);
    if (dryRun || !initial.changed) {
      return initial.result;
    }

    return yield* writeLockedSettingsUpdate({
      fs,
      path,
      settingsPath,
      compute: buildResult,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  });

  const detect = Effect.fn("AgentSetupService.detect")(function* (
    input?: AgentSetupLocationInput,
  ): Effect.fn.Return<AgentSetupDetectResult, AgentSetupSettingsError> {
    return yield* detectAt(input);
  });

  const apply = Effect.fn("AgentSetupService.apply")(function* (
    input: AgentSetupApplyInput,
  ): Effect.fn.Return<AgentSetupApplyResult, AgentSetupApplyError> {
    return yield* applyHandoff(input);
  });

  const applyFromSource = Effect.fn("AgentSetupService.applyFromSource")(function* (
    input: AgentSetupApplyFromSourceInput,
  ): Effect.fn.Return<AgentSetupApplyResult, AgentSetupApplyFromSourceError> {
    const trimmed = input.source.trim();
    if (trimmed.length === 0) {
      return yield* new AgentSetupHandoffEmptySourceError({});
    }

    const displaySource = trimmed === "-" ? "stdin" : trimmed;
    const rawText =
      trimmed === "-"
        ? yield* readCappedStdinText(yield* SetupStdinChunks)
        : yield* readCappedRegularFileText(
            fs,
            trimmed,
            yield* expandHomePath(trimmed).pipe(Effect.provideService(Path.Path, path)),
          );

    const loaded = yield* decodeHandoffJson(rawText).pipe(
      Effect.mapError(
        (cause) => new AgentSetupHandoffDecodeError({ source: displaySource, cause }),
      ),
    );

    const handoff: AgentSetupHandoff = {
      ...loaded,
      ...(input.defaultProvider !== undefined ? { defaultProvider: input.defaultProvider } : {}),
      ...(input.disableUnselected ? { disableUnselected: true } : {}),
    };

    return yield* applyHandoff({
      stateDir: input.stateDir,
      baseDir: input.baseDir,
      handoff,
      dryRun: input.dryRun,
    });
  });

  const applyDetected = Effect.fn("AgentSetupService.applyDetected")(function* (
    input?: AgentSetupApplyDetectedInput,
  ): Effect.fn.Return<AgentSetupApplyResult, AgentSetupApplyDetectedError> {
    const probe = yield* detectAt(input);
    const disableUnselected = input?.disableUnselected ?? false;
    if (probe.detectedProviders.length === 0) {
      return yield* new NoDetectedCodingAgentsError({ disableUnselected });
    }

    const handoff: AgentSetupHandoff = {
      schemaVersion: AGENT_SETUP_SCHEMA_VERSION,
      archetype: AGENT_SETUP_ARCHETYPE,
      source: "detected",
      agents: probe.detectedProviders,
      ...(input?.defaultProvider !== undefined ? { defaultProvider: input.defaultProvider } : {}),
      ...(disableUnselected ? { disableUnselected: true } : {}),
    };

    return yield* applyHandoff({
      stateDir: input?.stateDir,
      baseDir: input?.baseDir,
      handoff,
      dryRun: input?.dryRun,
    });
  });

  return AgentSetupService.of({
    detect,
    apply,
    applyFromSource,
    applyDetected,
  });
});

export const layer = Layer.effect(AgentSetupService, make);
