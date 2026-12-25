#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const PROTOCOL_VERSION = 1;
const DEFAULT_CUSTOM_STATE_DIR = NodePath.join(NodeOS.homedir(), ".t3-custom", "userdata");
const OFFICIAL_STATE_DIR = NodePath.join(NodeOS.homedir(), ".t3", "userdata");
const REQUEST_TIMEOUT_MS = 15_000;
const CUA_TIMEOUT_MS = 30_000;

function socketPathForTempDir(tempDir, stateHash, uid, maxPathBytes) {
  const socketName = `${stateHash}.sock`;
  let directory = NodePath.join(tempDir, `t3code-${uid}`);
  if (Buffer.byteLength(NodePath.join(directory, socketName), "utf8") > maxPathBytes) {
    directory = NodePath.join("/tmp", `t3code-${uid}`);
  }
  return NodePath.join(directory, socketName);
}

function resolveCandidateSocketPaths(stateDir) {
  const resolved = NodePath.resolve(stateDir);
  const stateHash = NodeCrypto.createHash("sha256").update(resolved).digest("hex").slice(0, 24);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone zero-dependency Node CLI script outside Effect
  const hostPlatform = NodeOS.platform();
  if (hostPlatform === "win32") {
    return [`\\\\.\\pipe\\t3code-app-${stateHash}`];
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : stateHash.slice(0, 12);
  const maxPathBytes = hostPlatform === "linux" ? 107 : 103;
  const candidates = new Set();

  // Prefer macOS LaunchServices DARWIN_USER_TEMP_DIR (which GUI apps use even when a shell overrides TMPDIR).
  if (hostPlatform === "darwin") {
    try {
      const darwinTmp = NodeChildProcess.execFileSync(
        "/usr/bin/getconf",
        ["DARWIN_USER_TEMP_DIR"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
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
  return [...candidates];
}

function resolveControlSocketPath(stateDir) {
  const candidates = resolveCandidateSocketPaths(stateDir);
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function resolveLocalCuaDriverBin() {
  const candidates = [
    process.env.T3CODE_CUA_DRIVER_BIN?.trim(),
    NodePath.join(NodeOS.homedir(), ".local", "bin", "cua-driver"),
    "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    "/opt/homebrew/bin/cua-driver",
    "/usr/local/bin/cua-driver",
  ].filter(Boolean);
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

function normalizeRemoteUrl(url) {
  const trimmed = String(url ?? "").trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, "");
  return `https://${trimmed.replace(/\/+$/, "")}`;
}

export async function sendRemoteHttpRequest(method, path, body, options = {}) {
  const baseUrl = normalizeRemoteUrl(options.url ?? process.env.T3_CONTROL_URL);
  if (!baseUrl) {
    throw new Error("Remote control requires --url <https://host:port> or T3_CONTROL_URL.");
  }
  const token = (options.token ?? process.env.T3_CONTROL_TOKEN ?? "").trim();
  if (!token) {
    throw new Error("Remote control requires --token <bearer-token> or T3_CONTROL_TOKEN.");
  }
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? CUA_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    };
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    if (options.rawBinary) {
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} from ${baseUrl}${path}: ${text}`);
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { ok: res.ok, status: res.status, text };
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

export function sendControlRequest(command, args = {}, options = {}) {
  const remoteUrl = normalizeRemoteUrl(options.url ?? process.env.T3_CONTROL_URL);
  if (remoteUrl) {
    return sendRemoteHttpRequest(
      "POST",
      "/api/remote-control/t3",
      {
        command,
        ...(Object.keys(args).length > 0 ? { args } : {}),
        ...(options.focusWindow === undefined ? {} : { focusWindow: options.focusWindow }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      },
      { ...options, url: remoteUrl },
    );
  }

  const stateDir =
    options.stateDir ??
    process.env.T3_CONTROL_STATE_DIR ??
    (options.official ? OFFICIAL_STATE_DIR : DEFAULT_CUSTOM_STATE_DIR);
  const socketPath = resolveControlSocketPath(stateDir);
  const requestId = NodeCrypto.randomUUID();
  const payload = {
    version: PROTOCOL_VERSION,
    requestId,
    type: "control",
    command,
    ...(Object.keys(args).length > 0 ? { args } : {}),
    ...(options.focusWindow === undefined ? {} : { focusWindow: options.focusWindow }),
  };

  return new Promise((resolve, reject) => {
    const socket = NodeNet.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (err, response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(response);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Timed out waiting for T3 Code response (${socketPath})`));
    }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);

    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      try {
        finish(null, JSON.parse(line));
      } catch (parseErr) {
        finish(new Error(`Invalid JSON from T3 Code: ${String(parseErr)}`));
      }
    });
    socket.on("error", (err) => {
      finish(
        new Error(
          `Could not connect to T3 Code control socket (${socketPath}): ${err.message}. Is T3 Code (Custom) running?`,
        ),
      );
    });
    socket.on("close", () => {
      if (!settled) {
        finish(new Error("T3 Code closed the control socket without replying."));
      }
    });
  });
}

function runLocalCuaCommand(sub, args) {
  const bin = resolveLocalCuaDriverBin();
  if (!bin) {
    throw new Error("cua-driver not found locally (expected ~/.local/bin/cua-driver).");
  }
  const exec = (cliArgs) => {
    const res = NodeChildProcess.spawnSync(bin, cliArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: CUA_TIMEOUT_MS,
    });
    if (res.error) throw res.error;
    return res;
  };

  if (sub === "status") {
    const status = exec(["status"]);
    const perms = exec(["permissions", "status", "--json"]);
    let permissions = perms.stdout.trim();
    try {
      permissions = JSON.parse(permissions);
    } catch {
      // keep raw string
    }
    return {
      ok: status.status === 0,
      binaryPath: bin,
      statusText: (status.stdout || status.stderr).trim(),
      permissions,
    };
  }
  if (sub === "tools") {
    const res = exec(["list-tools"]);
    return {
      ok: res.status === 0,
      tools: res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    };
  }
  if (sub === "call") {
    const cliArgs = ["call", args.tool, JSON.stringify(args.toolArgs ?? {})];
    if (args.screenshotPath) cliArgs.push("--screenshot-out-file", args.screenshotPath);
    const res = exec(cliArgs);
    let parsed = null;
    try {
      parsed = JSON.parse(res.stdout.trim());
    } catch {
      // raw text
    }
    return {
      ok: res.status === 0,
      tool: args.tool,
      exitCode: res.status ?? 1,
      ...(parsed !== null ? { result: parsed } : { text: res.stdout.trim() }),
      ...(res.stderr.trim() ? { stderr: res.stderr.trim() } : {}),
      ...(args.screenshotPath ? { screenshotPath: args.screenshotPath } : {}),
    };
  }
  if (sub === "screenshot") {
    const outPath = args.outPath;
    const res = exec([
      "call",
      args.tool ?? "get_desktop_state",
      JSON.stringify(args.toolArgs ?? {}),
      "--screenshot-out-file",
      outPath,
    ]);
    return {
      ok: res.status === 0 && NodeFS.existsSync(outPath),
      outPath,
      bytes: NodeFS.existsSync(outPath) ? NodeFS.statSync(outPath).size : 0,
      ...(res.stderr.trim() ? { stderr: res.stderr.trim() } : {}),
    };
  }
  throw new Error(`Unsupported CUA subcommand "${sub}".`);
}

function printHelp() {
  console.log(`t3-ctl — programmatic local & tailnet control CLI for T3 Code (Custom) + CUA

Usage:
  t3-ctl [global flags] <command> [args...]

Global flags:
  --url <baseUrl>        Target remote T3 Code over Tailscale HTTPS (or env T3_CONTROL_URL)
  --token <bearer>       Bearer token for remote control (or env T3_CONTROL_TOKEN)
  --json                 Print raw JSON response
  --focus                Raise/focus the T3 Code window
  --no-focus             Do not steal focus
  --state-dir <path>     Override stateDir (default: ~/.t3-custom/userdata)
  --official             Target official ~/.t3/userdata instead of custom

T3 Desktop commands:
  remote-status                          Show T3 control + CUA status & HID idle time
  focus                                  Focus T3 Code window
  status                                 Show active thread, route, settings, and thread counts
  threads [--active|--working|--waiting|--pinned|--settled|--all] [--query <q>] [--limit N]
  open <query-or-threadId>               Open a thread by fuzzy title/project match or ID
  thread next|prev [--working|--waiting|--active|--all]
  msg prev|next|top|bottom [count]       Jump messages (same as Cmd+Up / Cmd+Down)
  scroll up|down|top|bottom [amount]     Scroll active timeline
  thinking on|off|toggle                 Expand or collapse thinking traces by default
  tools on|off|toggle                    Expand or collapse tool calls by default
  height default|tall|full|cycle         Change activity scroll-box height
  go usage|quota|settings|chat-settings|providers|keybindings|prs|issues|new|home|back|forward
  panel sidebar|right|terminal           Toggle sidebar, right panel, or terminal
  latest [--chars N]                     Read latest assistant message in active thread
  send [--steer] "<text>"                Send (or steer) a message in active thread
  stop                                   Stop the active thread's running turn

CUA (cua-driver) commands (local or over Tailscale via --url):
  cua status                             Check cua-driver status, permissions, and HID idle time
  cua tools                              List all available cua-driver tools
  cua call <tool> [<json>] [--explicit] [--screenshot <out.png>]
  cua screenshot [out.png]               Capture host desktop PNG (default: /tmp/t3-cua-screenshot.png)
  cua display create [--width W] [--height H] [--name N] [--session S]
  cua display list
  cua display remove <display_id>
`);
}

function parseJsonArg(raw, label) {
  if (raw === undefined) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${label} must be a JSON object.`);
    }
    return parsed;
  } catch (err) {
    throw new Error(
      `Invalid JSON for ${label}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

function parseCli(argv) {
  let json = false;
  let focusWindow;
  let stateDir;
  let official = false;
  let url;
  let token;
  const rest = [];

  for (let i = 0; i < argv.length; i += 1) {
    const tokenArg = argv[i];
    if (tokenArg === "--json") json = true;
    else if (tokenArg === "--focus") focusWindow = true;
    else if (tokenArg === "--no-focus") focusWindow = false;
    else if (tokenArg === "--official") official = true;
    else if (tokenArg === "--state-dir" && argv[i + 1]) {
      stateDir = argv[i + 1];
      i += 1;
    } else if (tokenArg === "--url" && argv[i + 1]) {
      url = argv[i + 1];
      i += 1;
    } else if (tokenArg === "--token" && argv[i + 1]) {
      token = argv[i + 1];
      i += 1;
    } else if (tokenArg === "-h" || tokenArg === "--help") {
      return { help: true };
    } else {
      rest.push(tokenArg);
    }
  }

  const [cmd, ...args] = rest;
  if (!cmd) return { help: true };

  const options = { json, focusWindow, stateDir, official, url, token };

  if (cmd === "remote-status") {
    return { kind: "remote-status", options };
  }

  if (cmd === "cua") {
    const sub = (args[0] ?? "").toLowerCase();
    const restCua = args.slice(1);
    if (sub === "status") return { kind: "cua", sub: "status", args: {}, options };
    if (sub === "tools") return { kind: "cua", sub: "tools", args: {}, options };
    if (sub === "screenshot") {
      const outPath = restCua[0] ?? "/tmp/t3-cua-screenshot.png";
      return { kind: "cua", sub: "screenshot", args: { outPath }, options };
    }
    if (sub === "display") {
      const action = (restCua[0] ?? "list").toLowerCase();
      const toolArgs = { action };
      for (let i = 1; i < restCua.length; i += 1) {
        if (restCua[i] === "--width" && restCua[i + 1]) {
          toolArgs.width = Number(restCua[++i]);
        } else if (restCua[i] === "--height" && restCua[i + 1]) {
          toolArgs.height = Number(restCua[++i]);
        } else if (restCua[i] === "--name" && restCua[i + 1]) {
          toolArgs.name = restCua[++i];
        } else if (restCua[i] === "--session" && restCua[i + 1]) {
          toolArgs.session = restCua[++i];
        } else if (action === "remove" && /^\d+$/.test(restCua[i])) {
          toolArgs.display_id = Number(restCua[i]);
        }
      }
      return {
        kind: "cua",
        sub: "call",
        args: { tool: "agent_display", toolArgs, explicitUserRequest: false },
        options,
      };
    }
    if (sub === "call") {
      const tool = restCua[0];
      if (!tool) throw new Error("cua call requires <tool> [<json>].");
      let jsonStr;
      let explicitUserRequest = false;
      let screenshotPath = null;
      for (let i = 1; i < restCua.length; i += 1) {
        const a = restCua[i];
        if (a === "--explicit" || a === "--force") {
          explicitUserRequest = true;
        } else if (a === "--screenshot" && restCua[i + 1]) {
          screenshotPath = restCua[++i];
        } else if (!a.startsWith("--") && jsonStr === undefined) {
          jsonStr = a;
        }
      }
      return {
        kind: "cua",
        sub: "call",
        args: {
          tool,
          toolArgs: parseJsonArg(jsonStr, `cua call ${tool}`),
          explicitUserRequest,
          screenshotPath,
        },
        options,
      };
    }
    throw new Error(`Unknown cua subcommand "${sub}". Run t3-ctl --help for usage.`);
  }

  switch (cmd) {
    case "focus":
      return { kind: "t3", command: "focus", args: {}, options: { ...options, focusWindow: true } };
    case "status":
      return { kind: "t3", command: "status", args: {}, options };
    case "threads": {
      const payload = {};
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg === "--active") payload.filter = "active";
        else if (arg === "--working") payload.filter = "working";
        else if (arg === "--waiting") payload.filter = "waiting";
        else if (arg === "--pinned") payload.filter = "pinned";
        else if (arg === "--settled") payload.filter = "settled";
        else if (arg === "--all") payload.filter = "all";
        else if (arg === "--query" && args[i + 1]) {
          payload.query = args[i + 1];
          i += 1;
        } else if (arg === "--limit" && args[i + 1]) {
          payload.limit = Number(args[i + 1]);
          i += 1;
        } else if (!arg.startsWith("--") && !payload.query) {
          payload.query = args.slice(i).join(" ");
          break;
        }
      }
      return { kind: "t3", command: "list-threads", args: payload, options };
    }
    case "open": {
      const query = args.join(" ").trim();
      if (!query) throw new Error("open requires a thread title, project query, or threadId.");
      return { kind: "t3", command: "open-thread", args: { query }, options };
    }
    case "thread": {
      const sub = (args[0] ?? "").toLowerCase();
      const payload = {};
      if (sub === "next" || sub === "prev" || sub === "previous") {
        payload.direction = sub === "prev" ? "previous" : sub;
      } else if (/^\d+$/.test(sub)) {
        payload.index = Number(sub);
      } else {
        throw new Error(`Unknown thread subcommand "${sub}". Use next, prev, or a 1-based number.`);
      }
      for (const flag of args.slice(1)) {
        if (flag === "--working") payload.scope = "working";
        else if (flag === "--waiting") payload.scope = "waiting";
        else if (flag === "--active") payload.scope = "active";
        else if (flag === "--pinned") payload.scope = "pinned";
        else if (flag === "--all") payload.scope = "all";
      }
      return { kind: "t3", command: "open-thread", args: payload, options };
    }
    case "msg":
    case "message": {
      const direction = (args[0] ?? "previous").toLowerCase();
      const count = args[1] ? Number(args[1]) : undefined;
      return {
        kind: "t3",
        command: "navigate-message",
        args: { direction, ...(Number.isFinite(count) ? { count } : {}) },
        options,
      };
    }
    case "scroll": {
      const direction = (args[0] ?? "down").toLowerCase();
      const amount = args[1] ? Number(args[1]) : undefined;
      return {
        kind: "t3",
        command: "scroll",
        args: { direction, ...(Number.isFinite(amount) ? { amount } : {}) },
        options,
      };
    }
    case "thinking":
      return {
        kind: "t3",
        command: "set-thinking",
        args: { mode: (args[0] ?? "toggle").toLowerCase() },
        options,
      };
    case "tools":
      return {
        kind: "t3",
        command: "set-tools",
        args: { mode: (args[0] ?? "toggle").toLowerCase() },
        options,
      };
    case "height":
      return {
        kind: "t3",
        command: "set-scroll-height",
        args: { value: (args[0] ?? "cycle").toLowerCase() },
        options,
      };
    case "go":
    case "route":
      return {
        kind: "t3",
        command: "open-route",
        args: { route: (args[0] ?? "home").toLowerCase() },
        options,
      };
    case "panel":
      return {
        kind: "t3",
        command: "toggle-panel",
        args: { panel: (args[0] ?? "sidebar").toLowerCase() },
        options,
      };
    case "latest": {
      const payload = {};
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === "--chars" && args[i + 1]) {
          payload.maxChars = Number(args[i + 1]);
          i += 1;
        }
      }
      return { kind: "t3", command: "read-latest", args: payload, options };
    }
    case "send": {
      let mode = "auto";
      const parts = [];
      for (const arg of args) {
        if (arg === "--steer") mode = "steer";
        else parts.push(arg);
      }
      const text = parts.join(" ").trim();
      if (!text) throw new Error("send requires message text.");
      return { kind: "t3", command: "send-message", args: { text, mode }, options };
    }
    case "stop":
      return { kind: "t3", command: "stop-thread", args: {}, options };
    default:
      throw new Error(`Unknown command "${cmd}". Run t3-ctl --help for usage.`);
  }
}

async function main() {
  const parsed = parseCli(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    return;
  }

  const remoteUrl = normalizeRemoteUrl(parsed.options.url ?? process.env.T3_CONTROL_URL);

  if (parsed.kind === "remote-status") {
    const response = remoteUrl
      ? await sendRemoteHttpRequest("GET", "/api/remote-control/status", undefined, parsed.options)
      : {
          ok: true,
          mode: "local",
          t3Control: await sendControlRequest("status", {}, parsed.options).catch((err) => ({
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          })),
          cua: runLocalCuaCommand("status", {}),
        };
    console.log(JSON.stringify(response, null, 2));
    if (response?.ok === false) process.exitCode = 1;
    return;
  }

  if (parsed.kind === "cua") {
    let response;
    if (remoteUrl) {
      if (parsed.sub === "status") {
        const full = await sendRemoteHttpRequest(
          "GET",
          "/api/remote-control/status",
          undefined,
          parsed.options,
        );
        response = full?.cua ?? full;
      } else if (parsed.sub === "tools") {
        response = await sendRemoteHttpRequest(
          "GET",
          "/api/remote-control/cua/tools",
          undefined,
          parsed.options,
        );
      } else if (parsed.sub === "screenshot") {
        const bytes = await sendRemoteHttpRequest(
          "POST",
          "/api/remote-control/cua/screenshot",
          {},
          { ...parsed.options, rawBinary: true },
        );
        NodeFS.writeFileSync(parsed.args.outPath, bytes);
        response = { ok: true, outPath: parsed.args.outPath, bytes: bytes.length };
      } else if (parsed.sub === "call") {
        response = await sendRemoteHttpRequest(
          "POST",
          "/api/remote-control/cua/call",
          {
            tool: parsed.args.tool,
            args: parsed.args.toolArgs,
            explicitUserRequest: parsed.args.explicitUserRequest,
            ...(parsed.args.screenshotPath ? { screenshot: true } : {}),
          },
          parsed.options,
        );
        if (parsed.args.screenshotPath && typeof response?.screenshotBase64 === "string") {
          NodeFS.writeFileSync(
            parsed.args.screenshotPath,
            Buffer.from(response.screenshotBase64, "base64"),
          );
          response = {
            ...response,
            screenshotBase64: undefined,
            screenshotPath: parsed.args.screenshotPath,
          };
        }
      }
    } else {
      response = runLocalCuaCommand(parsed.sub, parsed.args);
    }
    console.log(JSON.stringify(response, null, 2));
    if (response?.ok === false) process.exitCode = 1;
    return;
  }

  const response = await sendControlRequest(parsed.command, parsed.args, parsed.options);
  if (parsed.options.json) {
    console.log(JSON.stringify(response, null, 2));
    if (!response.ok) process.exitCode = 1;
    return;
  }
  if (!response.ok) {
    console.error(`Error (${response.code}): ${response.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(response.summary);
  if (parsed.command === "list-threads" && Array.isArray(response.data?.threads)) {
    for (let i = 0; i < response.data.threads.length; i += 1) {
      const t = response.data.threads[i];
      const project = t.projectTitle ? `[${t.projectTitle}] ` : "";
      const pin = t.pinned ? "★ " : "";
      console.log(`  ${i + 1}. ${pin}${project}${t.title} (${t.status}) — ${t.threadId}`);
    }
  } else if (parsed.command === "read-latest" && typeof response.data?.text === "string") {
    console.log("");
    console.log(response.data.text);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      NodeFS.realpathSync(process.argv[1]) ===
      NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
    );
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
