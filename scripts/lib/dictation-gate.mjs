import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { sendControlRequest } from "../t3-control.mjs";

export const ACTIVE_DICTATION_FILE_NAME = "active-dictation.json";
export const CLIENT_VIEW_FILE_NAME = "client-view.json";
export const SERVER_RUNTIME_FILE_NAME = "server-runtime.json";
const INSTALLED_DEVICES_FILE_NAME = "installed-devices.json";
const DEFAULT_TANDEM_SPEECH_WINDOW_MS = 20_000;
const DEFAULT_HTTP_TIMEOUT_MS = 1_500;
const DEFAULT_CONTROL_TIMEOUT_MS = 2_500;
const DEFAULT_SSH_TIMEOUT_MS = 5_000;
const EVENTS_TAIL_MAX_BYTES = 64 * 1024;
const CLIENT_VIEW_FALLBACK_MAX_AGE_MS = 120_000;
const PS_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const PS_TIMEOUT_MS = 10_000;
// The server writes "desktop" to client-view.json for a client that reports "desktop-renderer".
const MAC_CLIENT_KINDS = new Set(["desktop", "desktop-renderer", "web"]);

export class DictationBusyError extends Error {
  constructor(gate, target = "") {
    const suffix = target ? ` (${target})` : "";
    super(`Dictation active${suffix}: ${gate?.reason ?? "active dictation detected"}`);
    this.name = "DictationBusyError";
    this.gate = gate;
    this.signal = gate?.signal ?? null;
    this.phase = gate?.phase ?? null;
  }
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function normalizeHostToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local\.?$/i, "")
    .replace(/\.ts\.net$/i, "");
}

function normalizeLookupToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function defaultTandemLiveDirs(homeDir = NodeOS.homedir()) {
  return [NodePath.join(homeDir, "Scribe", "live"), NodePath.join(homeDir, "Tandem", "live")];
}

function expectedTandemDeviceKinds(device) {
  if (device.id === "iphone" || device.role === "ios") {
    return new Set(["phone", "iphone"]);
  }
  if (device.id === "ipad" || device.role === "ipad") {
    return new Set(["tablet", "ipad"]);
  }
  if (device.id === "vision-pro" || device.role === "visionos" || device.platform === "visionos") {
    return new Set(["vision", "visionos", "vision-pro", "headset", "spatial"]);
  }
  if (
    device.platform === "macos" ||
    device.role === "macos-local" ||
    device.role === "macos-remote"
  ) {
    return new Set(["desktop", "mac", "macos"]);
  }
  return new Set();
}

function inferClientViewPlatform(clientView) {
  const client = clientView?.client ?? {};
  const os = String(client.os ?? "")
    .trim()
    .toLowerCase();
  const formFactor = String(client.formFactor ?? "")
    .trim()
    .toLowerCase();
  const deviceName = String(clientView?.deviceName ?? "")
    .trim()
    .toLowerCase();
  const deviceModel = String(client.deviceModel ?? "")
    .trim()
    .toLowerCase();

  if (
    os.includes("vision") ||
    deviceName.includes("vision") ||
    deviceModel.includes("vision") ||
    deviceModel.includes("reality")
  ) {
    return "visionos";
  }
  if (
    os.includes("ipados") ||
    formFactor === "tablet" ||
    deviceName.includes("ipad") ||
    deviceModel.includes("ipad")
  ) {
    return os.includes("android") ? "android" : "ipados";
  }
  if (
    os.includes("ios") ||
    formFactor === "phone" ||
    deviceName.includes("iphone") ||
    deviceModel.includes("iphone")
  ) {
    return "ios";
  }
  if (os.includes("mac") || os.includes("darwin") || formFactor === "desktop") {
    return "macos";
  }
  if (clientView?.clientKind === "web") return "web";
  return !os && MAC_CLIENT_KINDS.has(clientView?.clientKind) ? "macos" : "unknown";
}

function isSimulatorClientView(clientView) {
  const deviceName = String(clientView?.deviceName ?? "");
  const deviceModel = String(clientView?.client?.deviceModel ?? "");
  return /\bsimulator\b/i.test(deviceName) || /\bsimulator\b/i.test(deviceModel);
}

/**
 * Returns true if `<stateDir>/client-view.json` shows T3 focused on `device` with an unexpired lease.
 */
export function doesClientViewMatchDevice(
  clientView,
  device,
  { nowMs = Date.now(), localHostName = NodeOS.hostname(), installedDevices = [] } = {},
) {
  if (!clientView || typeof clientView !== "object") return false;
  if (clientView.state === "none") return false;
  if (isSimulatorClientView(clientView)) return false;

  const focused = clientView.focused !== false;
  if (!focused) return false;

  const leaseExpiresAtMs = Number(clientView.leaseExpiresAtMs);
  if (Number.isFinite(leaseExpiresAtMs)) {
    if (leaseExpiresAtMs <= nowMs) return false;
  } else {
    const capturedAtMs = Number(clientView.capturedAtMs);
    if (!Number.isFinite(capturedAtMs) || nowMs - capturedAtMs > CLIENT_VIEW_FALLBACK_MAX_AGE_MS) {
      return false;
    }
  }

  const platform = inferClientViewPlatform(clientView);
  const clientKind = String(clientView.clientKind ?? "");

  if (device.id === "iphone" || device.role === "ios") {
    return clientKind === "mobile" && platform === "ios";
  }
  if (device.id === "ipad" || device.role === "ipad") {
    return clientKind === "mobile" && platform === "ipados";
  }
  if (device.id === "vision-pro" || device.role === "visionos" || device.platform === "visionos") {
    return clientKind === "mobile" && platform === "visionos";
  }
  if (
    device.platform === "macos" ||
    device.role === "macos-local" ||
    device.role === "macos-remote"
  ) {
    if (!MAC_CLIENT_KINDS.has(clientKind)) return false;
    if (platform !== "macos" && platform !== "web") return false;

    const installed = Array.isArray(installedDevices)
      ? installedDevices.find((entry) => entry?.id === device.id)
      : null;
    const reportedName = String(clientView.deviceName ?? "").trim();
    if (reportedName.length > 0) {
      const normalizedReported = normalizeHostToken(reportedName);
      const hostCandidates = [
        ...(Array.isArray(installed?.hostnames) ? installed.hostnames : []),
        ...(Array.isArray(device.sshHosts) ? device.sshHosts : []),
        ...(device.role === "macos-local" ? [localHostName] : []),
      ].map(normalizeHostToken);
      if (hostCandidates.includes(normalizedReported)) {
        return true;
      }
      if (
        normalizeLookupToken(reportedName) === normalizeLookupToken(device.label) ||
        (installed?.label &&
          normalizeLookupToken(reportedName) === normalizeLookupToken(installed.label))
      ) {
        return true;
      }
    }

    if (device.role === "macos-local" && clientView.client?.connection === "local") {
      return true;
    }
    return false;
  }

  return false;
}

function readTailUtf8(filePath, maxBytes = EVENTS_TAIL_MAX_BYTES) {
  let fd = null;
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return "";
    const readSize = Math.min(stat.size, maxBytes);
    const startOffset = stat.size - readSize;
    fd = NodeFS.openSync(filePath, "r");
    const buffer = Buffer.alloc(readSize);
    const bytesRead = NodeFS.readSync(fd, buffer, 0, readSize, startOffset);
    let text = buffer.subarray(0, bytesRead).toString("utf8");
    if (startOffset > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline !== -1) {
        text = text.slice(firstNewline + 1);
      }
    }
    return text;
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        NodeFS.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * When the speech in a segment event ended. `atMs` is its start, so a long sentence that ended just
 * now would look old. `observedAtMs` can trail by minutes on a backfilled segment, so it only
 * stands in for a segment with no length yet.
 */
function segmentEndMs(event) {
  const parsedAt = typeof event.at === "string" ? Date.parse(event.at) : Number.NaN;
  const startMs = typeof event.atMs === "number" ? event.atMs : parsedAt;
  const observedAtMs = typeof event.observedAtMs === "number" ? event.observedAtMs : Number.NaN;
  if (!Number.isFinite(startMs)) return observedAtMs;
  if (typeof event.start === "number" && typeof event.end === "number") {
    return startMs + Math.max(0, event.end - event.start) * 1_000;
  }
  return Number.isFinite(observedAtMs) ? Math.max(startMs, observedAtMs) : startMs;
}

/**
 * Inspects live Tandem/Scribe recordings (`meta.json` + bounded tail of `events.jsonl`) for
 * Michael's speech (`his: true`) on `device`'s form factor within `tandemSpeechWindowMs`.
 */
function readRecentTandemSpeechForDevice(
  device,
  {
    nowMs = Date.now(),
    tandemLiveDirs = defaultTandemLiveDirs(),
    tandemSpeechWindowMs = DEFAULT_TANDEM_SPEECH_WINDOW_MS,
  } = {},
) {
  const expectedKinds = expectedTandemDeviceKinds(device);
  if (expectedKinds.size === 0) return null;

  const seenRecordingDirs = new Set();
  let newestMatch = null;

  for (const liveDir of tandemLiveDirs) {
    if (!liveDir || !NodeFS.existsSync(liveDir)) continue;
    let entries;
    try {
      entries = NodeFS.readdirSync(liveDir);
    } catch {
      continue;
    }

    for (const entryName of entries) {
      const fullPath = NodePath.join(liveDir, entryName);
      let resolvedPath = fullPath;
      try {
        resolvedPath = NodeFS.realpathSync(fullPath);
      } catch {
        continue;
      }
      if (seenRecordingDirs.has(resolvedPath)) continue;
      seenRecordingDirs.add(resolvedPath);

      const meta = readJsonFile(NodePath.join(resolvedPath, "meta.json"));
      if (!meta || typeof meta !== "object") continue;
      if (meta.state !== "live" || meta.closedAt != null) continue;

      const recordingDevice = String(meta.device ?? "")
        .trim()
        .toLowerCase();
      if (!expectedKinds.has(recordingDevice)) continue;

      const hisLabels = new Set();
      const hisIds = new Set();
      if (Array.isArray(meta.speakers)) {
        for (const speaker of meta.speakers) {
          if (speaker?.his !== true) continue;
          if (typeof speaker.label === "string" && speaker.label.length > 0) {
            hisLabels.add(speaker.label);
          }
          if (typeof speaker.id === "number" && Number.isFinite(speaker.id)) {
            hisIds.add(speaker.id);
          }
        }
      }

      const eventsPath = NodePath.join(resolvedPath, "events.jsonl");
      const tail = readTailUtf8(eventsPath);
      if (!tail) continue;

      const lines = tail.split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        const kind = String(event?.kind ?? "");
        if (!kind.startsWith("segment")) continue;

        const isHis =
          event.his === true ||
          (typeof event.speaker === "string" && hisLabels.has(event.speaker)) ||
          (typeof event.speakerId === "number" && hisIds.has(event.speakerId));
        if (!isHis) continue;

        const eventTimeMs = segmentEndMs(event);
        if (!Number.isFinite(eventTimeMs)) continue;

        const ageMs = nowMs - eventTimeMs;
        if (ageMs < -5_000 || ageMs > tandemSpeechWindowMs) continue;

        if (!newestMatch || eventTimeMs > newestMatch.eventTimeMs) {
          newestMatch = {
            recordingId: String(meta.id ?? entryName),
            recordingDevice,
            eventTimeMs,
            ageMs: Math.max(0, ageMs),
          };
        }
        break;
      }
    }
  }

  return newestMatch;
}

/**
 * Evaluates a server dictation presence snapshot (from HTTP or `<stateDir>/active-dictation.json`)
 * against `device`.
 */
function evaluateServerDictationSnapshot(
  snapshot,
  device,
  {
    source = "active-dictation.json",
    nowMs = Date.now(),
    checkPidAlive = defaultIsPidAlive,
    clientView = null,
    localHostName = NodeOS.hostname(),
    installedDevices = [],
  } = {},
) {
  if (!snapshot || typeof snapshot !== "object") return null;

  const serverPid = Number(snapshot.serverPid);
  const serverPidKnown = Number.isInteger(serverPid) && serverPid > 0;
  const serverAlive = source === "http" || !serverPidKnown ? true : checkPidAlive(serverPid);

  const devices = snapshot.devices && typeof snapshot.devices === "object" ? snapshot.devices : {};
  const directEntry = devices[device.id];
  if (
    directEntry &&
    directEntry.active === true &&
    Number.isFinite(Number(directEntry.leaseExpiresAtMs)) &&
    Number(directEntry.leaseExpiresAtMs) > nowMs &&
    serverAlive
  ) {
    const phase =
      typeof directEntry.phase === "string" && directEntry.phase ? directEntry.phase : "recording";
    return {
      busy: true,
      bypassed: false,
      signal: "server-presence",
      source,
      phase,
      clientId: typeof directEntry.clientId === "string" ? directEntry.clientId : null,
      reason: `active T3 dictation (${phase}) on ${device.id} via ${source}`,
    };
  }

  // Check unmatched `client:*` entries when `client-view.json` links that clientId to this device.
  const viewClientId =
    typeof clientView?.client?.clientId === "string" ? clientView.client.clientId : null;
  if (
    serverAlive &&
    viewClientId &&
    doesClientViewMatchDevice(clientView, device, { nowMs, localHostName, installedDevices })
  ) {
    const adHocEntry = devices[`client:${viewClientId}`];
    if (
      adHocEntry &&
      adHocEntry.active === true &&
      Number.isFinite(Number(adHocEntry.leaseExpiresAtMs)) &&
      Number(adHocEntry.leaseExpiresAtMs) > nowMs
    ) {
      const phase =
        typeof adHocEntry.phase === "string" && adHocEntry.phase ? adHocEntry.phase : "recording";
      return {
        busy: true,
        bypassed: false,
        signal: "server-presence",
        source,
        phase,
        clientId: viewClientId,
        reason: `active T3 dictation (${phase}) on ${device.id} via ${source}`,
      };
    }
  }

  const activeSpeechStreams = Number(snapshot.activeSpeechStreams ?? 0);
  if (serverAlive && Number.isFinite(activeSpeechStreams) && activeSpeechStreams > 0) {
    // Restarting M5 would interrupt every server-side speech stream in progress.
    if (device.id === "m5" || device.role === "macos-local") {
      return {
        busy: true,
        bypassed: false,
        signal: "server-speech-stream",
        source,
        phase: "transcribing",
        clientId: null,
        reason: `${activeSpeechStreams} active server speech stream(s) on M5 via ${source}`,
      };
    }

    // For a non-M5 target, if an active server speech stream isn't already attributed to a
    // different device and T3 is currently focused on this target device, protect it too.
    const attributedActiveDevices = Object.entries(devices).filter(
      ([key, entry]) =>
        key !== device.id &&
        entry?.active === true &&
        Number.isFinite(Number(entry.leaseExpiresAtMs)) &&
        Number(entry.leaseExpiresAtMs) > nowMs,
    );
    const hasUnattributedStream = activeSpeechStreams > attributedActiveDevices.length;
    if (
      hasUnattributedStream &&
      doesClientViewMatchDevice(clientView, device, { nowMs, localHostName, installedDevices })
    ) {
      return {
        busy: true,
        bypassed: false,
        signal: "server-speech-stream",
        source,
        phase: "transcribing",
        clientId: viewClientId,
        reason: `active server speech stream while T3 is focused on ${device.id} via ${source}`,
      };
    }
  }

  // Every client in the snapshot dictates against this M5 server, so its restart cuts them all off.
  if (serverAlive && (device.id === "m5" || device.role === "macos-local")) {
    const remote = Object.entries(devices).find(
      ([, entry]) => entry?.active === true && Number(entry.leaseExpiresAtMs) > nowMs,
    );
    if (remote) {
      const [deviceId, entry] = remote;
      const phase = typeof entry.phase === "string" && entry.phase ? entry.phase : "recording";
      return {
        busy: true,
        bypassed: false,
        signal: "server-presence",
        source,
        phase,
        clientId: typeof entry.clientId === "string" ? entry.clientId : null,
        reason: `active T3 dictation (${phase}) from ${deviceId} on this M5 server via ${source}`,
      };
    }
  }

  return null;
}

/**
 * Parses `ps -axo pid=,args=` output and `lsappinfo` frontmost-app output to detect
 * `t3-apple-speech` transcription helpers or macOS `DictationIM` while T3 is frontmost.
 */
export function parseMacDictationProcesses(
  psOutput,
  frontmostOutput,
  { bundleId = "com.technoplato.t3code", productName = "T3 Code (Custom)" } = {},
) {
  let appleSpeechActive = false;
  let dictationImRunning = false;

  for (const rawLine of String(psOutput ?? "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^\d+\s+(.+)$/);
    const command = match ? match[1] : line;
    if (/(?:^|\/)t3-apple-speech(?:\s|$)/.test(command)) {
      // Ignore quick availability probes (`t3-apple-speech available`).
      if (!/(?:^|\/)t3-apple-speech\s+available(?:\s|$)/.test(command)) {
        appleSpeechActive = true;
      }
    }
    if (/(?:^|\/)DictationIM(?:\s|$)/.test(command) || command.includes("DictationIM.app/")) {
      dictationImRunning = true;
    }
  }

  const frontText = String(frontmostOutput ?? "");
  const frontLower = frontText.toLowerCase();
  const t3Frontmost =
    (bundleId && frontLower.includes(bundleId.toLowerCase())) ||
    (productName && frontLower.includes(productName.toLowerCase())) ||
    frontLower.includes("com.technoplato.t3code");

  if (appleSpeechActive) {
    return {
      busy: true,
      signal: "mac-apple-speech",
      phase: "transcribing",
      reason: "t3-apple-speech transcription helper is actively running",
    };
  }
  if (dictationImRunning && t3Frontmost) {
    return {
      busy: true,
      signal: "mac-system-dictation",
      phase: "dictating",
      reason: "macOS DictationIM is active while T3 Code is frontmost",
    };
  }
  return null;
}

async function fetchLoopbackDictationStatus(stateDir, { fetchFn, timeoutMs, checkPidAlive }) {
  if (typeof fetchFn !== "function") return null;
  const runtime = readJsonFile(NodePath.join(stateDir, SERVER_RUNTIME_FILE_NAME));
  const pid = Number(runtime?.pid);
  if (Number.isInteger(pid) && pid > 0 && !checkPidAlive(pid)) {
    return null;
  }
  const port =
    typeof runtime?.port === "number" && Number.isInteger(runtime.port) && runtime.port > 0
      ? runtime.port
      : null;
  if (port === null) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchFn(`http://127.0.0.1:${port}/api/remote-control/dictation-status`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response?.ok) return null;
    const payload = await response.json();
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** `ps` output for this Mac, empty when it fails. Agents' arguments alone can pass 1 MiB. */
export function readLocalMacProcesses({ psBin = "/bin/ps" } = {}) {
  const result = NodeChildProcess.spawnSync(psBin, ["-axo", "pid=,args="], {
    encoding: "utf8",
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER_BYTES,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error || result.status !== 0) {
    console.warn(
      `[dictation-gate] Could not list local processes (${result.error?.message ?? `exit ${result.status}`}).`,
    );
    return "";
  }
  return result.stdout ?? "";
}

function defaultReadLocalFrontmostApp() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone zero-dependency Node CLI script outside Effect
  if (NodeOS.platform() !== "darwin") return "";
  const front = NodeChildProcess.spawnSync("/usr/bin/lsappinfo", ["front"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  const asn = (front.stdout ?? "").trim();
  if (front.status !== 0 || !asn) return "";
  const info = NodeChildProcess.spawnSync(
    "/usr/bin/lsappinfo",
    ["info", "-only", "bundleid,name", asn],
    { encoding: "utf8", timeout: 2_000 },
  );
  return info.status === 0 ? (info.stdout ?? "") : "";
}

function buildRemoteMacDictationProbeScript(productName, bundleId) {
  const nodeProbe = [
    'const crypto=require("node:crypto"),fs=require("node:fs"),net=require("node:net"),os=require("node:os"),path=require("node:path"),cp=require("node:child_process");',
    'const stateDir=path.join(os.homedir(),".t3-custom","userdata");',
    'const hash=crypto.createHash("sha256").update(path.resolve(stateDir)).digest("hex").slice(0,24);',
    "const uid=process.getuid();",
    "const dirs=[];",
    'try{const d=cp.execFileSync("/usr/bin/getconf",["DARWIN_USER_TEMP_DIR"],{encoding:"utf8"}).trim();if(d)dirs.push(d);}catch{}',
    'dirs.push(os.tmpdir(),"/tmp");',
    "let sock=null;",
    'for(const d of dirs){const p=path.join(d,"t3code-"+uid,hash+".sock");if(fs.existsSync(p)){sock=p;break;}}',
    'if(!sock){process.stdout.write("{}");process.exit(0);}',
    'const s=net.createConnection(sock);let buf="";',
    "const done=(o)=>{try{s.destroy();}catch{}process.stdout.write(JSON.stringify(o));process.exit(0);};",
    "setTimeout(()=>done({}),2000);",
    's.setEncoding("utf8");',
    's.on("connect",()=>s.write(JSON.stringify({version:1,requestId:crypto.randomUUID(),type:"control",command:"status"})+"\\n"));',
    's.on("data",(c)=>{buf+=c;const i=buf.indexOf("\\n");if(i!==-1){try{done(JSON.parse(buf.slice(0,i)));}catch{done({});}}});',
    's.on("error",()=>done({}));',
  ].join("");
  const b64Node = Buffer.from(nodeProbe, "utf8").toString("base64");
  const escapedProduct = String(productName).replaceAll("'", "'\\''");
  const escapedBundle = String(bundleId).replaceAll("'", "'\\''");
  return `set -u
PS_OUT="$(LC_ALL=C /bin/ps -axo pid=,args= 2>/dev/null || true)"
APPLE_SPEECH=0
DICTATION_IM=0
if printf '%s\n' "$PS_OUT" | /usr/bin/grep -E '(^|/)t3-apple-speech([[:space:]]|$)' | /usr/bin/grep -Evq '(^|/)t3-apple-speech[[:space:]]+available([[:space:]]|$)'; then
  APPLE_SPEECH=1
fi
if printf '%s\n' "$PS_OUT" | /usr/bin/grep -Eq '(^|/)DictationIM([[:space:]]|$)|DictationIM\\.app/'; then
  DICTATION_IM=1
fi
FRONT_ASN="$(/usr/bin/lsappinfo front 2>/dev/null || true)"
FRONT_INFO=""
if [ -n "$FRONT_ASN" ]; then
  FRONT_INFO="$(/usr/bin/lsappinfo info -only bundleid,name "$FRONT_ASN" 2>/dev/null || true)"
fi
T3_FRONT=0
if printf '%s' "$FRONT_INFO" | /usr/bin/grep -Fqi '${escapedBundle}' || printf '%s' "$FRONT_INFO" | /usr/bin/grep -Fqi '${escapedProduct}'; then
  T3_FRONT=1
fi
CTRL_JSON="{}"
NODE_BIN=""
for cand in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi
done
if [ -n "$NODE_BIN" ]; then
  CTRL_JSON="$(printf '%s' '${b64Node}' | /usr/bin/base64 -D | "$NODE_BIN" - 2>/dev/null)" || CTRL_JSON=""
fi
[ -n "$CTRL_JSON" ] || CTRL_JSON='{}'
printf '{"appleSpeech":%s,"dictationIm":%s,"t3Front":%s,"control":%s}\n' "$APPLE_SPEECH" "$DICTATION_IM" "$T3_FRONT" "$CTRL_JSON"`;
}

function defaultProbeRemoteMac({ sshHost, productName, bundleId, timeoutMs }) {
  const script = buildRemoteMacDictationProbeScript(productName, bundleId);
  const encoded = Buffer.from(script, "utf8").toString("base64");
  const remoteCmd = `SCRIPT="$(printf '%s' '${encoded}' | /usr/bin/base64 -D)" && /bin/sh -c "$SCRIPT"`;
  const result = NodeChildProcess.spawnSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=4", sshHost, remoteCmd],
    { encoding: "utf8", timeout: timeoutMs },
  );
  if (result.status !== 0 || !result.stdout) return null;
  const lines = result.stdout.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Checks server dictation presence, focused client-view + Tandem speech, and Mac-specific
 * control/speech/DictationIM signals before installing or restarting `device`.
 */
export async function checkDeviceDictationGate({
  device,
  stateDir,
  sshHost = null,
  forceWhileDictating = false,
  nowMs = Date.now(),
  tandemLiveDirs = defaultTandemLiveDirs(),
  tandemSpeechWindowMs = DEFAULT_TANDEM_SPEECH_WINDOW_MS,
  httpTimeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
  controlTimeoutMs = DEFAULT_CONTROL_TIMEOUT_MS,
  sshTimeoutMs = DEFAULT_SSH_TIMEOUT_MS,
  skipHostProcessProbes = false,
  deps = {},
}) {
  if (forceWhileDictating === true) {
    return {
      busy: false,
      bypassed: true,
      signal: null,
      source: null,
      phase: null,
      clientId: null,
      reason: "bypassed (--force-while-dictating)",
    };
  }

  const checkPidAlive = deps.checkPidAlive ?? defaultIsPidAlive;
  const fetchFn = deps.fetchFn === undefined ? globalThis.fetch : deps.fetchFn;
  const queryControl = deps.queryControl ?? sendControlRequest;
  const localHostName = deps.localHostName ?? NodeOS.hostname();

  const installedManifest = stateDir
    ? readJsonFile(NodePath.join(stateDir, INSTALLED_DEVICES_FILE_NAME))
    : null;
  const installedDevices = Array.isArray(installedManifest?.devices)
    ? installedManifest.devices
    : [];
  const clientView = stateDir ? readJsonFile(NodePath.join(stateDir, CLIENT_VIEW_FILE_NAME)) : null;

  // Signal 1 (Primary): loopback HTTP dictation-status + atomic active-dictation.json on disk.
  if (stateDir) {
    const httpSnapshot = await fetchLoopbackDictationStatus(stateDir, {
      fetchFn,
      timeoutMs: httpTimeoutMs,
      checkPidAlive,
    });
    if (httpSnapshot) {
      const hit = evaluateServerDictationSnapshot(httpSnapshot, device, {
        source: "http",
        nowMs,
        checkPidAlive,
        clientView,
        localHostName,
        installedDevices,
      });
      if (hit) return hit;
    }

    const diskSnapshot = readJsonFile(NodePath.join(stateDir, ACTIVE_DICTATION_FILE_NAME));
    if (diskSnapshot) {
      const hit = evaluateServerDictationSnapshot(diskSnapshot, device, {
        source: ACTIVE_DICTATION_FILE_NAME,
        nowMs,
        checkPidAlive,
        clientView,
        localHostName,
        installedDevices,
      });
      if (hit) return hit;
    }
  }

  // Signal 2 (Secondary): T3 focused on target device in client-view.json + recent Tandem speech.
  if (
    clientView &&
    doesClientViewMatchDevice(clientView, device, { nowMs, localHostName, installedDevices })
  ) {
    const speech = readRecentTandemSpeechForDevice(device, {
      nowMs,
      tandemLiveDirs,
      tandemSpeechWindowMs,
    });
    if (speech) {
      const ageSec = Math.round(speech.ageMs / 1_000);
      return {
        busy: true,
        bypassed: false,
        signal: "client-view-tandem-speech",
        source: "client-view+tandem",
        phase: "dictating",
        clientId:
          typeof clientView.client?.clientId === "string" ? clientView.client.clientId : null,
        reason: `T3 focused on ${device.id} and Michael spoke in Tandem (${speech.recordingDevice}, ${ageSec}s ago)`,
      };
    }
  }

  // Signal 3 (Mac-specific): local or remote t3-control status + t3-apple-speech + frontmost DictationIM.
  const productName = device.productName || "T3 Code (Custom)";
  const bundleId = device.bundleId || "com.technoplato.t3code";

  if (device.role === "macos-local") {
    if (stateDir && typeof queryControl === "function") {
      try {
        const status = await queryControl(
          "status",
          {},
          {
            stateDir,
            focusWindow: false,
            timeoutMs: controlTimeoutMs,
          },
        );
        if (
          status?.ok === true &&
          (status.data?.dictationActive === true || status.data?.dictation?.active === true)
        ) {
          const phase =
            typeof status.data?.dictation?.phase === "string" && status.data.dictation.phase
              ? status.data.dictation.phase
              : "recording";
          return {
            busy: true,
            bypassed: false,
            signal: "desktop-control-status",
            source: "t3-control",
            phase,
            clientId: null,
            reason: `T3 desktop control reports active dictation (${phase}) on ${device.id}`,
          };
        }
      } catch {
        // Control socket unavailable (app not running or unreachable); continue to process checks.
      }
    }

    if (!skipHostProcessProbes) {
      const psOutput = deps.readLocalMacProcesses
        ? deps.readLocalMacProcesses()
        : readLocalMacProcesses();
      const frontmostOutput = deps.readLocalFrontmostApp
        ? deps.readLocalFrontmostApp()
        : defaultReadLocalFrontmostApp();
      const procHit = parseMacDictationProcesses(psOutput, frontmostOutput, {
        bundleId,
        productName,
      });
      if (procHit) {
        return {
          busy: true,
          bypassed: false,
          signal: procHit.signal,
          source: "local-macos",
          phase: procHit.phase,
          clientId: null,
          reason: `${procHit.reason} on ${device.id}`,
        };
      }
    }
  } else if (device.role === "macos-remote" && sshHost) {
    const remoteProbe = deps.probeRemoteMac
      ? await deps.probeRemoteMac({ sshHost, productName, bundleId, timeoutMs: sshTimeoutMs })
      : defaultProbeRemoteMac({ sshHost, productName, bundleId, timeoutMs: sshTimeoutMs });

    if (remoteProbe && typeof remoteProbe === "object") {
      const ctrl = remoteProbe.control;
      if (
        ctrl?.ok === true &&
        (ctrl.data?.dictationActive === true || ctrl.data?.dictation?.active === true)
      ) {
        const phase =
          typeof ctrl.data?.dictation?.phase === "string" && ctrl.data.dictation.phase
            ? ctrl.data.dictation.phase
            : "recording";
        return {
          busy: true,
          bypassed: false,
          signal: "desktop-control-status",
          source: `ssh:${sshHost}`,
          phase,
          clientId: null,
          reason: `T3 desktop control reports active dictation (${phase}) on ${device.id} (${sshHost})`,
        };
      }
      if (remoteProbe.appleSpeech === 1 || remoteProbe.appleSpeech === true) {
        return {
          busy: true,
          bypassed: false,
          signal: "mac-apple-speech",
          source: `ssh:${sshHost}`,
          phase: "transcribing",
          clientId: null,
          reason: `t3-apple-speech transcription helper is actively running on ${device.id} (${sshHost})`,
        };
      }
      if (
        (remoteProbe.dictationIm === 1 || remoteProbe.dictationIm === true) &&
        (remoteProbe.t3Front === 1 || remoteProbe.t3Front === true)
      ) {
        return {
          busy: true,
          bypassed: false,
          signal: "mac-system-dictation",
          source: `ssh:${sshHost}`,
          phase: "dictating",
          clientId: null,
          reason: `macOS DictationIM is active while T3 Code is frontmost on ${device.id} (${sshHost})`,
        };
      }
    }
  }

  return {
    busy: false,
    bypassed: false,
    signal: null,
    source: null,
    phase: null,
    clientId: null,
    reason: "clear",
  };
}
