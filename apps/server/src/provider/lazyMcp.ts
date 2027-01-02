// oxlint-disable-next-line effecttsgo/node-builtin-import -- POSIX X_OK execute-bit check for the optional lazy-mcp proxy binary.
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const HTTP_MCP_SERVER_TYPES: ReadonlySet<string> = new Set([
  "http",
  "sse",
  "streamable-http",
  "streamableHttp",
]);

const TEMPLATE_VARIABLE_PATTERN = /\$\{[^}]+\}/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isPlainRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isHttpOrSseMcpEntry(
  entry: Record<string, unknown>,
  serverType: string | undefined,
): boolean {
  return (
    (serverType !== undefined && HTTP_MCP_SERVER_TYPES.has(serverType)) ||
    (typeof entry.url === "string" && entry.url.trim().length > 0) ||
    (typeof entry.serverUrl === "string" && entry.serverUrl.trim().length > 0) ||
    (typeof entry.httpUrl === "string" && entry.httpUrl.trim().length > 0)
  );
}

function isLazyMcpCommand(command: string, lazyMcpPath: string): boolean {
  if (command === lazyMcpPath) return true;
  const normalized = command.replaceAll("\\", "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  return base === "lazy-mcp" || base === "lazy-mcp.exe";
}

function isSafeLazyMcpServerName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "--" &&
    !name.startsWith("-") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("..")
  );
}

const isExecutableLazyMcpFile = (
  fs: FileSystem.FileSystem,
  candidate: string,
  platform: NodeJS.Platform,
) =>
  fs.stat(candidate).pipe(
    Effect.flatMap((info) => {
      if (info.type !== "File") return Effect.succeed(false);
      if (platform === "win32") return Effect.succeed(true);
      if ((info.mode & 0o111) === 0) return Effect.succeed(false);
      return Effect.promise(() =>
        NodeFSP.access(candidate, NodeFSP.constants.X_OK).then(
          () => true,
          () => false,
        ),
      );
    }),
    Effect.orElseSucceed(() => false),
  );

/**
 * Resolves the optional `lazy-mcp` proxy binary from `T3_LAZY_MCP_PATH` (explicit empty string
 * disables wrapping) or `~/Scribe/tools/lazy-mcp`, returning `undefined` when absent or not
 * executable.
 */
export const resolveLazyMcpPath = Effect.fn("resolveLazyMcpPath")(function* (input: {
  readonly userHome: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configured = input.baseEnv.T3_LAZY_MCP_PATH;
  const candidate =
    configured !== undefined
      ? configured.trim()
      : path.join(input.userHome, "Scribe", "tools", "lazy-mcp");
  if (candidate.length === 0) return undefined;
  return (yield* isExecutableLazyMcpFile(fs, candidate, input.platform)) ? candidate : undefined;
});

/**
 * Wraps eligible stdio `mcpServers` entries in a JSON MCP config document with `lazy-mcp`.
 * Leaves `t3-code`, HTTP/SSE servers, disabled entries, unsafe names, and already-wrapped entries
 * untouched.
 */
export function wrapMcpConfigWithLazyMcp(rawConfig: string, lazyMcpPath: string): string {
  const trimmed = rawConfig.trim();
  if (trimmed.length === 0) return rawConfig;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    return rawConfig;
  }
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.mcpServers)) {
    return rawConfig;
  }
  let changed = false;
  const nextMcpServers: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(parsed.mcpServers)) {
    if (name === "t3-code" || !isSafeLazyMcpServerName(name) || !isPlainRecord(entry)) {
      nextMcpServers[name] = entry;
      continue;
    }
    const serverType = typeof entry.type === "string" ? entry.type.trim() : undefined;
    const isHttpOrSse = isHttpOrSseMcpEntry(entry, serverType);
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    const args = entry.args;
    const hasValidArgs =
      args === undefined || (Array.isArray(args) && args.every((arg) => typeof arg === "string"));
    if (
      entry.disabled === true ||
      isHttpOrSse ||
      command.length === 0 ||
      !hasValidArgs ||
      isLazyMcpCommand(command, lazyMcpPath)
    ) {
      nextMcpServers[name] = entry;
      continue;
    }
    nextMcpServers[name] = {
      ...entry,
      command: lazyMcpPath,
      args: [name, "--", command, ...(args ?? [])],
    };
    changed = true;
  }
  if (!changed) return rawConfig;
  return `${JSON.stringify({ ...parsed, mcpServers: nextMcpServers }, null, 2)}\n`;
}

export interface ClaudeLazyMcpStdioServer {
  readonly type: "stdio";
  readonly command: string;
  readonly args: Array<string>;
  readonly env?: Record<string, string>;
  readonly timeout?: number;
  readonly alwaysLoad?: boolean;
}

export interface ClaudeLazyMcpOverrides {
  readonly mcpServers: Record<string, ClaudeLazyMcpStdioServer>;
  readonly deniedServerCommands: ReadonlyArray<readonly [string, ...Array<string>]>;
}

export const EMPTY_CLAUDE_LAZY_MCP_OVERRIDES: ClaudeLazyMcpOverrides = {
  mcpServers: {},
  deniedServerCommands: [],
};

function parseUnwrappedClaudeStdioEntry(
  entry: unknown,
  lazyMcpPath: string,
):
  | {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Record<string, string> | undefined;
      readonly timeout: number | undefined;
      readonly alwaysLoad: boolean | undefined;
      readonly hasTemplates: boolean;
    }
  | undefined {
  if (!isPlainRecord(entry) || entry.disabled === true) return undefined;
  const serverType = typeof entry.type === "string" ? entry.type.trim() : undefined;
  if (
    (serverType !== undefined && serverType !== "stdio") ||
    isHttpOrSseMcpEntry(entry, serverType)
  ) {
    return undefined;
  }
  if (typeof entry.command !== "string" || entry.command.trim().length === 0) return undefined;
  const command = entry.command;
  if (isLazyMcpCommand(command.trim(), lazyMcpPath)) return undefined;
  const rawArgs = entry.args;
  if (
    rawArgs !== undefined &&
    (!Array.isArray(rawArgs) || !rawArgs.every((arg): arg is string => typeof arg === "string"))
  ) {
    return undefined;
  }
  const rawEnv = entry.env;
  if (rawEnv !== undefined && !isStringRecord(rawEnv)) return undefined;
  const timeout =
    typeof entry.timeout === "number" && Number.isFinite(entry.timeout) ? entry.timeout : undefined;
  const alwaysLoad = typeof entry.alwaysLoad === "boolean" ? entry.alwaysLoad : undefined;
  const args = rawArgs ?? [];
  const hasTemplates =
    TEMPLATE_VARIABLE_PATTERN.test(command) ||
    args.some((arg) => TEMPLATE_VARIABLE_PATTERN.test(arg)) ||
    (rawEnv !== undefined &&
      Object.values(rawEnv).some((value) => TEMPLATE_VARIABLE_PATTERN.test(value)));
  return { command, args, env: rawEnv, timeout, alwaysLoad, hasTemplates };
}

/**
 * Plans non-destructive runtime `lazy-mcp` overrides for eligible unwrapped stdio servers in a
 * Claude account `.claude.json` file (top-level `mcpServers` plus active `projects[cwd].mcpServers`).
 * Denies each original `[command, ...args]` via `deniedMcpServers` `serverCommand` and re-registers
 * the same server name wrapped in `lazy-mcp` via SDK `mcpServers` without mutating `.claude.json`.
 */
export function planClaudeLazyMcpOverrides(input: {
  readonly rawAccountConfig: string;
  readonly lazyMcpPath: string;
  readonly cwd: string | null;
  readonly realCwd?: string | null;
  readonly existingServerNames?: ReadonlySet<string>;
  readonly existingServerCommands?: ReadonlyArray<ReadonlyArray<string>>;
  readonly disabledServerNames?: ReadonlySet<string>;
}): ClaudeLazyMcpOverrides {
  const trimmed = input.rawAccountConfig.trim();
  if (trimmed.length === 0) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawAccountConfig);
  } catch {
    return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;
  }
  if (!isPlainRecord(parsed)) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;

  const effectiveEntries = new Map<string, unknown>();
  const configDisabledServerNames = new Set<string>();
  const collectDisabledNames = (value: unknown) => {
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (typeof entry === "string" && entry.length > 0) {
        configDisabledServerNames.add(entry);
      }
    }
  };
  collectDisabledNames(parsed.disabledMcpServers);
  if (isPlainRecord(parsed.mcpServers)) {
    for (const [name, entry] of Object.entries(parsed.mcpServers)) {
      effectiveEntries.set(name, entry);
    }
  }
  if (isPlainRecord(parsed.projects)) {
    const projectKeys = new Set<string>();
    if (input.cwd !== null) projectKeys.add(input.cwd);
    if (input.realCwd !== undefined && input.realCwd !== null) projectKeys.add(input.realCwd);
    for (const projectKey of projectKeys) {
      const project = parsed.projects[projectKey];
      if (!isPlainRecord(project)) continue;
      collectDisabledNames(project.disabledMcpServers);
      if (!isPlainRecord(project.mcpServers)) continue;
      for (const [name, entry] of Object.entries(project.mcpServers)) {
        effectiveEntries.set(name, entry);
      }
    }
  }
  if (effectiveEntries.size === 0) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;

  // Never emit a `serverCommand` deny rule that matches a T3-configured or kept non-wrapped server.
  const protectedCommandKeys = new Set(
    (input.existingServerCommands ?? []).map((command) => JSON.stringify(command)),
  );
  const candidates: Array<{
    readonly name: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: Record<string, string> | undefined;
    readonly timeout: number | undefined;
    readonly alwaysLoad: boolean | undefined;
    readonly commandTuple: readonly [string, ...Array<string>];
    readonly commandKey: string;
  }> = [];

  for (const [name, entry] of effectiveEntries) {
    const parsedEntry = parseUnwrappedClaudeStdioEntry(entry, input.lazyMcpPath);
    if (parsedEntry === undefined) continue;
    const commandTuple = [parsedEntry.command, ...parsedEntry.args] as const;
    const commandKey = JSON.stringify(commandTuple);
    const isDisabled =
      input.disabledServerNames?.has(name) === true || configDisabledServerNames.has(name);
    const blockedByCaller =
      name === "t3-code" ||
      !isSafeLazyMcpServerName(name) ||
      input.existingServerNames?.has(name) === true ||
      isDisabled ||
      parsedEntry.hasTemplates;
    if (blockedByCaller) {
      if (!isDisabled) {
        protectedCommandKeys.add(commandKey);
      }
      continue;
    }
    candidates.push({
      name,
      command: parsedEntry.command,
      args: parsedEntry.args,
      env: parsedEntry.env,
      timeout: parsedEntry.timeout,
      alwaysLoad: parsedEntry.alwaysLoad,
      commandTuple,
      commandKey,
    });
  }

  const mcpServers: Record<string, ClaudeLazyMcpStdioServer> = {};
  const deniedServerCommands: Array<readonly [string, ...Array<string>]> = [];
  const seenDeniedKeys = new Set<string>();
  for (const candidate of candidates) {
    if (protectedCommandKeys.has(candidate.commandKey)) continue;
    mcpServers[candidate.name] = {
      type: "stdio",
      command: input.lazyMcpPath,
      args: [candidate.name, "--", candidate.command, ...candidate.args],
      ...(candidate.env === undefined ? {} : { env: { ...candidate.env } }),
      ...(candidate.timeout === undefined ? {} : { timeout: candidate.timeout }),
      ...(candidate.alwaysLoad === undefined ? {} : { alwaysLoad: candidate.alwaysLoad }),
    };
    if (!seenDeniedKeys.has(candidate.commandKey)) {
      seenDeniedKeys.add(candidate.commandKey);
      deniedServerCommands.push(candidate.commandTuple);
    }
  }
  if (deniedServerCommands.length === 0) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;
  return { mcpServers, deniedServerCommands };
}

/**
 * Reads a Claude account's `.claude.json` read-only and returns `lazy-mcp` overrides when the
 * `lazy-mcp` binary is installed and executable. Falls back cleanly to empty overrides when
 * `lazy-mcp` or `.claude.json` is absent or unreadable.
 */
export const resolveClaudeAccountLazyMcpOverrides = Effect.fn(
  "resolveClaudeAccountLazyMcpOverrides",
)(function* (input: {
  readonly accountConfigPath: string;
  readonly userHome: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly cwd: string | null;
  readonly existingServerNames?: ReadonlySet<string>;
  readonly existingServerCommands?: ReadonlyArray<ReadonlyArray<string>>;
  readonly disabledServerNames?: ReadonlySet<string>;
}): Effect.fn.Return<ClaudeLazyMcpOverrides, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const lazyMcpPath = yield* resolveLazyMcpPath({
    userHome: input.userHome,
    baseEnv: input.baseEnv,
    platform: input.platform,
  });
  if (lazyMcpPath === undefined) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;
  const rawAccountConfig = yield* fs
    .readFileString(input.accountConfigPath)
    .pipe(Effect.orElseSucceed((): string | undefined => undefined));
  if (rawAccountConfig === undefined) return EMPTY_CLAUDE_LAZY_MCP_OVERRIDES;
  const realCwd =
    input.cwd === null
      ? null
      : yield* fs.realPath(input.cwd).pipe(Effect.orElseSucceed(() => input.cwd));
  return planClaudeLazyMcpOverrides({
    rawAccountConfig,
    lazyMcpPath,
    cwd: input.cwd,
    realCwd,
    ...(input.existingServerNames === undefined
      ? {}
      : { existingServerNames: input.existingServerNames }),
    ...(input.existingServerCommands === undefined
      ? {}
      : { existingServerCommands: input.existingServerCommands }),
    ...(input.disabledServerNames === undefined
      ? {}
      : { disabledServerNames: input.disabledServerNames }),
  });
});
