import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import {
  replaceLiteralRedacted,
  stripEntityMaskMarkers,
} from "../../packages/shared/src/entityEmojiMask.ts";
import type { ThreadShareArtInput } from "../../packages/shared/src/threadShareArt.ts";
import { deterministicShareEntityId } from "../../packages/shared/src/threadShareRedact.ts";
import {
  clearSessionCookieHeader,
  createSessionCookieHeader,
  readSessionCookie,
  verifyCloudflareAccessRequest,
  type ViewerSession,
} from "./cfAccess.ts";
import {
  DEFAULT_LISTEN_HOST,
  DEFAULT_LISTEN_PORT,
  loadThreadsShareConfig,
  threadsShareArtDir,
} from "./config.ts";
import { renderAndCacheOgPng, SelfHostedInstantClient } from "./instantDb.ts";
import { handleInstantRuntimeHttpProxy, handleInstantRuntimeWsUpgrade } from "./instantProxy.ts";
import {
  renderIndexHtml,
  renderOgHtml,
  renderRevokedHtml,
  renderViewerHtml,
  type IndexSharePreview,
  type OgCardRow,
} from "./pages.ts";

const startedAt = Date.now();
const cfg = loadThreadsShareConfig();
const instant = new SelfHostedInstantClient(cfg);

interface ShareRecord {
  readonly id: string;
  readonly threadId: string;
  readonly envId: string;
  readonly slug: string;
  readonly projectName?: string | null;
  readonly modelLabel?: string | null;
  readonly title: string;
  readonly summary: string;
  readonly visibility: "public" | "cloudflare_users" | "private";
  readonly scope: string;
  readonly anchorMessageId?: string | null;
  readonly mode: "snapshot" | "live";
  readonly liveUntil?: number | null;
  readonly expiresAt?: number | null;
  readonly allowComments: boolean;
  readonly teaserOnly: boolean;
  readonly chaptersJson: string;
  readonly highlightsJson: string;
  readonly dnaTicksJson: string;
  readonly statsJson: string;
  readonly issueNumber: number;
  readonly revokedAt?: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly messages?: ReadonlyArray<{
    readonly id: string;
    readonly sourceMessageId: string;
    readonly ord: number;
    readonly role: string;
    readonly kind: string;
    readonly body: string;
    readonly model?: string | null;
    readonly createdAt: number;
    readonly durationMs?: number | null;
  }>;
  readonly reactions?: ReadonlyArray<{
    readonly id: string;
    readonly key: string;
    readonly messageId: string;
    readonly emoji: string;
    readonly authorEmail: string;
    readonly createdAt: number;
  }>;
  readonly comments?: ReadonlyArray<{
    readonly id: string;
    readonly messageId: string;
    readonly body: string;
    readonly authorEmail: string;
    readonly authorName?: string | null;
    readonly kind: string;
    readonly status: string;
    readonly createdAt: number;
  }>;
  readonly grants?: ReadonlyArray<{ readonly id: string; readonly email: string }>;
}

/** Active SSE listeners keyed by threadId for live updates, instant revoke, and watching presence. */
interface StreamSubscriber {
  readonly res: NodeHttp.ServerResponse;
  readonly session: ViewerSession | null;
  lastDigest: string;
}

const subscribersByThread = new Map<string, Set<StreamSubscriber>>();

function viewerCount(threadId: string): number {
  return subscribersByThread.get(threadId)?.size ?? 0;
}

function broadcastPresence(threadId: string): void {
  const subs = subscribersByThread.get(threadId);
  if (!subs || subs.size === 0) return;
  const payload = `event: presence\ndata: ${JSON.stringify({ watching: subs.size })}\n\n`;
  for (const sub of subs) {
    try {
      sub.res.write(payload);
    } catch {
      // cleaned up on close
    }
  }
}

function isBotUserAgent(req: NodeHttp.IncomingMessage): boolean {
  const ua = String(req.headers["user-agent"] || "").toLowerCase();
  return /bot|crawler|spider|slackbot|discordbot|twitterbot|facebookexternalhit|imessage|applebot|whatsapp|telegrambot|curl|wget/i.test(
    ua,
  );
}

function isHttpsRequest(req: NodeHttp.IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  return proto === "https" || cfg.publicOrigin.startsWith("https://");
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sendJson(
  res: NodeHttp.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function sendHtml(
  res: NodeHttp.ServerResponse,
  status: number,
  html: string,
  nonce?: string,
): void {
  const csp = nonce
    ? `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss: ws:; base-uri 'none'; frame-ancestors 'none'`
    : `default-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'`;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": csp,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(html);
}

async function readJsonBody<T>(
  req: NodeHttp.IncomingMessage,
  limitBytes = 64 * 1024,
): Promise<T | null> {
  const chunks: Array<Buffer> = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) return null;
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** Resolves verified viewer identity from session cookie OR live verified Cloudflare Access JWT. */
async function resolveViewerSession(req: NodeHttp.IncomingMessage): Promise<ViewerSession | null> {
  const cookieSession = readSessionCookie(req, cfg);
  if (cookieSession) return cookieSession;

  const cf = await verifyCloudflareAccessRequest(req, cfg);
  if (!cf) return null;
  const minted = await instant.mintUserRefreshToken(cf.email);
  return {
    email: cf.email,
    isOwner: cf.email === cfg.ownerEmail,
    instantToken: minted.refreshToken,
    exp: cf.exp,
  };
}

/**
 * Loads a share through InstantDB's REAL permission rules (`as-email` or `as-guest`).
 * Never exposes `envId` to non-owners and never returns revoked/expired shares.
 */
async function loadAuthorizedSharePayload(
  threadId: string,
  session: ViewerSession | null,
): Promise<{
  readonly status: 200 | 401 | 403 | 404 | 410;
  readonly payload: Record<string, unknown>;
}> {
  const identity = session?.email ? { email: session.email } : { asGuest: true };
  const sessionInfo = {
    authenticated: Boolean(session?.email),
    email: session?.email ?? null,
    isOwner: Boolean(session?.isOwner),
  };

  // Query through InstantDB's own CEL permission rules for this identity!
  const result = await instant.query<{ shares?: ReadonlyArray<ShareRecord> }>(
    {
      shares: {
        $: { where: { threadId } },
        messages: {},
        reactions: {},
        comments: {},
      },
    },
    identity,
  );

  const share = result.shares?.[0];
  if (share) {
    if (share.revokedAt || (share.expiresAt && share.expiresAt <= Date.now())) {
      return {
        status: 410,
        payload: { error: "This shared link has expired or been revoked.", session: sessionInfo },
      };
    }
    const shareMaskOptions = {
      salt: `${cfg.adminToken}:${share.threadId}`,
      scope: `share:${share.threadId}`,
      includeSharePlaceholders: true,
      rotateDaily: share.mode === "live",
      markRedacted: true,
    } as const;
    const sanitizeDisplay = (value: string) => replaceLiteralRedacted(value, shareMaskOptions);

    const safeShare = {
      id: share.id,
      threadId: share.threadId,
      // Owner-only: NEVER leak envId to non-owners (Fable 5.2 gotcha #11)
      ...(session?.isOwner ? { envId: share.envId } : {}),
      slug: share.slug,
      projectName: share.projectName ?? null,
      modelLabel: share.modelLabel ?? null,
      title: sanitizeDisplay(share.title),
      summary: sanitizeDisplay(share.summary),
      visibility: share.visibility,
      scope: share.scope,
      anchorMessageId: share.anchorMessageId ?? null,
      mode: share.mode,
      liveUntil: share.liveUntil ?? null,
      allowComments: share.allowComments,
      issueNumber: share.issueNumber,
      chapters: safeJsonParse(share.chaptersJson, []),
      highlights: safeJsonParse(share.highlightsJson, []),
      stats: safeJsonParse(share.statsJson, {}),
      updatedAt: share.updatedAt,
    };

    return {
      status: 200,
      payload: {
        session: sessionInfo,
        watching: Math.max(1, viewerCount(threadId)),
        share: safeShare,
        messages: [...(share.messages ?? [])]
          .sort((a, b) => a.ord - b.ord)
          .map((message) => ({
            ...message,
            body: sanitizeDisplay(message.body),
          })),
        reactions: share.reactions ?? [],
        comments: [...(share.comments ?? [])].sort((a, b) => a.createdAt - b.createdAt),
      },
    };
  }

  // Not readable by this identity: check admin metadata ONLY to distinguish 404 vs 401/403 vs 410!
  const adminCheck = await instant.query<{
    shares?: ReadonlyArray<{ readonly visibility: string; readonly revokedAt?: number | null }>;
    ogCards?: ReadonlyArray<{ readonly revokedAt?: number | null }>;
  }>(
    {
      shares: { $: { where: { threadId } } },
      ogCards: { $: { where: { threadId } } },
    },
    { admin: true },
  );

  const adminShare = adminCheck.shares?.[0];
  if (!adminShare) {
    const hadRevokedCard = adminCheck.ogCards?.some((c) => Boolean(c.revokedAt));
    return hadRevokedCard
      ? { status: 410, payload: { error: "This share was revoked.", session: sessionInfo } }
      : { status: 404, payload: { error: "This thread is not shared.", session: sessionInfo } };
  }
  if (adminShare.revokedAt) {
    return { status: 410, payload: { error: "This share was revoked.", session: sessionInfo } };
  }
  if (!session?.email) {
    return {
      status: 401,
      payload: {
        title: "Cloudflare Access Required",
        error:
          adminShare.visibility === "cloudflare_users"
            ? "This thread is shared with specific Cloudflare Access users. Sign in to verify your email."
            : "This thread is private to its owner.",
        session: sessionInfo,
      },
    };
  }
  return {
    status: 403,
    payload: {
      title: "Access Not Granted",
      error: `Signed in as ${session.email}, which is not on this thread's allowlist.`,
      session: sessionInfo,
    },
  };
}

/** Polls InstantDB every 2.5s ONLY for threads that currently have live SSE viewers connected. */
setInterval(async () => {
  for (const [threadId, subs] of subscribersByThread.entries()) {
    if (subs.size === 0) {
      subscribersByThread.delete(threadId);
      continue;
    }
    for (const sub of subs) {
      try {
        const res = await loadAuthorizedSharePayload(threadId, sub.session);
        if (res.status !== 200) {
          sub.res.write(`event: revoked\ndata: {}\n\n`);
          sub.res.end();
          subs.delete(sub);
          continue;
        }
        const digest = NodeCrypto.createHash("sha1")
          .update(
            JSON.stringify({
              updatedAt: (res.payload.share as { updatedAt?: number }).updatedAt,
              m: (res.payload.messages as ReadonlyArray<unknown>).length,
              r: (res.payload.reactions as ReadonlyArray<unknown>).length,
              c: (res.payload.comments as ReadonlyArray<unknown>).length,
            }),
          )
          .digest("hex");
        if (digest !== sub.lastDigest) {
          sub.lastDigest = digest;
          sub.res.write(`event: update\ndata: ${JSON.stringify(res.payload)}\n\n`);
        }
      } catch {
        // transient InstantDB hiccup; keep stream alive
      }
    }
  }
}, 2500).unref();

async function loadOgCardBySlug(slug: string): Promise<OgCardRow | null> {
  const result = await instant.query<{ ogCards?: ReadonlyArray<OgCardRow> }>(
    { ogCards: { $: { where: { slug } } } },
    { admin: true },
  );
  return result.ogCards?.[0] ?? null;
}

async function loadOgCardByThread(
  threadId: string,
  messageId: string | null,
): Promise<OgCardRow | null> {
  const result = await instant.query<{ ogCards?: ReadonlyArray<OgCardRow> }>(
    { ogCards: { $: { where: { threadId } } } },
    { admin: true },
  );
  const cards = (result.ogCards ?? []).filter((c) => !c.revokedAt);
  if (messageId) {
    const exact = cards.find((c) => c.messageId === messageId);
    if (exact) return exact;
  }
  return cards.find((c) => !c.messageId) ?? cards[0] ?? null;
}

const server = NodeHttp.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;

    // 1. Health endpoint
    if (pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        instantAppId: cfg.appId,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      });
      return;
    }

    // 2. Strictly app-ID-locked InstantDB runtime HTTP proxy (NO /admin, NO /dash, NO other apps)
    if (pathname.startsWith("/_instant/")) {
      await handleInstantRuntimeHttpProxy(req, res, pathname.slice("/_instant".length), cfg);
      return;
    }

    // 3. Cloudflare Access identity exchange gate (/auth/cf?next=...)
    if (pathname === "/auth/cf") {
      const nextParam = url.searchParams.get("next") || "/";
      const safeNext = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";
      const verified = await verifyCloudflareAccessRequest(req, cfg);
      if (!verified) {
        sendHtml(
          res,
          401,
          `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cloudflare Access</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:#0f1012;color:#f4f2ee;font-family:-apple-system,sans-serif}.box{max-width:460px;padding:28px;border-radius:16px;border:1px solid #2b2f38;background:#17191d;text-align:center}a{color:#ff5e4d}</style></head><body><main class="box"><h1>Cloudflare Access Sign-In</h1><p>No verified Cloudflare Access JWT was attached to this request. Once Cloudflare Access is enabled on <code>/auth/cf</code>, Cloudflare will authenticate your email automatically and redirect you right back.</p><p><a href="${safeNext}">Return to thread</a></p></main></body></html>`,
        );
        return;
      }
      const minted = await instant.mintUserRefreshToken(verified.email);
      const session: ViewerSession = {
        email: verified.email,
        isOwner: verified.email === cfg.ownerEmail,
        instantToken: minted.refreshToken,
        exp: Math.min(verified.exp, Math.floor(Date.now() / 1000) + 12 * 60 * 60),
      };
      res.writeHead(302, {
        location: safeNext,
        "set-cookie": createSessionCookieHeader(session, cfg, isHttpsRequest(req)),
        "cache-control": "no-store",
      });
      res.end();
      return;
    }

    if (pathname === "/auth/logout") {
      res.writeHead(302, {
        location: "/",
        "set-cookie": clearSessionCookieHeader(isHttpsRequest(req)),
        "cache-control": "no-store",
      });
      res.end();
      return;
    }

    // 4. Always-public OG art image: GET /og/<slug>/art.<hash>.png or /og/<slug>/art.png
    const artMatch = /^\/og\/([A-Za-z0-9_-]+)\/art(?:\.([a-f0-9]+))?\.png$/.exec(pathname);
    if (artMatch) {
      const slug = artMatch[1]!;
      const card = await loadOgCardBySlug(slug);
      if (!card || card.revokedAt) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const artDir = threadsShareArtDir();
      const cachedPath = NodePath.join(
        artDir,
        `${slug.replace(/[^A-Za-z0-9_-]/g, "")}.${card.artHash}.png`,
      );
      let pngPath = cachedPath;
      if (!NodeFS.existsSync(pngPath)) {
        const spec = safeJsonParse<Partial<ThreadShareArtInput>>(card.artSpecJson, {});
        const rendered = await renderAndCacheOgPng({
          site: new URL(cfg.publicOrigin).host,
          slug: card.slug,
          issueNumber: card.issueNumber,
          title: stripEntityMaskMarkers(card.title),
          dek: stripEntityMaskMarkers(card.dek),
          pullQuote: card.pullQuote ? stripEntityMaskMarkers(card.pullQuote) : null,
          kind: (card.kind as ThreadShareArtInput["kind"]) || "essay",
          palette: (card.palette as ThreadShareArtInput["palette"]) || "riso-cream",
          motif: (card.motif as ThreadShareArtInput["motif"]) || "grid-study",
          nodes: spec.nodes ?? [],
          projectName: card.projectName ?? null,
          modelLabel: card.modelLabel ?? null,
          stats: safeJsonParse(card.statsJson, { turns: 1, messages: 1 }),
          dnaTicks: safeJsonParse(card.dnaTicksJson, []),
          teaserOnly: card.teaserOnly,
          visibility: spec.visibility ?? (card.teaserOnly ? "cloudflare_users" : "public"),
          isLive: Boolean(spec.isLive),
        });
        pngPath = rendered.pngPath;
      }
      const pngBytes = NodeFS.readFileSync(pngPath);
      const isImmutable = Boolean(artMatch[2] && artMatch[2] === card.artHash);
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(pngBytes.length),
        "cache-control": isImmutable
          ? "public, max-age=31536000, immutable"
          : "public, max-age=300",
        "x-content-type-options": "nosniff",
      });
      res.end(pngBytes);
      return;
    }

    // 5. Always-public OG share page: GET /og/<slug>
    const ogMatch = /^\/og\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
    if (ogMatch) {
      const slug = ogMatch[1]!;
      const card = await loadOgCardBySlug(slug);
      if (!card) {
        sendHtml(res, 404, renderRevokedHtml());
        return;
      }
      if (card.revokedAt) {
        sendHtml(res, 410, renderRevokedHtml());
        return;
      }
      const stay = url.searchParams.get("stay") === "1";
      const { html, nonce } = renderOgHtml({
        card,
        publicOrigin: cfg.publicOrigin,
        stay,
        maskSalt: cfg.sessionSecret,
      });
      sendHtml(res, 200, html, nonce);
      return;
    }

    // 6. Thread & message deep-link viewer: GET /t3/<threadId> or /t3/<threadId>/<messageId>
    const t3Match = /^\/t3\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
    if (t3Match) {
      const threadId = decodeURIComponent(t3Match[1]!);
      const anchorMessageId = t3Match[2]
        ? decodeURIComponent(t3Match[2])
        : url.searchParams.get("messageId");
      const ogCard = await loadOgCardByThread(threadId, anchorMessageId);
      const { html, nonce } = renderViewerHtml({
        threadId,
        anchorMessageId,
        publicOrigin: cfg.publicOrigin,
        instantAppId: cfg.appId,
        ogCard,
        maskSalt: cfg.sessionSecret,
      });
      sendHtml(res, 200, html, nonce);
      return;
    }

    // 7. Share JSON API & live SSE stream + reactions / anchored comments / read cursors
    const apiShareMatch = /^\/api\/share\/([^/]+)(?:\/(stream|react|comment|cursor))?$/.exec(
      pathname,
    );
    if (apiShareMatch) {
      const threadId = decodeURIComponent(apiShareMatch[1]!);
      const action = apiShareMatch[2];
      const session = await resolveViewerSession(req);

      if (!action && req.method === "GET") {
        const result = await loadAuthorizedSharePayload(threadId, session);
        sendJson(res, result.status, result.payload);
        return;
      }

      if (action === "stream" && req.method === "GET") {
        const initial = await loadAuthorizedSharePayload(threadId, session);
        if (initial.status !== 200) {
          sendJson(res, initial.status, initial.payload);
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        const digest = NodeCrypto.createHash("sha1")
          .update(
            JSON.stringify({
              updatedAt: (initial.payload.share as { updatedAt?: number }).updatedAt,
              m: (initial.payload.messages as ReadonlyArray<unknown>).length,
              r: (initial.payload.reactions as ReadonlyArray<unknown>).length,
              c: (initial.payload.comments as ReadonlyArray<unknown>).length,
            }),
          )
          .digest("hex");
        const sub: StreamSubscriber = { res, session, lastDigest: digest };
        let subs = subscribersByThread.get(threadId);
        if (!subs) {
          subs = new Set();
          subscribersByThread.set(threadId, subs);
        }
        subs.add(sub);
        broadcastPresence(threadId);

        const keepAlive = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            // handled on close
          }
        }, 20_000);

        req.on("close", () => {
          clearInterval(keepAlive);
          subs?.delete(sub);
          broadcastPresence(threadId);
        });
        return;
      }

      if (action === "react" && req.method === "POST") {
        if (!session?.email) {
          sendJson(res, 401, { error: "Cloudflare Access sign-in required" });
          return;
        }
        const authCheck = await loadAuthorizedSharePayload(threadId, session);
        if (authCheck.status !== 200) {
          sendJson(res, authCheck.status, authCheck.payload);
          return;
        }
        const share = authCheck.payload.share as { id: string; allowComments: boolean };
        if (!share.allowComments) {
          sendJson(res, 403, { error: "Reactions are disabled on this share" });
          return;
        }
        const body = await readJsonBody<{ messageId?: string; emoji?: string }>(req);
        const messageId = body?.messageId?.trim();
        const emoji = body?.emoji?.trim();
        if (!messageId || !emoji || emoji.length > 8) {
          sendJson(res, 400, { error: "Invalid reaction" });
          return;
        }
        const key = `${share.id}:${messageId}:${emoji}:${session.email}`;
        const existing = await instant.query<{ reactions?: ReadonlyArray<{ id: string }> }>(
          { reactions: { $: { where: { key } } } },
          { admin: true },
        );
        if (existing.reactions?.[0]) {
          await instant.transact([["delete", "reactions", existing.reactions[0].id]], {
            admin: true,
          });
          sendJson(res, 200, { toggled: "removed" });
        } else {
          const rid = deterministicShareEntityId(`reaction:${key}`);
          await instant.transact(
            [
              [
                "update",
                "reactions",
                rid,
                { key, messageId, emoji, authorEmail: session.email, createdAt: Date.now() },
              ],
              ["link", "reactions", rid, { share: share.id }],
            ],
            { admin: true },
          );
          sendJson(res, 200, { toggled: "added" });
        }
        return;
      }

      if (action === "comment" && req.method === "POST") {
        if (!session?.email) {
          sendJson(res, 401, { error: "Cloudflare Access sign-in required" });
          return;
        }
        const authCheck = await loadAuthorizedSharePayload(threadId, session);
        if (authCheck.status !== 200) {
          sendJson(res, authCheck.status, authCheck.payload);
          return;
        }
        const share = authCheck.payload.share as { id: string; allowComments: boolean };
        if (!share.allowComments) {
          sendJson(res, 403, { error: "Comments are disabled on this share" });
          return;
        }
        const body = await readJsonBody<{ messageId?: string; body?: string; kind?: string }>(req);
        const messageId = body?.messageId?.trim();
        const text = body?.body?.trim().slice(0, 1200);
        if (!messageId || !text) {
          sendJson(res, 400, { error: "Message and body are required" });
          return;
        }
        const cid = NodeCrypto.randomUUID();
        const authorName = session.email.split("@")[0] || session.email;
        await instant.transact(
          [
            [
              "update",
              "comments",
              cid,
              {
                messageId,
                body: text,
                authorEmail: session.email,
                authorName,
                kind: body?.kind === "ask_agent" ? "ask_agent" : "note",
                status: "open",
                createdAt: Date.now(),
              },
            ],
            ["link", "comments", cid, { share: share.id }],
          ],
          { admin: true },
        );
        sendJson(res, 200, { id: cid });
        return;
      }

      if (action === "cursor" && req.method === "POST") {
        if (!session?.email || isBotUserAgent(req)) {
          sendJson(res, 204, {});
          return;
        }
        const authCheck = await loadAuthorizedSharePayload(threadId, session);
        if (authCheck.status !== 200) {
          sendJson(res, authCheck.status, authCheck.payload);
          return;
        }
        const share = authCheck.payload.share as { id: string };
        const body = await readJsonBody<{ lastOrd?: number; lastMessageId?: string }>(req);
        const lastOrd = Number(body?.lastOrd || 0);
        if (!Number.isFinite(lastOrd) || lastOrd <= 0) {
          sendJson(res, 400, { error: "Invalid cursor" });
          return;
        }
        const key = `${share.id}:${session.email}`;
        const cid = deterministicShareEntityId(`cursor:${key}`);
        await instant.transact(
          [
            [
              "update",
              "cursors",
              cid,
              {
                key,
                email: session.email,
                lastOrd,
                ...(body?.lastMessageId ? { lastMessageId: body.lastMessageId } : {}),
                seenAt: Date.now(),
              },
            ],
            ["link", "cursors", cid, { share: share.id }],
          ],
          { admin: true },
        );
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // 8. Index page: GET /
    if (pathname === "/" || pathname === "") {
      const session = await resolveViewerSession(req);
      const identity = session?.email ? { email: session.email } : { asGuest: true };
      const sharesRes = await instant.query<{ shares?: ReadonlyArray<ShareRecord> }>(
        { shares: {} },
        identity,
      );
      const cardsRes = await instant.query<{ ogCards?: ReadonlyArray<OgCardRow> }>(
        { ogCards: {} },
        { admin: true },
      );
      const cardBySlug = new Map((cardsRes.ogCards ?? []).map((c) => [c.slug, c]));
      const now = Date.now();
      const previews: Array<IndexSharePreview> = [...(sharesRes.shares ?? [])]
        .filter((s) => !s.revokedAt && (!s.expiresAt || s.expiresAt > now))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => {
          const card = cardBySlug.get(s.slug);
          return {
            slug: s.slug,
            threadId: s.threadId,
            messageId: s.anchorMessageId ?? null,
            title: card && !card.teaserOnly ? card.title : s.title,
            dek: card && !card.teaserOnly ? card.dek : s.summary,
            artHash: card?.artHash ?? "default",
            issueNumber: s.issueNumber,
            projectName: s.projectName ?? null,
            visibility: s.visibility,
            isLive: s.mode === "live" && (!s.liveUntil || s.liveUntil > now),
            updatedAt: s.updatedAt,
          };
        });
      sendHtml(
        res,
        200,
        renderIndexHtml({
          cards: previews,
          email: session?.email ?? null,
          isOwner: Boolean(session?.isOwner),
          publicOrigin: cfg.publicOrigin,
          maskSalt: cfg.sessionSecret,
        }),
      );
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[threads-share] request error:", msg);
    if (!res.headersSent) {
      sendJson(res, 500, { error: "Internal server error" });
    }
  }
});

server.on("upgrade", (req, socket, head) => {
  handleInstantRuntimeWsUpgrade(req, socket, head, cfg);
});

server.listen(DEFAULT_LISTEN_PORT, DEFAULT_LISTEN_HOST, () => {
  console.log(
    `[threads-share] listening on http://${DEFAULT_LISTEN_HOST}:${DEFAULT_LISTEN_PORT} (InstantDB app ${cfg.appId})`,
  );
});
