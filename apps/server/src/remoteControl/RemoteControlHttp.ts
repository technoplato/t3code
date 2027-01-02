// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- Remote control bridges the local Electron Unix socket and cua-driver CLI on macOS.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { FocusedThreadSnapshot } from "@t3tools/contracts/background";
import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppControlCommand,
} from "@t3tools/contracts/desktopAppActivation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import {
  deriveAuthClientMetadata,
  hasLoopbackHostHeader,
  isDirectLoopbackRequest,
  isDirectRouteRequest,
} from "../auth/utils.ts";
import * as ClientViewExport from "../background/ClientViewExport.ts";
import * as ServerConfig from "../config.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";

const REMOTE_CONTROL_STATUS_PATH = "/api/remote-control/status";
const REMOTE_CONTROL_DICTATION_STATUS_PATH = "/api/remote-control/dictation-status";
const REMOTE_CONTROL_FOCUSED_THREAD_PATH = "/api/remote-control/focused-thread";
const REMOTE_CONTROL_FOCUSED_THREAD_EVENTS_PATH = "/api/remote-control/focused-thread/events";
const REMOTE_CONTROL_T3_PATH = "/api/remote-control/t3";
const REMOTE_CONTROL_CUA_TOOLS_PATH = "/api/remote-control/cua/tools";
const REMOTE_CONTROL_CUA_CALL_PATH = "/api/remote-control/cua/call";
const REMOTE_CONTROL_CUA_SCREENSHOT_PATH = "/api/remote-control/cua/screenshot";

const encodeFocusedThreadSnapshot = Schema.encodeEffect(
  Schema.fromJsonString(FocusedThreadSnapshot),
);

const MAX_REMOTE_CONTROL_BODY_BYTES = 256 * 1024;

class RemoteControlRuntimeError extends Schema.TaggedError<RemoteControlRuntimeError>()(
  "RemoteControlRuntimeError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const DEFAULT_T3_CONTROL_TIMEOUT_MS = 15_000;
const DEFAULT_CUA_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const HID_IDLE_GATE_SECONDS = 900;

const T3_READ_ONLY_COMMANDS: ReadonlySet<DesktopAppControlCommand> = new Set([
  "status",
  "list-threads",
  "read-latest",
]);

/** CUA tools that only read state or manage off-screen virtual displays (never hijack user HID). */
const CUA_READ_ONLY_OR_VIRTUAL_TOOLS: ReadonlySet<string> = new Set([
  "check_permissions",
  "get_screen_size",
  "list_apps",
  "list_windows",
  "get_window_state",
  "get_desktop_state",
  "take_screenshot",
  "screenshot",
  "agent_display",
  "clipboard_read",
  "browser_list_tabs",
  "browser_get_state",
]);

const CUA_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

const T3ControlBody = Schema.Struct({
  command: DesktopAppControlCommand,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  focusWindow: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Number),
});

const CuaCallBody = Schema.Struct({
  tool: Schema.String.check(Schema.isPattern(CUA_TOOL_NAME_PATTERN)),
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  screenshot: Schema.optional(Schema.Boolean),
  explicitUserRequest: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Number),
});

const CuaScreenshotBody = Schema.Struct({
  tool: Schema.optional(Schema.Literals(["get_desktop_state", "get_window_state"])),
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  timeoutMs: Schema.optional(Schema.Number),
});

const decodeT3ControlBody = Schema.decodeUnknownEffect(T3ControlBody);
const decodeCuaCallBody = Schema.decodeUnknownEffect(CuaCallBody);
const decodeCuaScreenshotBody = Schema.decodeUnknownEffect(CuaScreenshotBody);

export function clampTimeoutMs(requested: number | undefined, fallback: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return fallback;
  return Math.max(1_000, Math.min(MAX_TIMEOUT_MS, Math.trunc(requested)));
}

export function isCuaToolMutatingForeground(tool: string): boolean {
  return !CUA_READ_ONLY_OR_VIRTUAL_TOOLS.has(tool);
}

export function checkHidIdleGate(input: {
  readonly tool: string;
  readonly explicitUserRequest?: boolean;
  readonly idleSeconds: number | null;
  readonly minIdleSeconds?: number;
}): { readonly allowed: true } | { readonly allowed: false; readonly message: string } {
  if (!isCuaToolMutatingForeground(input.tool)) {
    return { allowed: true };
  }
  if (input.explicitUserRequest === true) {
    return { allowed: true };
  }
  const threshold = input.minIdleSeconds ?? HID_IDLE_GATE_SECONDS;
  // No reading counts as "he is at the computer".
  if (input.idleSeconds === null || input.idleSeconds < threshold) {
    return {
      allowed: false,
      message: `Refused mutating CUA tool "${input.tool}" while host HID is active (idle ${input.idleSeconds === null ? "unknown" : `${input.idleSeconds}s`}, needs ${threshold}s). Pass explicitUserRequest: true when Michael explicitly asked for computer use, or use agent_display / read-only tools.`,
    };
  }
  return { allowed: true };
}

const REMOTE_CONTROL_LOG_FILE = "remote-control-log.jsonl";
const REMOTE_CONTROL_LOG_KEEP_DAYS = 7;

export interface RemoteControlLogEntry {
  readonly at: string;
  readonly route: "t3" | "cua";
  /** Name only: arguments can hold typed text. */
  readonly command: string;
  readonly allowed: boolean;
  readonly idleSeconds: number | null;
  readonly explicitUserRequest: boolean;
  readonly callerAddress: string | null;
  readonly callerAgent: string | null;
  readonly sessionId: string;
}

/** One line per call that can change something, so input on this Mac has a caller for a week. */
export function appendRemoteControlLog(stateDir: string, entry: RemoteControlLogEntry): void {
  const path = NodePath.join(stateDir, REMOTE_CONTROL_LOG_FILE);
  try {
    const cutoff = DateTime.formatIso(
      DateTime.subtract(DateTime.makeUnsafe(entry.at), { days: REMOTE_CONTROL_LOG_KEEP_DAYS }),
    );
    const lines = NodeFS.existsSync(path)
      ? NodeFS.readFileSync(path, "utf8").split("\n").filter(Boolean)
      : [];
    const isKept = (line: string) =>
      ((tryParseJson(line) as { readonly at?: string } | null)?.at ?? "") >= cutoff;
    const oldest = lines[0];
    if (oldest !== undefined && !isKept(oldest)) {
      const kept = lines.filter(isKept).map((line) => `${line}\n`);
      NodeFS.writeFileSync(path, kept.join(""), { mode: 0o600 });
    }
    NodeFS.appendFileSync(path, `${encodeUnknownJson(entry)}\n`, { mode: 0o600 });
  } catch {
    // A full disk must not stop remote control.
  }
}

const recordRemoteControlCall = Effect.fnUntraced(function* (
  caller: {
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly session: EnvironmentAuth.AuthenticatedSession;
  },
  call: Pick<
    RemoteControlLogEntry,
    "route" | "command" | "allowed" | "idleSeconds" | "explicitUserRequest"
  >,
) {
  const config = yield* ServerConfig.ServerConfig;
  const now = yield* DateTime.now;
  const client = deriveAuthClientMetadata({ request: caller.request });
  appendRemoteControlLog(config.stateDir, {
    at: DateTime.formatIso(now),
    ...call,
    callerAddress: client.ipAddress ?? null,
    callerAgent: client.userAgent ?? null,
    sessionId: caller.session.sessionId,
  });
});

function socketPathForTempDir(
  tempDir: string,
  stateHash: string,
  uid: number | string,
  maxPathBytes: number,
): string {
  const socketName = `${stateHash}.sock`;
  let directory = NodePath.join(tempDir, `t3code-${uid}`);
  if (Buffer.byteLength(NodePath.join(directory, socketName), "utf8") > maxPathBytes) {
    directory = NodePath.join("/tmp", `t3code-${uid}`);
  }
  return NodePath.join(directory, socketName);
}

export function resolveDesktopControlSocketPath(stateDir: string): string {
  const resolved = NodePath.resolve(stateDir);
  const stateHash = NodeCrypto.createHash("sha256").update(resolved).digest("hex").slice(0, 24);
  const hostPlatform = NodeOS.platform();
  if (hostPlatform === "win32") {
    return `\\\\.\\pipe\\t3code-app-${stateHash}`;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : stateHash.slice(0, 12);
  const maxPathBytes = hostPlatform === "linux" ? 107 : 103;
  const candidates = new Set<string>();

  if (hostPlatform === "darwin") {
    try {
      const darwinTmp = NodeChildProcess.execFileSync(
        "/usr/bin/getconf",
        ["DARWIN_USER_TEMP_DIR"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      if (darwinTmp.length > 0) {
        candidates.add(socketPathForTempDir(darwinTmp, stateHash, uid, maxPathBytes));
      }
    } catch {
      // ignore
    }
  }

  candidates.add(socketPathForTempDir(NodeOS.tmpdir(), stateHash, uid, maxPathBytes));
  candidates.add(NodePath.join("/tmp", `t3code-${uid}`, `${stateHash}.sock`));
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return [...candidates][0]!;
}

function sendDesktopControlSocketCommand(input: {
  readonly stateDir: string;
  readonly command: DesktopAppControlCommand;
  readonly args?: Record<string, unknown>;
  readonly focusWindow?: boolean;
  readonly timeoutMs?: number;
}): Promise<unknown> {
  const socketPath = resolveDesktopControlSocketPath(input.stateDir);
  const requestId = NodeCrypto.randomUUID();
  const payload = {
    version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
    requestId,
    type: "control",
    command: input.command,
    ...(input.args && Object.keys(input.args).length > 0 ? { args: input.args } : {}),
    ...(input.focusWindow === undefined ? {} : { focusWindow: input.focusWindow }),
  };

  return new Promise((resolve, reject) => {
    const socket = NodeNet.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (err: Error | null, response?: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(response);
    };

    socket.setTimeout(clampTimeoutMs(input.timeoutMs, DEFAULT_T3_CONTROL_TIMEOUT_MS), () => {
      finish(new Error(`Timed out waiting for T3 Code desktop control socket (${socketPath})`));
    });
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      try {
        finish(null, JSON.parse(line));
      } catch (parseErr) {
        finish(new Error(`Invalid JSON from T3 Code desktop control socket: ${String(parseErr)}`));
      }
    });
    socket.on("error", (err) => {
      finish(
        new Error(
          `Could not connect to T3 Code desktop control socket (${socketPath}): ${err.message}`,
        ),
      );
    });
    socket.on("close", () => {
      if (!settled) {
        finish(new Error("T3 Code closed the desktop control socket without replying."));
      }
    });
  });
}

function resolveCuaDriverBinary(): string | null {
  const home = NodeOS.homedir();
  const candidates = [
    process.env.T3CODE_CUA_DRIVER_BIN?.trim(),
    NodePath.join(home, ".local", "bin", "cua-driver"),
    "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    "/opt/homebrew/bin/cua-driver",
    "/usr/local/bin/cua-driver",
  ].filter((entry): entry is string => Boolean(entry));
  for (const candidate of candidates) {
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function readMacHidIdleSeconds(): number | null {
  if (NodeOS.platform() !== "darwin") return null;
  try {
    const out = NodeChildProcess.execFileSync("/usr/sbin/ioreg", ["-c", "IOHIDSystem"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
    });
    const match = out.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    if (!match?.[1]) return null;
    const ns = Number(match[1]);
    return Number.isFinite(ns) ? Math.floor(ns / 1_000_000_000) : null;
  } catch {
    return null;
  }
}

interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function execBinary(
  binary: string,
  args: ReadonlyArray<string>,
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(binary, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      signal: AbortSignal.timeout(timeoutMs),
      killSignal: "SIGKILL",
      env: {
        ...process.env,
        PATH: `${NodePath.join(NodeOS.homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? "/usr/bin:/bin"}`,
      },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if ((err as { name?: string }).name === "AbortError") {
        reject(
          new Error(`Timed out after ${timeoutMs}ms running ${NodePath.basename(binary)}`, {
            cause: err,
          }),
        );
        return;
      }
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

const authenticateTailnetOperateRoute = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
        EnvironmentAuth.serverAuthCredentialFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(AuthOrchestrationOperateScope)) {
    return yield* failEnvironmentScopeRequired(AuthOrchestrationOperateScope);
  }
  return { request, session };
});

function forbiddenNonDirectResponse() {
  return HttpServerResponse.jsonUnsafe(
    {
      ok: false,
      code: "direct-route-required",
      message:
        "Remote control endpoints are restricted to direct Tailscale, LAN, or loopback connections.",
    },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}

const wrapAuthErrors = <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    } as never),
    Effect.catchCause((cause) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { ok: false, code: "internal-error", message: String(cause) },
          { status: 500, headers: { "cache-control": "no-store" } },
        ),
      ),
    ),
  );

const layerStatusRoute = HttpRouter.add(
  "GET",
  REMOTE_CONTROL_STATUS_PATH,
  wrapAuthErrors(
    Effect.gen(function* () {
      const { request } = yield* authenticateTailnetOperateRoute();
      if (!isDirectRouteRequest(request)) {
        return forbiddenNonDirectResponse();
      }
      const config = yield* ServerConfig.ServerConfig;
      const socketPath = resolveDesktopControlSocketPath(config.stateDir);
      const t3SocketExists = NodeFS.existsSync(socketPath);
      const t3Probe = t3SocketExists
        ? yield* Effect.tryPromise({
            try: () =>
              sendDesktopControlSocketCommand({
                stateDir: config.stateDir,
                command: "status",
                timeoutMs: 4_000,
              }),
            catch: (cause) =>
              new RemoteControlRuntimeError({
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(
            Effect.map((response) => ({ available: true as const, socketPath, response })),
            Effect.catch((error) =>
              Effect.succeed({
                available: false as const,
                socketPath,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
          )
        : {
            available: false as const,
            socketPath,
            error: "Desktop control socket not found (T3 Code desktop UI not running).",
          };

      const cuaBin = resolveCuaDriverBinary();
      const hidIdleSeconds = readMacHidIdleSeconds();
      const cuaProbe = cuaBin
        ? yield* Effect.tryPromise({
            try: async () => {
              const [statusRes, permRes] = await Promise.all([
                execBinary(cuaBin, ["status"], 5_000),
                execBinary(cuaBin, ["permissions", "status", "--json"], 5_000),
              ]);
              return {
                available: statusRes.exitCode === 0,
                binaryPath: cuaBin,
                hidIdleSeconds,
                hidIdleGateSeconds: HID_IDLE_GATE_SECONDS,
                statusText: (statusRes.stdout || statusRes.stderr).trim(),
                permissions: tryParseJson(permRes.stdout) ?? permRes.stdout.trim(),
              };
            },
            catch: (cause) =>
              new RemoteControlRuntimeError({
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                available: false as const,
                binaryPath: cuaBin,
                hidIdleSeconds,
                hidIdleGateSeconds: HID_IDLE_GATE_SECONDS,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
          )
        : {
            available: false as const,
            binaryPath: null,
            hidIdleSeconds,
            hidIdleGateSeconds: HID_IDLE_GATE_SECONDS,
            error: "cua-driver binary not found on this host.",
          };

      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          host: NodeOS.hostname(),
          platform: NodeOS.platform(),
          stateDir: config.stateDir,
          t3Control: t3Probe,
          cua: cuaProbe,
        },
        { status: 200, headers: { "cache-control": "no-store" } },
      );
    }),
  ),
);

const layerT3ControlRoute = HttpRouter.add(
  "POST",
  REMOTE_CONTROL_T3_PATH,
  wrapAuthErrors(
    Effect.gen(function* () {
      const caller = yield* authenticateTailnetOperateRoute();
      const { request } = caller;
      if (!isDirectRouteRequest(request)) {
        return forbiddenNonDirectResponse();
      }
      const config = yield* ServerConfig.ServerConfig;
      const rawJson = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
      const decoded = yield* decodeT3ControlBody(rawJson).pipe(Effect.result);
      if (decoded._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            code: "invalid-request",
            message: "Invalid T3 remote control request body (requires valid command).",
          },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      }

      const body = decoded.success;
      if (!T3_READ_ONLY_COMMANDS.has(body.command) || body.focusWindow === true) {
        yield* recordRemoteControlCall(caller, {
          route: "t3",
          command: body.command,
          allowed: true,
          idleSeconds: readMacHidIdleSeconds(),
          explicitUserRequest: false,
        });
      }
      const result = yield* Effect.tryPromise({
        try: () =>
          sendDesktopControlSocketCommand({
            stateDir: config.stateDir,
            command: body.command,
            ...(body.args ? { args: body.args } : {}),
            ...(body.focusWindow === undefined ? {} : { focusWindow: body.focusWindow }),
            ...(body.timeoutMs === undefined ? {} : { timeoutMs: body.timeoutMs }),
          }),
        catch: (cause) =>
          new RemoteControlRuntimeError({
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(Effect.result);

      if (result._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            code: "desktop-unavailable",
            message: String(result.failure),
          },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }

      const responseObj = result.success as { readonly ok?: boolean } | null;
      return HttpServerResponse.jsonUnsafe(result.success, {
        status: responseObj?.ok === false ? 422 : 200,
        headers: { "cache-control": "no-store" },
      });
    }),
  ).pipe(HttpMiddleware.decompression({ maxDecompressedSize: MAX_REMOTE_CONTROL_BODY_BYTES })),
);

const layerCuaToolsRoute = HttpRouter.add(
  "GET",
  REMOTE_CONTROL_CUA_TOOLS_PATH,
  wrapAuthErrors(
    Effect.gen(function* () {
      const { request } = yield* authenticateTailnetOperateRoute();
      if (!isDirectRouteRequest(request)) {
        return forbiddenNonDirectResponse();
      }
      const cuaBin = resolveCuaDriverBinary();
      if (!cuaBin) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-unavailable", message: "cua-driver binary not found on host." },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      const res = yield* Effect.tryPromise({
        try: () => execBinary(cuaBin, ["list-tools"], 10_000),
        catch: (cause) =>
          new RemoteControlRuntimeError({
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(Effect.result);
      if (res._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-error", message: String(res.failure) },
          { status: 502, headers: { "cache-control": "no-store" } },
        );
      }
      const raw = res.success.stdout.trim();
      const parsed = tryParseJson(raw);
      const tools =
        parsed ??
        raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
      return HttpServerResponse.jsonUnsafe(
        {
          ok: res.success.exitCode === 0,
          binaryPath: cuaBin,
          tools,
          ...(res.success.stderr.trim() ? { stderr: res.success.stderr.trim() } : {}),
        },
        {
          status: res.success.exitCode === 0 ? 200 : 502,
          headers: { "cache-control": "no-store" },
        },
      );
    }),
  ),
);

const layerCuaCallRoute = HttpRouter.add(
  "POST",
  REMOTE_CONTROL_CUA_CALL_PATH,
  wrapAuthErrors(
    Effect.gen(function* () {
      const caller = yield* authenticateTailnetOperateRoute();
      const { request } = caller;
      if (!isDirectRouteRequest(request)) {
        return forbiddenNonDirectResponse();
      }
      const rawJson = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
      const decoded = yield* decodeCuaCallBody(rawJson).pipe(Effect.result);
      if (decoded._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            code: "invalid-request",
            message: "Invalid CUA call body (requires tool name matching [A-Za-z0-9_.-]).",
          },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      }
      const cuaBin = resolveCuaDriverBinary();
      if (!cuaBin) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-unavailable", message: "cua-driver binary not found on host." },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }

      const body = decoded.success;
      const idleSeconds = readMacHidIdleSeconds();
      const gate = checkHidIdleGate({
        tool: body.tool,
        ...(body.explicitUserRequest === undefined
          ? {}
          : { explicitUserRequest: body.explicitUserRequest }),
        idleSeconds,
      });
      if (isCuaToolMutatingForeground(body.tool)) {
        yield* recordRemoteControlCall(caller, {
          route: "cua",
          command: body.tool,
          allowed: gate.allowed,
          idleSeconds,
          explicitUserRequest: body.explicitUserRequest === true,
        });
      }
      if (!gate.allowed) {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            code: "hid-active",
            tool: body.tool,
            idleSeconds,
            minIdleSeconds: HID_IDLE_GATE_SECONDS,
            message: gate.message,
          },
          { status: 409, headers: { "cache-control": "no-store" } },
        );
      }

      const timeoutMs = clampTimeoutMs(body.timeoutMs, DEFAULT_CUA_TIMEOUT_MS);
      const tmpScreenshot =
        body.screenshot === true
          ? NodePath.join(
              NodeOS.tmpdir(),
              `t3-cua-shot-${process.pid}-${NodeCrypto.randomUUID()}.png`,
            )
          : null;

      const execArgs = ["call", body.tool, encodeUnknownJson(body.args ?? {})];
      if (tmpScreenshot) {
        execArgs.push("--screenshot-out-file", tmpScreenshot);
      }

      const outcome = yield* Effect.tryPromise({
        try: async () => {
          try {
            const res = await execBinary(cuaBin, execArgs, timeoutMs);
            let screenshotBase64: string | null = null;
            if (tmpScreenshot && NodeFS.existsSync(tmpScreenshot)) {
              screenshotBase64 = NodeFS.readFileSync(tmpScreenshot).toString("base64");
            }
            return { res, screenshotBase64 };
          } finally {
            if (tmpScreenshot) {
              try {
                NodeFS.rmSync(tmpScreenshot, { force: true });
              } catch {
                // ignore
              }
            }
          }
        },
        catch: (cause) =>
          new RemoteControlRuntimeError({
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(Effect.result);

      if (outcome._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-error", tool: body.tool, message: String(outcome.failure) },
          { status: 502, headers: { "cache-control": "no-store" } },
        );
      }

      const { res, screenshotBase64 } = outcome.success;
      const parsed = tryParseJson(res.stdout);
      return HttpServerResponse.jsonUnsafe(
        {
          ok: res.exitCode === 0,
          tool: body.tool,
          exitCode: res.exitCode,
          hidIdleSeconds: idleSeconds,
          ...(parsed !== null ? { result: parsed } : { text: res.stdout.trim() }),
          ...(res.stderr.trim() ? { stderr: res.stderr.trim() } : {}),
          ...(screenshotBase64 ? { screenshotBase64, screenshotMimeType: "image/png" } : {}),
        },
        {
          status: res.exitCode === 0 ? 200 : 502,
          headers: { "cache-control": "no-store" },
        },
      );
    }),
  ).pipe(HttpMiddleware.decompression({ maxDecompressedSize: MAX_REMOTE_CONTROL_BODY_BYTES })),
);

const layerCuaScreenshotRoute = HttpRouter.add(
  "POST",
  REMOTE_CONTROL_CUA_SCREENSHOT_PATH,
  wrapAuthErrors(
    Effect.gen(function* () {
      const { request } = yield* authenticateTailnetOperateRoute();
      if (!isDirectRouteRequest(request)) {
        return forbiddenNonDirectResponse();
      }
      const rawJson = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
      const decoded = yield* decodeCuaScreenshotBody(rawJson).pipe(Effect.result);
      if (decoded._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "invalid-request", message: "Invalid CUA screenshot request body." },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      }
      const cuaBin = resolveCuaDriverBinary();
      if (!cuaBin) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-unavailable", message: "cua-driver binary not found on host." },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      const body = decoded.success;
      const tool = body.tool ?? "get_desktop_state";
      const timeoutMs = clampTimeoutMs(body.timeoutMs, DEFAULT_CUA_TIMEOUT_MS);
      const tmpScreenshot = NodePath.join(
        NodeOS.tmpdir(),
        `t3-cua-png-${process.pid}-${NodeCrypto.randomUUID()}.png`,
      );
      const screenshotArgsJson = encodeUnknownJson(body.args ?? {});
      const outcome = yield* Effect.tryPromise({
        try: async () => {
          try {
            const res = await execBinary(
              cuaBin,
              ["call", tool, screenshotArgsJson, "--screenshot-out-file", tmpScreenshot],
              timeoutMs,
            );
            if (res.exitCode !== 0 || !NodeFS.existsSync(tmpScreenshot)) {
              return {
                ok: false as const,
                detail: (res.stderr || res.stdout || `exit ${res.exitCode}`).trim(),
              };
            }
            const bytes = NodeFS.readFileSync(tmpScreenshot);
            return { ok: true as const, bytes };
          } finally {
            if (tmpScreenshot) {
              try {
                NodeFS.rmSync(tmpScreenshot, { force: true });
              } catch {
                // ignore
              }
            }
          }
        },
        catch: (cause) =>
          new RemoteControlRuntimeError({
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(Effect.result);

      if (outcome._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "cua-error", message: String(outcome.failure) },
          { status: 502, headers: { "cache-control": "no-store" } },
        );
      }
      if (!outcome.success.ok) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, code: "screenshot-failed", message: outcome.success.detail },
          { status: 502, headers: { "cache-control": "no-store" } },
        );
      }
      return HttpServerResponse.uint8Array(new Uint8Array(outcome.success.bytes), {
        status: 200,
        contentType: "image/png",
        headers: { "cache-control": "no-store" },
      });
    }),
  ).pipe(HttpMiddleware.decompression({ maxDecompressedSize: MAX_REMOTE_CONTROL_BODY_BYTES })),
);

const authorizeLoopbackOrOperateRoute = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!isDirectRouteRequest(request)) {
    return { allowed: false as const, response: forbiddenNonDirectResponse() };
  }
  const isTrustedLoopback =
    isDirectLoopbackRequest(request) &&
    hasLoopbackHostHeader(request) &&
    request.headers["origin"] === undefined &&
    request.headers["sec-fetch-site"] === undefined;
  if (!isTrustedLoopback) {
    yield* authenticateTailnetOperateRoute();
  }
  return { allowed: true as const };
});

// The service is a Context.Reference: read per request, it would resolve to its no-op default.
const layerDictationStatusRoute = Layer.unwrap(
  Effect.map(RemoteOpenService.RemoteOpenService, (remoteOpen) =>
    HttpRouter.add(
      "GET",
      REMOTE_CONTROL_DICTATION_STATUS_PATH,
      wrapAuthErrors(
        Effect.gen(function* () {
          const auth = yield* authorizeLoopbackOrOperateRoute();
          if (!auth.allowed) return auth.response;
          const snapshot = yield* remoteOpen.getDictationStatus;
          return HttpServerResponse.jsonUnsafe(
            {
              ok: true,
              ...snapshot,
            },
            { status: 200, headers: { "cache-control": "no-store" } },
          );
        }),
      ),
    ),
  ),
);

function focusedThreadExportDisabledResponse() {
  return HttpServerResponse.jsonUnsafe(
    { error: "Client view export is disabled" },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

const layerFocusedThreadRoute = Layer.unwrap(
  Effect.map(ClientViewExport.ClientViewExport, (clientViewExport) =>
    HttpRouter.add(
      "GET",
      REMOTE_CONTROL_FOCUSED_THREAD_PATH,
      wrapAuthErrors(
        Effect.gen(function* () {
          const auth = yield* authorizeLoopbackOrOperateRoute();
          if (!auth.allowed) return auth.response;
          if (!clientViewExport.enabled) return focusedThreadExportDisabledResponse();
          const snapshot = yield* clientViewExport.getFocusedThread;
          return HttpServerResponse.text(yield* encodeFocusedThreadSnapshot(snapshot), {
            status: 200,
            contentType: "application/json",
            headers: { "cache-control": "no-store" },
          });
        }),
      ),
    ),
  ),
);

const layerFocusedThreadEventsRoute = Layer.unwrap(
  Effect.map(ClientViewExport.ClientViewExport, (clientViewExport) =>
    HttpRouter.add(
      "GET",
      REMOTE_CONTROL_FOCUSED_THREAD_EVENTS_PATH,
      wrapAuthErrors(
        Effect.gen(function* () {
          const auth = yield* authorizeLoopbackOrOperateRoute();
          if (!auth.allowed) return auth.response;
          if (!clientViewExport.enabled) return focusedThreadExportDisabledResponse();
          return eventStreamResponse(
            clientViewExport.streamFocusedThread,
            encodeFocusedThreadSnapshot,
          );
        }),
      ),
    ),
  ),
);

export const layer = Layer.mergeAll(
  layerStatusRoute,
  layerDictationStatusRoute,
  layerFocusedThreadRoute,
  layerFocusedThreadEventsRoute,
  layerT3ControlRoute,
  layerCuaToolsRoute,
  layerCuaCallRoute,
  layerCuaScreenshotRoute,
);
