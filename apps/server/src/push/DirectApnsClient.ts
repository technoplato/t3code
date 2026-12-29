// oxlint-disable effecttsgo/node-builtin-import effecttsgo/global-date effecttsgo/global-timers -- Direct APNs transport uses Node's built-in HTTP/2 and crypto modules.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp2 from "node:http2";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { DirectPushApsEnvironment } from "@t3tools/contracts/directPush";
import type { DirectLiveActivityAggregate } from "@t3tools/shared/agentAwareness";

const APNS_JWT_MAX_AGE_SECONDS = 45 * 60;
const APNS_REQUEST_TIMEOUT_MS = 10_000;
const APNS_LIVE_ACTIVITY_MAX_BYTES = 3_900;
const APNS_HOSTS: Record<DirectPushApsEnvironment, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

const APNS_LIVE_ACTIVITY_NAME = "AgentActivity";

export function directPushLiveActivityTopic(bundleId: string): string {
  return `${bundleId}.push-type.liveactivity`;
}

export interface DirectApnsConfig {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly source: string;
}

export interface DirectApnsSendResult {
  readonly ok: boolean;
  readonly status: number;
  readonly reason: string | null;
  readonly apnsId: string | null;
}

export type DirectApnsInterruptionLevel = "passive" | "active" | "time-sensitive";

export type DirectPushDeliveryKind =
  | "completion"
  | "approval"
  | "input"
  | "failure"
  | "open-thread"
  | "test";

export interface DirectPushDeliveryOptions {
  /** Non-blocking plan review alerts drop from time-sensitive to active. */
  readonly planReady?: boolean;
}

export interface DirectPushDelivery {
  readonly interruptionLevel: DirectApnsInterruptionLevel;
  readonly sound?: "default";
  readonly priority: "5" | "10";
}

/**
 * Maps a Direct APNs notification kind to its Three Ps (Permission · Preference · POURIGE)
 * iOS delivery profile. Completions are passive, silent, and priority 5 so they never
 * pierce Driving Focus or Do Not Disturb.
 */
export function resolveDirectPushDelivery(
  kind: DirectPushDeliveryKind,
  options?: DirectPushDeliveryOptions,
): DirectPushDelivery {
  switch (kind) {
    case "approval":
      return { interruptionLevel: "time-sensitive", sound: "default", priority: "10" };
    case "input":
      return options?.planReady === true
        ? { interruptionLevel: "active", sound: "default", priority: "10" }
        : { interruptionLevel: "time-sensitive", sound: "default", priority: "10" };
    case "failure":
    case "open-thread":
    case "test":
      return { interruptionLevel: "active", sound: "default", priority: "10" };
    case "completion":
      return { interruptionLevel: "passive", priority: "5" };
  }
}

export interface DirectApnsAlertInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly body: string;
  readonly badge: number;
  readonly deepLink: string;
  readonly collapseId: string;
  readonly delivery: DirectPushDelivery;
}

export interface DirectApnsClearInput {
  readonly environmentId: string;
  readonly threadId: string;
  readonly badge: number;
  readonly collapseId: string;
}

export interface DirectApnsLiveActivityUpdateInput {
  readonly timestampSeconds: number;
  readonly staleDateSeconds: number;
  readonly aggregate: DirectLiveActivityAggregate;
  readonly activityName?: string;
}

export interface DirectApnsLiveActivityEndInput {
  readonly timestampSeconds: number;
  readonly dismissalDateSeconds: number;
  readonly aggregate: DirectLiveActivityAggregate;
  readonly activityName?: string;
}

function expandHomePath(filePath: string): string {
  if (filePath.startsWith("~/")) {
    return NodePath.join(NodeOS.homedir(), filePath.slice(2));
  }
  return filePath;
}

/**
 * Deterministic 35-byte APNs `apns-collapse-id` (Apple caps this header at 64 bytes).
 */
export function directPushCollapseId(environmentId: string, threadId: string): string {
  const digest = NodeCrypto.createHash("sha256")
    .update(`${environmentId}:${threadId}`)
    .digest("hex")
    .slice(0, 32);
  return `t3:${digest}`;
}

export function buildDirectApnsAlertPayload(input: DirectApnsAlertInput): Record<string, unknown> {
  return {
    aps: {
      alert: {
        title: input.title,
        ...(input.subtitle && input.subtitle.trim().length > 0
          ? { subtitle: input.subtitle.trim() }
          : {}),
        body: input.body,
      },
      ...(input.delivery.sound !== undefined ? { sound: input.delivery.sound } : {}),
      badge: Math.max(0, Math.floor(input.badge)),
      "thread-id": `${input.environmentId}/${input.threadId}`,
      "interruption-level": input.delivery.interruptionLevel,
    },
    body: {
      kind: "agent_alert",
      environmentId: input.environmentId,
      threadId: input.threadId,
      deepLink: input.deepLink,
      collapseId: input.collapseId,
    },
  };
}

export function buildDirectApnsClearPayload(input: DirectApnsClearInput): Record<string, unknown> {
  return {
    aps: {
      "content-available": 1,
      badge: Math.max(0, Math.floor(input.badge)),
    },
    t3Action: "clear_thread_notifications",
    environmentId: input.environmentId,
    threadId: input.threadId,
    collapseId: input.collapseId,
    body: {
      kind: "clear_thread_notifications",
      environmentId: input.environmentId,
      threadId: input.threadId,
      collapseId: input.collapseId,
    },
  };
}

function serializeLiveActivityPropsForApns(
  aggregate: DirectLiveActivityAggregate,
  maxBytes = APNS_LIVE_ACTIVITY_MAX_BYTES,
): string {
  // Trim trailing rows if serialized payload would ever approach Apple's 4,096-byte Live Activity cap.
  for (let rowCount = aggregate.activities.length; rowCount >= 0; rowCount -= 1) {
    const candidate: DirectLiveActivityAggregate = {
      ...aggregate,
      activities: aggregate.activities.slice(0, rowCount),
    };
    const serialized = JSON.stringify(candidate);
    if (Buffer.byteLength(JSON.stringify({ props: serialized }), "utf8") <= maxBytes) {
      return serialized;
    }
  }
  return JSON.stringify({
    title: aggregate.title,
    subtitle: aggregate.subtitle,
    activeCount: aggregate.activeCount,
    updatedAt: aggregate.updatedAt,
    ...(aggregate.urlScheme ? { urlScheme: aggregate.urlScheme } : {}),
    activities: [],
  });
}

export function buildDirectApnsLiveActivityUpdatePayload(
  input: DirectApnsLiveActivityUpdateInput,
): Record<string, unknown> {
  return {
    aps: {
      timestamp: Math.floor(input.timestampSeconds),
      event: "update",
      "stale-date": Math.floor(input.staleDateSeconds),
      "content-state": {
        name: input.activityName ?? APNS_LIVE_ACTIVITY_NAME,
        props: serializeLiveActivityPropsForApns(input.aggregate),
      },
    },
  };
}

export function buildDirectApnsLiveActivityEndPayload(
  input: DirectApnsLiveActivityEndInput,
): Record<string, unknown> {
  return {
    aps: {
      timestamp: Math.floor(input.timestampSeconds),
      event: "end",
      "dismissal-date": Math.floor(input.dismissalDateSeconds),
      "content-state": {
        name: input.activityName ?? APNS_LIVE_ACTIVITY_NAME,
        props: serializeLiveActivityPropsForApns(input.aggregate),
      },
    },
  };
}

export function signDirectApnsJwt(input: {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly issuedAtUnixSeconds: number;
}): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: input.keyId })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({ iss: input.teamId, iat: Math.floor(input.issuedAtUnixSeconds) }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(signingInput), {
    key: input.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${signingInput}.${signature}`;
}

export function loadDirectApnsConfig(stateDir: string): DirectApnsConfig | null {
  const envTeamId = process.env.T3CODE_APNS_TEAM_ID?.trim();
  const envKeyId = process.env.T3CODE_APNS_KEY_ID?.trim();
  const envPrivateKey = process.env.T3CODE_APNS_PRIVATE_KEY?.trim();
  const envKeyPath = process.env.T3CODE_APNS_KEY_PATH?.trim();

  if (envTeamId && envKeyId && (envPrivateKey || envKeyPath)) {
    try {
      const privateKeyPem = envPrivateKey
        ? envPrivateKey.replaceAll("\\n", "\n")
        : NodeFS.readFileSync(expandHomePath(envKeyPath!), "utf8");
      return {
        teamId: envTeamId,
        keyId: envKeyId,
        privateKeyPem,
        source: envPrivateKey ? "env:T3CODE_APNS_PRIVATE_KEY" : `env:${envKeyPath}`,
      };
    } catch {
      return null;
    }
  }

  const candidates = [
    NodePath.join(NodePath.dirname(stateDir), "apns", "config.json"),
    NodePath.join(stateDir, "apns-config.json"),
  ];

  for (const candidate of candidates) {
    if (!NodeFS.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(candidate, "utf8")) as {
        readonly teamId?: unknown;
        readonly keyId?: unknown;
        readonly keyPath?: unknown;
        readonly privateKey?: unknown;
      };
      const teamId = typeof parsed.teamId === "string" ? parsed.teamId.trim() : "";
      const keyId = typeof parsed.keyId === "string" ? parsed.keyId.trim() : "";
      const keyPath = typeof parsed.keyPath === "string" ? parsed.keyPath.trim() : "";
      const privateKey = typeof parsed.privateKey === "string" ? parsed.privateKey.trim() : "";
      if (!teamId || !keyId || (!keyPath && !privateKey)) continue;
      const resolvedKeyPath = keyPath
        ? NodePath.isAbsolute(expandHomePath(keyPath))
          ? expandHomePath(keyPath)
          : NodePath.resolve(NodePath.dirname(candidate), keyPath)
        : "";
      const privateKeyPem = privateKey
        ? privateKey.replaceAll("\\n", "\n")
        : NodeFS.readFileSync(resolvedKeyPath, "utf8");
      return {
        teamId,
        keyId,
        privateKeyPem,
        source: candidate,
      };
    } catch {
      continue;
    }
  }

  return null;
}

export interface DirectApnsTransport {
  readonly send: (input: {
    readonly config: DirectApnsConfig;
    readonly apsEnvironment: DirectPushApsEnvironment;
    readonly bundleId: string;
    readonly apnsTopic?: string;
    readonly deviceToken: string;
    readonly pushType: "alert" | "background" | "liveactivity";
    readonly priority: "5" | "10";
    readonly collapseId?: string;
    readonly payload: Record<string, unknown>;
  }) => Promise<DirectApnsSendResult>;
}

function parseApnsReason(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = JSON.parse(trimmed) as { readonly reason?: unknown };
    return typeof parsed.reason === "string" && parsed.reason.trim().length > 0
      ? parsed.reason.trim()
      : trimmed;
  } catch {
    return trimmed;
  }
}

export function createNodeDirectApnsTransport(): DirectApnsTransport {
  let cachedJwt: {
    readonly cacheKey: string;
    readonly jwt: string;
    readonly issuedAtUnixSeconds: number;
  } | null = null;

  const getJwt = (config: DirectApnsConfig): string => {
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const cacheKey = `${config.teamId}:${config.keyId}`;
    if (
      cachedJwt !== null &&
      cachedJwt.cacheKey === cacheKey &&
      nowSeconds - cachedJwt.issuedAtUnixSeconds < APNS_JWT_MAX_AGE_SECONDS
    ) {
      return cachedJwt.jwt;
    }
    const jwt = signDirectApnsJwt({
      teamId: config.teamId,
      keyId: config.keyId,
      privateKeyPem: config.privateKeyPem,
      issuedAtUnixSeconds: nowSeconds,
    });
    cachedJwt = { cacheKey, jwt, issuedAtUnixSeconds: nowSeconds };
    return jwt;
  };

  return {
    send: async (input) => {
      const jwt = getJwt(input.config);
      const origin = APNS_HOSTS[input.apsEnvironment];
      const encodedPayload = JSON.stringify(input.payload);
      const headers: NodeHttp2.OutgoingHttpHeaders = {
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(input.deviceToken)}`,
        authorization: `bearer ${jwt}`,
        "apns-topic": input.apnsTopic ?? input.bundleId,
        "apns-push-type": input.pushType,
        "apns-priority": input.priority,
        ...(input.collapseId ? { "apns-collapse-id": input.collapseId } : {}),
        "content-type": "application/json",
      };

      return await new Promise<DirectApnsSendResult>((resolve) => {
        let settled = false;
        const finish = (result: DirectApnsSendResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            session.close();
          } catch {
            // ignore close error
          }
          resolve(result);
        };

        const session = NodeHttp2.connect(origin);
        const timer = setTimeout(() => {
          finish({ ok: false, status: 0, reason: "APNs request timed out", apnsId: null });
        }, APNS_REQUEST_TIMEOUT_MS);

        session.on("error", (error) => {
          finish({
            ok: false,
            status: 0,
            reason: error instanceof Error ? error.message : String(error),
            apnsId: null,
          });
        });

        const req = session.request(headers);
        let status = 0;
        let apnsId: string | null = null;
        let responseBody = "";

        req.on("response", (responseHeaders) => {
          const rawStatus = responseHeaders[":status"];
          status = typeof rawStatus === "number" ? rawStatus : Number(rawStatus ?? 0) || 0;
          const rawApnsId = responseHeaders["apns-id"];
          apnsId = typeof rawApnsId === "string" ? rawApnsId : null;
        });
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
          responseBody += chunk;
        });
        req.on("end", () => {
          finish({
            ok: status >= 200 && status < 300,
            status,
            reason: status >= 200 && status < 300 ? null : parseApnsReason(responseBody),
            apnsId,
          });
        });
        req.on("error", (error) => {
          finish({
            ok: false,
            status: 0,
            reason: error instanceof Error ? error.message : String(error),
            apnsId: null,
          });
        });
        req.end(encodedPayload);
      });
    },
  };
}
