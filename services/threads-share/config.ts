import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface ThreadsShareInstantConfig {
  /** Where shared threads are served, such as https://threads.example.com. */
  readonly publicOrigin: string;
  readonly apiUrl: string;
  readonly appId: string;
  readonly adminToken: string;
  readonly ownerEmail: string;
  readonly sessionSecret: string;
  readonly cfTeamDomain: string;
  readonly cfAccessAud?: string;
}

export const DEFAULT_LISTEN_HOST = process.env.T3_THREADS_SHARE_HOST || "127.0.0.1";
export const DEFAULT_LISTEN_PORT = Number(process.env.T3_THREADS_SHARE_PORT || "5340");

export function threadsShareStateDir(): string {
  return (
    process.env.T3_THREADS_SHARE_STATE_DIR ||
    NodePath.join(NodeOS.homedir(), ".t3-custom", "threads-share")
  );
}

export function threadsShareArtDir(): string {
  const dir = NodePath.join(threadsShareStateDir(), "art");
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function loadThreadsShareConfig(): ThreadsShareInstantConfig {
  const configPath = NodePath.join(threadsShareStateDir(), "instant.json");
  if (!NodeFS.existsSync(configPath)) {
    throw new Error(`Missing InstantDB config at ${configPath}`);
  }
  const parsed = JSON.parse(
    NodeFS.readFileSync(configPath, "utf8"),
  ) as Partial<ThreadsShareInstantConfig>;
  if (!parsed.apiUrl || !parsed.appId || !parsed.adminToken) {
    throw new Error(`Incomplete InstantDB config at ${configPath}`);
  }
  const publicOrigin = process.env.T3_THREADS_SHARE_ORIGIN || parsed.publicOrigin;
  if (!publicOrigin || !URL.canParse(publicOrigin)) {
    throw new Error(`Set publicOrigin in ${configPath}, or T3_THREADS_SHARE_ORIGIN`);
  }

  let sessionSecret = parsed.sessionSecret;
  if (!sessionSecret) {
    sessionSecret = NodeCrypto.randomBytes(32).toString("base64url");
    const updated = { ...parsed, sessionSecret };
    NodeFS.writeFileSync(`${configPath}.tmp`, `${JSON.stringify(updated, null, 2)}\n`, {
      mode: 0o600,
    });
    NodeFS.chmodSync(`${configPath}.tmp`, 0o600);
    NodeFS.renameSync(`${configPath}.tmp`, configPath);
  }

  return {
    publicOrigin: publicOrigin.replace(/\/+$/, ""),
    apiUrl: parsed.apiUrl.replace(/\/+$/, ""),
    appId: parsed.appId,
    adminToken: parsed.adminToken,
    ownerEmail: (parsed.ownerEmail || "halfjew22@gmail.com").toLowerCase(),
    sessionSecret,
    cfTeamDomain: parsed.cfTeamDomain || "chimaeramedia.cloudflareaccess.com",
    ...(parsed.cfAccessAud ? { cfAccessAud: parsed.cfAccessAud } : {}),
  };
}

export function resvgBinaryPath(): string {
  for (const candidate of [
    process.env.RESVG_BIN,
    "/opt/homebrew/bin/resvg",
    "/usr/local/bin/resvg",
  ]) {
    if (candidate && NodeFS.existsSync(candidate)) return candidate;
  }
  return "resvg";
}

export function resvgFontArgs(): ReadonlyArray<string> {
  const candidates = [
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Supplemental/Georgia.ttf",
    "/System/Library/Fonts/Supplemental/Georgia Italic.ttf",
    "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
  ];
  const existing = candidates.filter((file) => NodeFS.existsSync(file));
  if (existing.length === 0) return [];
  const args: Array<string> = ["--skip-system-fonts"];
  for (const fontFile of existing) {
    args.push("--use-font-file", fontFile);
  }
  return args;
}
