import * as NodeCrypto from "node:crypto";

import {
  ENTITY_EMOJI_MASK_CSS,
  renderMarkedEntityMasksInEscapedHtml,
  replaceLiteralRedacted,
  stripEntityMaskMarkers,
  TANDEM_MASK_PALETTE_V1,
} from "../../packages/shared/src/entityEmojiMask.ts";

function sanitizeShareHtmlText(value: string, scope: string, maskSalt?: string): string {
  return replaceLiteralRedacted(value, {
    scope,
    salt: maskSalt,
    includeSharePlaceholders: true,
    rotateDaily: false,
    markRedacted: true,
  });
}

export interface OgCardRow {
  readonly id: string;
  readonly slug: string;
  readonly shareId: string;
  readonly threadId: string;
  readonly messageId?: string | null;
  readonly title: string;
  readonly dek: string;
  readonly pullQuote?: string | null;
  readonly kind: string;
  readonly palette: string;
  readonly motif: string;
  readonly artHash: string;
  readonly artSpecJson: string;
  readonly statsJson: string;
  readonly dnaTicksJson: string;
  readonly projectName?: string | null;
  readonly modelLabel?: string | null;
  readonly issueNumber: number;
  readonly teaserOnly: boolean;
  readonly revokedAt?: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface IndexSharePreview {
  readonly slug: string;
  readonly threadId: string;
  readonly messageId?: string | null;
  readonly title: string;
  readonly dek: string;
  readonly artHash: string;
  readonly issueNumber: number;
  readonly projectName?: string | null;
  readonly visibility: string;
  readonly isLive: boolean;
  readonly updatedAt: number;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function renderOgHtml(input: {
  readonly card: OgCardRow;
  readonly publicOrigin: string;
  readonly stay: boolean;
  readonly maskSalt?: string | undefined;
}): { readonly html: string; readonly nonce: string } {
  const nonce = NodeCrypto.randomBytes(16).toString("base64");
  const { card, publicOrigin, stay, maskSalt } = input;
  const ogUrl = `${publicOrigin}/og/${encodeURIComponent(card.slug)}`;
  const artUrl = `${publicOrigin}/og/${encodeURIComponent(card.slug)}/art.${encodeURIComponent(card.artHash)}.png`;
  const targetPath = card.messageId
    ? `/t3/${encodeURIComponent(card.threadId)}/${encodeURIComponent(card.messageId)}`
    : `/t3/${encodeURIComponent(card.threadId)}`;
  const targetUrl = `${publicOrigin}${targetPath}`;

  const ogTitleMarked = card.teaserOnly
    ? card.projectName
      ? `${card.projectName} · Private Thread (No. ${String(card.issueNumber).padStart(3, "0")})`
      : `Shared T3 Thread (No. ${String(card.issueNumber).padStart(3, "0")})`
    : sanitizeShareHtmlText(card.title, `og:${card.slug}`, maskSalt);
  const ogDescMarked = card.teaserOnly
    ? `Protected T3 Code thread hosted on ${new URL(publicOrigin).host}.`
    : sanitizeShareHtmlText(card.dek, `og:${card.slug}`, maskSalt);
  const safePullQuoteMarked = card.pullQuote
    ? sanitizeShareHtmlText(card.pullQuote, `og:${card.slug}`, maskSalt)
    : null;
  const ogTitle = stripEntityMaskMarkers(ogTitleMarked);
  const ogDesc = stripEntityMaskMarkers(ogDescMarked);
  const issueLabel = `NO. ${String(card.issueNumber).padStart(3, "0")}`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(ogTitle)}</title>
  <meta name="robots" content="noindex, nofollow" />
  <meta name="description" content="${escapeHtml(ogDesc)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="T3 Shared Threads" />
  <meta property="og:url" content="${escapeHtml(ogUrl)}" />
  <meta property="og:title" content="${escapeHtml(ogTitle)}" />
  <meta property="og:description" content="${escapeHtml(ogDesc)}" />
  <meta property="og:image" content="${escapeHtml(artUrl)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(ogTitle)}" />
  <meta name="twitter:description" content="${escapeHtml(ogDesc)}" />
  <meta name="twitter:image" content="${escapeHtml(artUrl)}" />
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0f1012;
      --card: #17191d;
      --ink: #f4f2ee;
      --muted: #9da3ad;
      --border: #2a2e36;
      --accent: #ff5e4d;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f4f0e8;
        --card: #fbf9f4;
        --ink: #171614;
        --muted: #625c52;
        --border: #ddd5c6;
        --accent: #d94126;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
    }
    .shell {
      width: min(760px, 100%);
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 18px;
      overflow: hidden;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.25);
    }
    .art {
      display: block;
      width: 100%;
      aspect-ratio: 1200 / 630;
      object-fit: cover;
      border-bottom: 1px solid var(--border);
    }
    .body { padding: 24px 28px 28px; }
    .meta {
      display: flex;
      align-items: center;
      gap: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      letter-spacing: 0.08em;
      color: var(--muted);
      margin-bottom: 12px;
    }
    .pill {
      background: var(--ink);
      color: var(--bg);
      padding: 3px 8px;
      border-radius: 5px;
      font-weight: 700;
    }
    h1 {
      margin: 0 0 10px;
      font-size: clamp(22px, 3.2vw, 30px);
      line-height: 1.18;
      letter-spacing: -0.02em;
    }
    p.dek {
      margin: 0 0 18px;
      color: var(--muted);
      font-size: 15px;
      line-height: 1.5;
    }
    blockquote {
      margin: 0 0 20px;
      padding: 12px 16px;
      border-left: 3px solid var(--accent);
      background: rgba(127, 127, 127, 0.08);
      border-radius: 0 8px 8px 0;
      font-family: Georgia, serif;
      font-style: italic;
      line-height: 1.45;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 11px 18px;
      border-radius: 10px;
      text-decoration: none;
      font-weight: 600;
      font-size: 14px;
      background: var(--ink);
      color: var(--bg);
    }
    .btn.secondary {
      background: transparent;
      color: var(--muted);
      border: 1px solid var(--border);
    }
    .hint {
      font-size: 12px;
      color: var(--muted);
      margin-left: auto;
    }
    :root { --surface: var(--card); }
    ${ENTITY_EMOJI_MASK_CSS}
  </style>
</head>
<body>
  <main class="shell">
    <img class="art" src="${escapeHtml(artUrl)}" alt="${escapeHtml(ogTitle)}" width="1200" height="630" />
    <div class="body">
      <div class="meta">
        <span class="pill">${escapeHtml(issueLabel)}</span>
        ${card.projectName ? `<span>${escapeHtml(card.projectName.toUpperCase())}</span>` : ""}
        ${card.messageId ? `<span>MESSAGE ANCHOR</span>` : `<span>THREAD</span>`}
      </div>
      <h1>${renderMarkedEntityMasksInEscapedHtml(escapeHtml(ogTitleMarked), { size: 24, ariaLabel: "Masked item" })}</h1>
      <p class="dek">${renderMarkedEntityMasksInEscapedHtml(escapeHtml(ogDescMarked), { size: 20, ariaLabel: "Masked item" })}</p>
      ${!card.teaserOnly && safePullQuoteMarked ? `<blockquote>“${renderMarkedEntityMasksInEscapedHtml(escapeHtml(safePullQuoteMarked), { size: 20, ariaLabel: "Masked item" })}”</blockquote>` : ""}
      <div class="actions">
        <a class="btn" href="${escapeHtml(targetUrl)}">Open thread →</a>
        <a class="btn secondary" href="${escapeHtml(ogUrl)}?stay=1">Inspect card</a>
        ${stay ? "" : `<span class="hint" id="redirect-hint">Opening thread…</span>`}
      </div>
    </div>
  </main>
  ${
    stay
      ? ""
      : `<script nonce="${nonce}">
    (function () {
      var target = ${safeJsonForScript(targetPath)};
      window.setTimeout(function () {
        window.location.replace(target);
      }, 320);
    })();
  </script>`
  }
</body>
</html>`;

  return { html, nonce };
}

export function renderRevokedHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Link Revoked · T3 Shared Threads</title>
  <style>
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: #0f1012;
      color: #f4f2ee;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
    }
    .card {
      max-width: 440px;
      padding: 28px;
      border-radius: 16px;
      border: 1px solid #2b2f38;
      background: #17191d;
      text-align: center;
    }
    h1 { margin: 0 0 10px; font-size: 20px; }
    p { margin: 0; color: #9da3ad; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <main class="card">
    <h1>This shared link is no longer active</h1>
    <p>The owner revoked access to this thread.</p>
  </main>
</body>
</html>`;
}

export function renderIndexHtml(input: {
  readonly cards: ReadonlyArray<IndexSharePreview>;
  readonly email: string | null;
  readonly isOwner: boolean;
  readonly publicOrigin: string;
  readonly maskSalt?: string | undefined;
}): string {
  const { cards, email, isOwner, publicOrigin, maskSalt } = input;
  const items = cards
    .map((card) => {
      const target = card.messageId
        ? `/t3/${encodeURIComponent(card.threadId)}/${encodeURIComponent(card.messageId)}`
        : `/t3/${encodeURIComponent(card.threadId)}`;
      const ogHref = `/og/${encodeURIComponent(card.slug)}?stay=1`;
      const artSrc = `/og/${encodeURIComponent(card.slug)}/art.${encodeURIComponent(card.artHash)}.png`;
      const safeTitleMarked = sanitizeShareHtmlText(card.title, `index:${card.slug}`, maskSalt);
      const safeDekMarked = sanitizeShareHtmlText(card.dek, `index:${card.slug}`, maskSalt);
      const safeTitlePlain = stripEntityMaskMarkers(safeTitleMarked);
      return `<article class="card">
        <a href="${escapeHtml(target)}" class="thumb-link">
          <img src="${escapeHtml(artSrc)}" alt="${escapeHtml(safeTitlePlain)}" loading="lazy" width="1200" height="630" />
        </a>
        <div class="card-body">
          <div class="meta">
            <span class="issue">NO. ${String(card.issueNumber).padStart(3, "0")}</span>
            ${card.projectName ? `<span>${escapeHtml(card.projectName)}</span>` : ""}
            ${card.isLive ? `<span class="live">● ON AIR</span>` : ""}
            ${card.visibility !== "public" ? `<span class="lock">${escapeHtml(card.visibility)}</span>` : ""}
          </div>
          <h2><a href="${escapeHtml(target)}">${renderMarkedEntityMasksInEscapedHtml(escapeHtml(safeTitleMarked), { size: 20, ariaLabel: "Masked item" })}</a></h2>
          <p>${renderMarkedEntityMasksInEscapedHtml(escapeHtml(safeDekMarked), { size: 18, ariaLabel: "Masked item" })}</p>
          <div class="card-links">
            <a href="${escapeHtml(target)}">Read thread →</a>
            <a href="${escapeHtml(ogHref)}">OG card</a>
          </div>
        </div>
      </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>T3 Shared Threads · ${escapeHtml(new URL(publicOrigin).host)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0d0f12;
      --card: #15181d;
      --ink: #f5f2eb;
      --muted: #98a0ac;
      --border: #252a33;
      --accent: #ff5e4d;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f4efe6;
        --card: #fbf9f4;
        --ink: #171614;
        --muted: #625b50;
        --border: #dcd3c4;
        --accent: #d94126;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
    }
    header {
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 24px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      border-bottom: 1px solid var(--border);
    }
    header h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }
    header .sub { color: var(--muted); font-size: 13px; font-family: ui-monospace, Menlo, monospace; }
    .auth-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: 12px;
      color: var(--muted);
      text-decoration: none;
    }
    main {
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 24px 64px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
      gap: 22px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .card img {
      display: block;
      width: 100%;
      aspect-ratio: 1200 / 630;
      object-fit: cover;
      border-bottom: 1px solid var(--border);
    }
    .card-body { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 8px; flex: 1; }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-family: ui-monospace, Menlo, monospace;
      font-size: 11px;
      color: var(--muted);
      text-transform: uppercase;
    }
    .issue { font-weight: 700; color: var(--ink); }
    .live { color: var(--accent); font-weight: 700; }
    h2 { margin: 0; font-size: 17px; line-height: 1.3; }
    h2 a { color: inherit; text-decoration: none; }
    p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.5; flex: 1; }
    .card-links { display: flex; gap: 16px; padding-top: 8px; font-size: 13px; }
    .card-links a { color: var(--accent); text-decoration: none; font-weight: 600; }
    .empty { color: var(--muted); text-align: center; padding: 64px 16px; }
    :root { --surface: var(--card); }
    ${ENTITY_EMOJI_MASK_CSS}
  </style>
</head>
<body>
  <header>
    <div>
      <h1>T3 Shared Threads</h1>
      <div class="sub">SELF-HOSTED INSTANTDB · ${escapeHtml(new URL(publicOrigin).host.toUpperCase())}</div>
    </div>
    ${
      email
        ? `<span class="auth-pill">${escapeHtml(email)}${isOwner ? " · owner" : ""}</span>`
        : `<a class="auth-pill" href="/auth/cf?next=%2F">Sign in with Cloudflare Access</a>`
    }
  </header>
  <main>
    ${
      cards.length > 0
        ? `<div class="grid">${items}</div>`
        : `<p class="empty">No public shared threads yet. Share any thread or message from T3 Code to publish here.</p>`
    }
  </main>
</body>
</html>`;
}

export function renderViewerHtml(input: {
  readonly threadId: string;
  readonly anchorMessageId: string | null;
  readonly publicOrigin: string;
  readonly instantAppId: string;
  readonly ogCard: OgCardRow | null;
  readonly maskSalt?: string | undefined;
}): { readonly html: string; readonly nonce: string } {
  const nonce = NodeCrypto.randomBytes(16).toString("base64");
  const { threadId, anchorMessageId, publicOrigin, instantAppId, ogCard, maskSalt } = input;
  const pageTitle =
    ogCard && !ogCard.teaserOnly
      ? `${stripEntityMaskMarkers(sanitizeShareHtmlText(ogCard.title, `viewer:${threadId}`, maskSalt))} · T3 Shared Thread`
      : "T3 Shared Thread";
  const pageDesc =
    ogCard && !ogCard.teaserOnly
      ? stripEntityMaskMarkers(sanitizeShareHtmlText(ogCard.dek, `viewer:${threadId}`, maskSalt))
      : "Self-hosted T3 Code thread powered by InstantDB.";
  const artUrl = ogCard
    ? `${publicOrigin}/og/${encodeURIComponent(ogCard.slug)}/art.${encodeURIComponent(ogCard.artHash)}.png`
    : null;

  const boot = {
    threadId,
    anchorMessageId,
    publicOrigin,
    instantAppId,
    maskPalette: TANDEM_MASK_PALETTE_V1,
  };

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(pageDesc)}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${escapeHtml(pageTitle)}" />
  <meta property="og:description" content="${escapeHtml(pageDesc)}" />
  ${artUrl ? `<meta property="og:image" content="${escapeHtml(artUrl)}" />` : ""}
  ${artUrl ? `<meta name="twitter:card" content="summary_large_image" /><meta name="twitter:image" content="${escapeHtml(artUrl)}" />` : ""}
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0d0f12;
      --surface: #14171c;
      --surface-2: #1c2028;
      --ink: #f4f1ea;
      --muted: #98a0ad;
      --border: #262c36;
      --accent: #ff5e4d;
      --accent-soft: rgba(255, 94, 77, 0.14);
      --blue: #38bdf8;
      --code-bg: #0b0d10;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f5f0e7;
        --surface: #fcfaf6;
        --surface-2: #efe9dc;
        --ink: #171614;
        --muted: #625b50;
        --border: #dcd2c1;
        --accent: #d94126;
        --accent-soft: rgba(217, 65, 38, 0.11);
        --blue: #1d4ed8;
        --code-bg: #181a1f;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
      line-height: 1.6;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      background: color-mix(in srgb, var(--bg) 84%, transparent);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1180px;
      margin: 0 auto;
      padding: 12px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .brand {
      font-family: ui-monospace, Menlo, monospace;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: var(--ink);
      text-decoration: none;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 12px;
      color: var(--muted);
      font-family: ui-monospace, Menlo, monospace;
    }
    .pill.live { border-color: var(--accent); color: var(--accent); font-weight: 700; }
    .spacer { flex: 1; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 13px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .btn.primary { background: var(--ink); color: var(--bg); border-color: transparent; }
    .btn.accent { background: var(--accent); color: #fff; border-color: transparent; }
    .btn:hover { opacity: 0.9; }
    .layout {
      max-width: 1180px;
      margin: 0 auto;
      padding: 24px 20px 96px;
      display: grid;
      grid-template-columns: minmax(0, 1fr) 280px;
      gap: 28px;
      align-items: start;
    }
    @media (max-width: 920px) {
      .layout { grid-template-columns: minmax(0, 1fr); }
      .rail { order: -1; position: static !important; }
    }
    .hero {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 22px 24px;
      margin-bottom: 20px;
    }
    .hero-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-family: ui-monospace, Menlo, monospace;
      font-size: 11.5px;
      color: var(--muted);
      text-transform: uppercase;
      margin-bottom: 8px;
    }
    .hero h1 { margin: 0 0 8px; font-size: clamp(22px, 3vw, 30px); line-height: 1.2; letter-spacing: -0.02em; }
    .hero p { margin: 0; color: var(--muted); font-size: 15px; }
    .banner {
      padding: 12px 16px;
      border-radius: 12px;
      border: 1px solid var(--accent);
      background: var(--accent-soft);
      margin-bottom: 16px;
      font-size: 13.5px;
    }
    .messages { display: flex; flex-direction: column; gap: 16px; }
    .msg {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 15px;
      padding: 16px 20px;
      scroll-margin-top: 84px;
      transition: border-color 0.25s, box-shadow 0.25s;
    }
    .msg.role-user {
      background: var(--surface-2);
    }
    .msg.anchored {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-soft);
    }
    .msg-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
      font-size: 12px;
      color: var(--muted);
      font-family: ui-monospace, Menlo, monospace;
    }
    .msg-role {
      font-weight: 700;
      text-transform: uppercase;
      color: var(--ink);
    }
    .msg-anchor-pill {
      background: var(--accent);
      color: #fff;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
    }
    .msg-actions {
      margin-left: auto;
      display: flex;
      gap: 6px;
    }
    .mini-btn {
      padding: 3px 8px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      font-size: 11.5px;
      cursor: pointer;
      font-family: inherit;
    }
    .mini-btn:hover { color: var(--ink); border-color: var(--ink); }
    .msg-body { font-size: 15px; overflow-wrap: anywhere; }
    .msg-body p { margin: 0 0 10px; }
    .msg-body p:last-child { margin-bottom: 0; }
    .msg-body h1, .msg-body h2, .msg-body h3 { margin: 14px 0 8px; line-height: 1.25; }
    .msg-body ul, .msg-body ol { margin: 0 0 10px; padding-left: 22px; }
    .msg-body blockquote {
      margin: 8px 0;
      padding: 6px 14px;
      border-left: 3px solid var(--border);
      color: var(--muted);
    }
    .msg-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.88em;
      background: rgba(127, 127, 127, 0.14);
      padding: 2px 5px;
      border-radius: 5px;
    }
    .code-wrap {
      margin: 10px 0;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid var(--border);
      background: var(--code-bg);
      color: #eef2f7;
    }
    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 12px;
      font-family: ui-monospace, Menlo, monospace;
      font-size: 11px;
      color: #9aa4b2;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .code-wrap pre {
      margin: 0;
      padding: 12px 14px;
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      line-height: 1.5;
    }
    .code-wrap pre code { background: none; padding: 0; font-size: inherit; }
    .msg-foot {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .react-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--ink);
      font-size: 12px;
      cursor: pointer;
    }
    .react-chip.mine { border-color: var(--accent); background: var(--accent-soft); }
    .comments-box {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .comment-item {
      padding: 8px 12px;
      border-radius: 9px;
      background: rgba(127, 127, 127, 0.08);
      font-size: 13px;
    }
    .comment-author { font-weight: 700; margin-right: 6px; }
    .comment-form {
      display: flex;
      gap: 8px;
      margin-top: 6px;
    }
    .comment-form input {
      flex: 1;
      padding: 7px 11px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--ink);
      font-size: 13px;
    }
    .rail {
      position: sticky;
      top: 76px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .rail-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 16px;
    }
    .rail-card h3 {
      margin: 0 0 10px;
      font-size: 11.5px;
      font-family: ui-monospace, Menlo, monospace;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
    }
    .rail-list { display: flex; flex-direction: column; gap: 6px; }
    .rail-link {
      display: block;
      padding: 6px 8px;
      border-radius: 8px;
      color: var(--ink);
      text-decoration: none;
      font-size: 13px;
      line-height: 1.35;
      cursor: pointer;
      border: none;
      background: transparent;
      text-align: left;
      width: 100%;
    }
    .rail-link:hover { background: var(--surface-2); }
    .rail-note { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
    .gate {
      max-width: 520px;
      margin: 64px auto;
      padding: 32px;
      border-radius: 18px;
      border: 1px solid var(--border);
      background: var(--surface);
      text-align: center;
    }
    .gate h2 { margin: 0 0 10px; font-size: 22px; }
    .gate p { margin: 0 0 22px; color: var(--muted); font-size: 14.5px; }
    .toast {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      padding: 9px 16px;
      border-radius: 999px;
      background: var(--ink);
      color: var(--bg);
      font-size: 13px;
      font-weight: 600;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s;
      z-index: 60;
    }
    .toast.show { opacity: 1; }
    ${ENTITY_EMOJI_MASK_CSS}
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="/">T3 // THREADS</a>
      <span class="pill" id="issue-pill" hidden></span>
      <span class="pill live" id="live-pill" hidden>● ON AIR</span>
      <span class="pill" id="watching-pill" hidden></span>
      <span class="spacer"></span>
      <a class="btn" id="og-link-btn" hidden>OG Card</a>
      <a class="btn accent" id="open-t3-btn" hidden>Open in T3 Code</a>
      <a class="btn" id="signin-btn" hidden>Sign in</a>
      <span class="pill" id="user-pill" hidden></span>
    </div>
  </header>

  <div id="app">
    <div class="gate">
      <h2>Loading thread…</h2>
      <p>Connecting to self-hosted InstantDB.</p>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script nonce="${nonce}">
  (function () {
    var BOOT = ${safeJsonForScript(boot)};
    var EMOJIS = ["🔥", "💡", "🎯", "👀", "❤️"];
    var state = {
      share: null,
      messages: [],
      reactions: [],
      comments: [],
      session: { authenticated: false, email: null, isOwner: false },
      watching: 1,
      anchorId: BOOT.anchorMessageId || new URLSearchParams(window.location.search).get("messageId") || null,
      revoked: false,
      scrolledToAnchor: false,
      lastReportedOrd: 0,
      openCommentFor: null,
    };

    var appEl = document.getElementById("app");
    var toastEl = document.getElementById("toast");
    var issuePill = document.getElementById("issue-pill");
    var livePill = document.getElementById("live-pill");
    var watchingPill = document.getElementById("watching-pill");
    var ogLinkBtn = document.getElementById("og-link-btn");
    var openT3Btn = document.getElementById("open-t3-btn");
    var signinBtn = document.getElementById("signin-btn");
    var userPill = document.getElementById("user-pill");

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add("show");
      window.clearTimeout(showToast._t);
      showToast._t = window.setTimeout(function () { toastEl.classList.remove("show"); }, 2200);
    }

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    var MASK_INDEX = Object.create(null);
    for (var mi = 0; mi < BOOT.maskPalette.length; mi++) {
      MASK_INDEX[BOOT.maskPalette[mi]] = mi;
    }
    var MARKED_MASK_RE = /\\uE010([^\\uE010\\uE011:]+):(\\d{1,3})\\uE011/g;

    function parseMarkedMask(stackText, hueText) {
      var hue = Number(hueText);
      if (!Number.isInteger(hue) || hue < 0 || hue > 359) return null;
      var chars = Array.from(stackText);
      if (chars.length !== 3) return null;
      var i0 = MASK_INDEX[chars[0]];
      var i1 = MASK_INDEX[chars[1]];
      var i2 = MASK_INDEX[chars[2]];
      if (i0 === undefined || i1 === undefined || i2 === undefined) return null;
      if (i0 === i1 || i0 === i2 || i1 === i2) return null;
      return { emojis: chars, stack: chars[0] + chars[1] + chars[2], hue: hue };
    }

    function stripMaskMarkers(text) {
      var raw = String(text == null ? "" : text);
      if (raw.indexOf("\\uE010") === -1) return raw;
      return raw.replace(MARKED_MASK_RE, function (full, stackText, hueText) {
        var parsed = parseMarkedMask(stackText, hueText);
        return parsed ? parsed.stack : full;
      });
    }

    function renderMaskBadges(escapedHtml, size) {
      if (!escapedHtml) return "";
      var raw = String(escapedHtml);
      if (raw.indexOf("\\uE010") === -1) return raw;
      var badgeSize = size || 20;
      var segments = raw.split(/(<[^>]+>)/g);
      var codeDepth = 0;
      for (var sIdx = 0; sIdx < segments.length; sIdx++) {
        var seg = segments[sIdx];
        if (!seg) continue;
        if (seg.charAt(0) === "<") {
          if (/^<(?:code|pre)\\b/i.test(seg)) codeDepth++;
          else if (/^<\\/(?:code|pre)\\b/i.test(seg)) codeDepth = Math.max(0, codeDepth - 1);
          continue;
        }
        if (seg.indexOf("\\uE010") === -1) continue;
        segments[sIdx] = seg.replace(MARKED_MASK_RE, function (full, stackText, hueText) {
          var parsed = parseMarkedMask(stackText, hueText);
          if (!parsed) return full;
          if (codeDepth > 0) return parsed.stack;
          return (
            '<span class="entity-mask-stack" role="img" aria-label="Masked item" style="--mask-hue:' +
            parsed.hue +
            ";--mask-size:" +
            badgeSize +
            'px">' +
            '<span class="entity-mask-badge" aria-hidden="true">' + parsed.emojis[0] + "</span>" +
            '<span class="entity-mask-badge" aria-hidden="true">' + parsed.emojis[1] + "</span>" +
            '<span class="entity-mask-badge" aria-hidden="true">' + parsed.emojis[2] + "</span>" +
            "</span>"
          );
        });
      }
      return segments.join("");
    }

    function renderInline(text) {
      var s = esc(text);
      s = s.replace(/\`([^\`]+)\`/g, "<code>$1</code>");
      s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
      s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
      s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      return renderMaskBadges(s, 20);
    }

    function renderMarkdown(md) {
      var src = String(md || "").replace(/\\r\\n?/g, "\\n");
      var parts = src.split(/(\`\`\`[^\\n]*\\n[\\s\\S]*?\`\`\`)/g);
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (!part) continue;
        if (part.startsWith("\`\`\`")) {
          var firstNl = part.indexOf("\\n");
          var lang = part.slice(3, firstNl).trim() || "code";
          var code = stripMaskMarkers(part.slice(firstNl + 1, part.endsWith("\`\`\`") ? part.length - 3 : part.length));
          out.push(
            '<div class="code-wrap"><div class="code-head"><span>' +
              esc(lang) +
              '</span><button type="button" class="mini-btn" data-copy-code="' +
              esc(code) +
              '">Copy</button></div><pre><code>' +
              esc(code) +
              "</code></pre></div>"
          );
          continue;
        }
        var blocks = part.split(/\\n{2,}/);
        for (var b = 0; b < blocks.length; b++) {
          var block = blocks[b].trim();
          if (!block) continue;
          if (/^###\\s+/.test(block)) {
            out.push("<h3>" + renderInline(block.replace(/^###\\s+/, "")) + "</h3>");
          } else if (/^##\\s+/.test(block)) {
            out.push("<h2>" + renderInline(block.replace(/^##\\s+/, "")) + "</h2>");
          } else if (/^#\\s+/.test(block)) {
            out.push("<h1>" + renderInline(block.replace(/^#\\s+/, "")) + "</h1>");
          } else if (/^>\\s*/.test(block)) {
            out.push("<blockquote>" + renderInline(block.replace(/^>\\s*/gm, "")) + "</blockquote>");
          } else if (/^[-*]\\s+/.test(block)) {
            var lis = block.split("\\n").map(function (l) {
              return "<li>" + renderInline(l.replace(/^[-*]\\s+/, "")) + "</li>";
            });
            out.push("<ul>" + lis.join("") + "</ul>");
          } else {
            out.push("<p>" + renderInline(block).replace(/\\n/g, "<br/>") + "</p>");
          }
        }
      }
      return out.join("");
    }

    function buildOwnerDeepLink(messageId) {
      if (!state.session.isOwner || !state.share || !state.share.envId) return null;
      var ua = navigator.userAgent || "";
      var isAppleMobile = /iPhone|iPad|iPod|Macintosh/i.test(ua) && (navigator.maxTouchPoints > 1 || /iPhone|iPad|iPod/i.test(ua));
      var scheme = isAppleMobile ? "xyz.pisspoursoftware.harness.t3" : "t3code";
      var base = scheme + "://threads/" + encodeURIComponent(state.share.envId) + "/" + encodeURIComponent(state.share.threadId);
      return messageId ? base + "?messageId=" + encodeURIComponent(messageId) : base;
    }

    function updateHeader() {
      var share = state.share;
      if (state.session.authenticated && state.session.email) {
        userPill.hidden = false;
        userPill.textContent = state.session.email + (state.session.isOwner ? " · owner" : "");
        signinBtn.hidden = true;
      } else {
        userPill.hidden = true;
        signinBtn.hidden = false;
        signinBtn.href = "/auth/cf?next=" + encodeURIComponent(window.location.pathname + window.location.search);
      }

      if (!share) {
        issuePill.hidden = true;
        livePill.hidden = true;
        watchingPill.hidden = true;
        ogLinkBtn.hidden = true;
        openT3Btn.hidden = true;
        return;
      }

      issuePill.hidden = false;
      issuePill.textContent = "NO. " + String(share.issueNumber || 1).padStart(3, "0");

      var isLive = share.mode === "live" && (!share.liveUntil || share.liveUntil > Date.now());
      livePill.hidden = !isLive;
      watchingPill.hidden = state.watching < 1;
      watchingPill.textContent = state.watching + (state.watching === 1 ? " watching" : " watching");

      if (share.slug) {
        ogLinkBtn.hidden = false;
        ogLinkBtn.href = "/og/" + encodeURIComponent(share.slug) + "?stay=1";
      }

      var deepLink = buildOwnerDeepLink(state.anchorId);
      if (deepLink) {
        openT3Btn.hidden = false;
        openT3Btn.href = deepLink;
      } else {
        openT3Btn.hidden = true;
      }
    }

    function renderGate(title, message, showSignIn) {
      updateHeader();
      var next = encodeURIComponent(window.location.pathname + window.location.search);
      appEl.innerHTML =
        '<div class="gate">' +
          "<h2>" + esc(title) + "</h2>" +
          "<p>" + esc(message) + "</p>" +
          (showSignIn ? '<a class="btn primary" href="/auth/cf?next=' + next + '">Sign in with Cloudflare Access</a>' : "") +
        "</div>";
    }

    function renderThread() {
      updateHeader();
      if (state.revoked) {
        renderGate("This share was revoked", "The owner ended access to this thread.", false);
        return;
      }
      var share = state.share;
      if (!share) return;

      var msgs = state.messages.slice().sort(function (a, b) { return a.ord - b.ord; });
      var anchorFound = !state.anchorId || msgs.some(function (m) { return m.sourceMessageId === state.anchorId; });
      var fallbackId = null;
      if (state.anchorId && !anchorFound && msgs.length > 0) {
        fallbackId = msgs[msgs.length - 1].sourceMessageId;
      }
      var activeAnchorId = anchorFound ? state.anchorId : fallbackId;

      var reactionsByMsg = {};
      for (var r = 0; r < state.reactions.length; r++) {
        var rx = state.reactions[r];
        if (!reactionsByMsg[rx.messageId]) reactionsByMsg[rx.messageId] = {};
        if (!reactionsByMsg[rx.messageId][rx.emoji]) reactionsByMsg[rx.messageId][rx.emoji] = { count: 0, mine: false };
        reactionsByMsg[rx.messageId][rx.emoji].count++;
        if (state.session.email && rx.authorEmail === state.session.email) {
          reactionsByMsg[rx.messageId][rx.emoji].mine = true;
        }
      }

      var commentsByMsg = {};
      for (var c = 0; c < state.comments.length; c++) {
        var cm = state.comments[c];
        if (!commentsByMsg[cm.messageId]) commentsByMsg[cm.messageId] = [];
        commentsByMsg[cm.messageId].push(cm);
      }

      var msgHtml = msgs.map(function (m) {
        var isAnchor = activeAnchorId && m.sourceMessageId === activeAnchorId;
        var deepLink = buildOwnerDeepLink(m.sourceMessageId);
        var msgUrl = BOOT.publicOrigin + "/t3/" + encodeURIComponent(share.threadId) + "/" + encodeURIComponent(m.sourceMessageId);
        var rxMap = reactionsByMsg[m.sourceMessageId] || {};
        var cmList = commentsByMsg[m.sourceMessageId] || [];

        var rxHtml = EMOJIS.map(function (em) {
          var info = rxMap[em] || { count: 0, mine: false };
          if (!state.session.authenticated && info.count === 0) return "";
          return '<button type="button" class="react-chip' + (info.mine ? " mine" : "") + '" data-react-msg="' + esc(m.sourceMessageId) + '" data-react-emoji="' + esc(em) + '">' +
            em + (info.count > 0 ? " " + info.count : "") + "</button>";
        }).join("");

        var cmHtml = cmList.map(function (item) {
          return '<div class="comment-item"><span class="comment-author">' + esc(item.authorName || item.authorEmail) + "</span>" + esc(item.body) + "</div>";
        }).join("");

        var showForm = share.allowComments && state.session.authenticated && state.openCommentFor === m.sourceMessageId;
        var formHtml = showForm
          ? '<form class="comment-form" data-comment-form="' + esc(m.sourceMessageId) + '">' +
              '<input type="text" name="body" placeholder="Add an anchored note…" maxlength="1000" required />' +
              '<button type="submit" class="btn primary">Post</button>' +
            "</form>"
          : "";

        return (
          '<article class="msg role-' + esc(m.role) + (isAnchor ? " anchored" : "") + '" id="msg-' + esc(m.sourceMessageId) + '" data-msg-id="' + esc(m.sourceMessageId) + '" data-ord="' + m.ord + '">' +
            '<div class="msg-head">' +
              '<span class="msg-role">' + esc(m.role === "user" ? "Prompt" : m.role === "assistant" ? (m.model || "Assistant") : m.role) + "</span>" +
              "<span>#" + m.ord + "</span>" +
              (isAnchor ? '<span class="msg-anchor-pill">' + (anchorFound ? "LINKED MESSAGE" : "NEAREST MESSAGE") + "</span>" : "") +
              '<div class="msg-actions">' +
                '<button type="button" class="mini-btn" data-copy-link="' + esc(msgUrl) + '">Copy link</button>' +
                (deepLink ? '<a class="mini-btn" href="' + esc(deepLink) + '">Open in T3</a>' : "") +
                (share.allowComments && state.session.authenticated
                  ? '<button type="button" class="mini-btn" data-toggle-comment="' + esc(m.sourceMessageId) + '">Comment</button>'
                  : "") +
              "</div>" +
            "</div>" +
            '<div class="msg-body">' + renderMarkdown(m.body) + "</div>" +
            ((rxHtml || cmHtml || formHtml)
              ? '<div class="msg-foot">' + rxHtml + "</div>" +
                (cmHtml || formHtml ? '<div class="comments-box">' + cmHtml + formHtml + "</div>" : "")
              : "") +
          "</article>"
        );
      }).join("");

      var chapters = Array.isArray(share.chapters) ? share.chapters : [];
      var highlights = Array.isArray(share.highlights) ? share.highlights : [];

      var railHtml = "";
      if (chapters.length > 0) {
        railHtml +=
          '<div class="rail-card"><h3>Chapters</h3><div class="rail-list">' +
          chapters.map(function (ch) {
            return '<button type="button" class="rail-link" data-jump-msg="' + esc(ch.startMessageId) + '">' + renderMaskBadges(esc(ch.title), 18) + "</button>";
          }).join("") +
          "</div></div>";
      }
      if (highlights.length > 0) {
        railHtml +=
          '<div class="rail-card"><h3>Highlights</h3><div class="rail-list">' +
          highlights.map(function (hl) {
            return '<button type="button" class="rail-link" data-jump-msg="' + esc(hl.messageId) + '">' + renderMaskBadges(esc(hl.note), 18) + "</button>";
          }).join("") +
          "</div></div>";
      }
      if (!railHtml) {
        railHtml =
          '<div class="rail-card"><h3>Thread Info</h3><div class="rail-note">' +
          esc(share.projectName || "T3 Code") + " · " + msgs.length + " messages</div></div>";
      }

      var staleBanner = state.anchorId && !anchorFound
        ? '<div class="banner">The linked message is no longer in this snapshot — jumped to the nearest available message.</div>'
        : "";

      appEl.innerHTML =
        '<div class="layout">' +
          "<div>" +
            '<section class="hero">' +
              '<div class="hero-meta">' +
                "<span>NO. " + String(share.issueNumber || 1).padStart(3, "0") + "</span>" +
                (share.projectName ? "<span>· " + esc(share.projectName) + "</span>" : "") +
                (share.modelLabel ? "<span>· " + esc(share.modelLabel) + "</span>" : "") +
                "<span>· " + esc(share.visibility) + "</span>" +
              "</div>" +
              "<h1>" + renderMaskBadges(esc(share.title), 24) + "</h1>" +
              "<p>" + renderMaskBadges(esc(share.summary), 20) + "</p>" +
            "</section>" +
            staleBanner +
            '<section class="messages">' + msgHtml + "</section>" +
          "</div>" +
          '<aside class="rail">' + railHtml + "</aside>" +
        "</div>";

      if (activeAnchorId && !state.scrolledToAnchor) {
        var el = document.getElementById("msg-" + activeAnchorId);
        if (el) {
          state.scrolledToAnchor = true;
          window.requestAnimationFrame(function () {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
          });
        }
      }
      observeReadCursors();
    }

    var cursorObserver = null;
    var cursorTimer = null;
    function observeReadCursors() {
      if (!state.session.authenticated || !state.share) return;
      if (cursorObserver) cursorObserver.disconnect();
      cursorObserver = new IntersectionObserver(function (entries) {
        var maxOrd = state.lastReportedOrd;
        var maxMsgId = null;
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          var ord = Number(entries[i].target.getAttribute("data-ord") || "0");
          if (ord > maxOrd) {
            maxOrd = ord;
            maxMsgId = entries[i].target.getAttribute("data-msg-id");
          }
        }
        if (maxOrd > state.lastReportedOrd) {
          state.lastReportedOrd = maxOrd;
          window.clearTimeout(cursorTimer);
          cursorTimer = window.setTimeout(function () {
            fetch("/api/share/" + encodeURIComponent(BOOT.threadId) + "/cursor", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ lastOrd: maxOrd, lastMessageId: maxMsgId }),
            }).catch(function () {});
          }, 1500);
        }
      }, { threshold: 0.4 });
      document.querySelectorAll("article.msg").forEach(function (node) {
        cursorObserver.observe(node);
      });
    }

    appEl.addEventListener("click", function (event) {
      var target = event.target.closest("[data-copy-link],[data-copy-code],[data-jump-msg],[data-react-msg],[data-toggle-comment]");
      if (!target) return;

      if (target.hasAttribute("data-copy-link")) {
        navigator.clipboard.writeText(target.getAttribute("data-copy-link") || "").then(function () {
          showToast("Message link copied");
        });
        return;
      }
      if (target.hasAttribute("data-copy-code")) {
        navigator.clipboard.writeText(target.getAttribute("data-copy-code") || "").then(function () {
          showToast("Code copied");
        });
        return;
      }
      if (target.hasAttribute("data-jump-msg")) {
        var jumpId = target.getAttribute("data-jump-msg");
        state.anchorId = jumpId;
        state.scrolledToAnchor = false;
        window.history.replaceState(null, "", "/t3/" + encodeURIComponent(BOOT.threadId) + "/" + encodeURIComponent(jumpId));
        renderThread();
        return;
      }
      if (target.hasAttribute("data-toggle-comment")) {
        var cid = target.getAttribute("data-toggle-comment");
        state.openCommentFor = state.openCommentFor === cid ? null : cid;
        renderThread();
        return;
      }
      if (target.hasAttribute("data-react-msg")) {
        if (!state.session.authenticated) {
          showToast("Sign in with Cloudflare Access to react");
          return;
        }
        var mid = target.getAttribute("data-react-msg");
        var emoji = target.getAttribute("data-react-emoji");
        fetch("/api/share/" + encodeURIComponent(BOOT.threadId) + "/react", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messageId: mid, emoji: emoji }),
        }).then(function () { loadInitial(); }).catch(function () {});
      }
    });

    appEl.addEventListener("submit", function (event) {
      var form = event.target.closest("[data-comment-form]");
      if (!form) return;
      event.preventDefault();
      var messageId = form.getAttribute("data-comment-form");
      var input = form.querySelector('input[name="body"]');
      var body = input ? input.value.trim() : "";
      if (!body) return;
      fetch("/api/share/" + encodeURIComponent(BOOT.threadId) + "/comment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: messageId, body: body }),
      }).then(function (r) {
        if (!r.ok) throw new Error("Comment failed");
        state.openCommentFor = null;
        showToast("Comment posted to T3");
        loadInitial();
      }).catch(function () {
        showToast("Could not post comment");
      });
    });

    function connectStream() {
      if (connectStream._es) connectStream._es.close();
      var es = new EventSource("/api/share/" + encodeURIComponent(BOOT.threadId) + "/stream");
      connectStream._es = es;
      es.addEventListener("presence", function (ev) {
        try {
          var d = JSON.parse(ev.data);
          state.watching = d.watching || 1;
          updateHeader();
        } catch (e) {}
      });
      es.addEventListener("update", function (ev) {
        try {
          var d = JSON.parse(ev.data);
          var nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 160;
          state.share = d.share;
          state.messages = d.messages || [];
          state.reactions = d.reactions || [];
          state.comments = d.comments || [];
          renderThread();
          if (nearBottom && d.share && d.share.mode === "live") {
            window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
          }
        } catch (e) {}
      });
      es.addEventListener("revoked", function () {
        state.revoked = true;
        state.share = null;
        state.messages = [];
        renderThread();
        es.close();
      });
    }

    function loadInitial() {
      fetch("/api/share/" + encodeURIComponent(BOOT.threadId))
        .then(function (res) {
          return res.json().then(function (data) { return { status: res.status, data: data }; });
        })
        .then(function (result) {
          if (result.data && result.data.session) {
            state.session = result.data.session;
          }
          if (result.status === 401 || result.status === 403) {
            renderGate(
              result.data.title || "Cloudflare Access Required",
              result.data.error || "Sign in with an approved Cloudflare Access email to view this thread.",
              true
            );
            return;
          }
          if (result.status === 410 || result.status === 404) {
            renderGate(
              result.status === 410 ? "This share was revoked" : "Thread not found",
              result.data.error || "This thread has not been shared or is no longer available.",
              false
            );
            return;
          }
          state.revoked = false;
          state.share = result.data.share;
          state.messages = result.data.messages || [];
          state.reactions = result.data.reactions || [];
          state.comments = result.data.comments || [];
          state.watching = result.data.watching || 1;
          renderThread();
          if (!connectStream._es) connectStream();
        })
        .catch(function () {
          renderGate("Could not load thread", "Self-hosted InstantDB may be restarting. Try reloading.", false);
        });
    }

    loadInitial();
  })();
  </script>
</body>
</html>`;

  return { html, nonce };
}
