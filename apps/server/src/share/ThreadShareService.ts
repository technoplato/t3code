import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import {
  type ThreadShareChapter,
  ThreadShareError,
  type ThreadShareFeedbackInput,
  type ThreadShareFeedbackResult,
  type ThreadShareHighlight,
  type ThreadShareListInput,
  type ThreadShareListResult,
  type ThreadShareOgCardSummary,
  type ThreadSharePublishInput,
  type ThreadSharePublishResult,
  type ThreadShareRecord,
  type ThreadShareRevokeInput,
  type ThreadShareRevokeResult,
  type ThreadShareUpdateInput,
  type ThreadShareVisibility,
} from "@t3tools/contracts/threadShare";
import { stripEntityMaskMarkers } from "@t3tools/shared/entityEmojiMask";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  renderThreadShareOgSvg,
  THREAD_SHARE_ART_KINDS,
  THREAD_SHARE_ART_MOTIFS,
  THREAD_SHARE_ART_PALETTES,
  type ThreadDnaTick,
  type ThreadShareArtInput,
  type ThreadShareArtKind,
  type ThreadShareArtMotif,
  type ThreadShareArtPalette,
} from "@t3tools/shared/threadShareArt";
import {
  type ClientProjects,
  collectRuntimeEnvSecrets,
  deterministicShareEntityId,
  isClientProjectPath,
  parseClientProjects,
  redactSharedText,
  verifyPullQuoteAgainstRedacted,
} from "@t3tools/shared/threadShareRedact";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

const LOCAL_SHARE_SERVER =
  process.env.T3_THREADS_SHARE_LOCAL_URL?.replace(/\/+$/, "") || "http://127.0.0.1:5340";
const DEFAULT_LIVE_MINUTES = 120;
const MAX_PUBLISHED_MESSAGES = 400;
const ART_KINDS_JSON = JSON.stringify(THREAD_SHARE_ART_KINDS);
const ART_PALETTES_JSON = JSON.stringify(THREAD_SHARE_ART_PALETTES);
const ART_MOTIFS_JSON = JSON.stringify(THREAD_SHARE_ART_MOTIFS);
const isThreadShareError = Schema.is(ThreadShareError);

interface InstantShareConfig {
  /** Where shared threads are served, such as https://threads.example.com. */
  readonly publicOrigin: string;
  readonly apiUrl: string;
  readonly appId: string;
  readonly adminToken: string;
  readonly ownerEmail: string;
}

interface InstantShareRow {
  readonly id: string;
  readonly threadId: string;
  readonly envId: string;
  readonly slug: string;
  readonly projectName?: string | null;
  readonly modelLabel?: string | null;
  readonly title: string;
  readonly summary: string;
  readonly visibility: ThreadShareVisibility;
  readonly scope: string;
  readonly anchorMessageId?: string | null;
  readonly mode: "snapshot" | "live";
  readonly liveUntil?: number | null;
  readonly expiresAt?: number | null;
  readonly allowComments: boolean;
  readonly teaserOnly: boolean;
  readonly includeTools: boolean;
  readonly chaptersJson: string;
  readonly highlightsJson: string;
  readonly dnaTicksJson: string;
  readonly statsJson: string;
  readonly issueNumber: number;
  readonly revokedAt?: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly grants?: ReadonlyArray<{ readonly id: string; readonly email: string }>;
  readonly messages?: ReadonlyArray<{ readonly id: string; readonly sourceMessageId: string }>;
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
  readonly reactions?: ReadonlyArray<{
    readonly id: string;
    readonly messageId: string;
    readonly emoji: string;
    readonly authorEmail: string;
    readonly createdAt: number;
  }>;
  readonly cursors?: ReadonlyArray<{
    readonly email: string;
    readonly lastOrd: number;
    readonly lastMessageId?: string | null;
    readonly seenAt: number;
  }>;
}

interface InstantOgCardRow {
  readonly id: string;
  readonly slug: string;
  readonly shareId: string;
  readonly threadId: string;
  readonly messageId?: string | null;
  readonly title: string;
  readonly dek: string;
  readonly pullQuote?: string | null;
  readonly kind: ThreadShareArtKind;
  readonly palette: ThreadShareArtPalette;
  readonly motif: ThreadShareArtMotif;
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

interface SummarizerBrief {
  readonly title: string;
  readonly dek: string;
  readonly pullQuote: string;
  readonly kind: ThreadShareArtKind;
  readonly palette: ThreadShareArtPalette;
  readonly motif: ThreadShareArtMotif;
  readonly nodes: ReadonlyArray<string>;
  readonly chapters: ReadonlyArray<ThreadShareChapter>;
  readonly highlights: ReadonlyArray<ThreadShareHighlight>;
}

function resolveShareStatePath(path: Path.Path, fileName: string): string {
  const dir =
    process.env.T3_THREADS_SHARE_STATE_DIR ||
    path.join(NodeOS.homedir(), ".t3-custom", "threads-share");
  return path.join(dir, fileName);
}

function parseInstantConfig(raw: string): InstantShareConfig | null {
  try {
    const parsed = JSON.parse(raw) as Partial<InstantShareConfig>;
    const publicOrigin = process.env.T3_THREADS_SHARE_ORIGIN || parsed.publicOrigin;
    const ownerEmail = (process.env.T3_THREADS_SHARE_OWNER_EMAIL || parsed.ownerEmail || "")
      .trim()
      .toLowerCase();
    if (!parsed.apiUrl || !parsed.appId || !parsed.adminToken) return null;
    if (!publicOrigin || !URL.canParse(publicOrigin)) return null;
    if (!ownerEmail || !ownerEmail.includes("@")) return null;
    return {
      publicOrigin: publicOrigin.replace(/\/+$/, ""),
      apiUrl: parsed.apiUrl.replace(/\/+$/, ""),
      appId: parsed.appId,
      adminToken: parsed.adminToken,
      ownerEmail,
    };
  } catch {
    return null;
  }
}

function randomSlug(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length]!;
  }
  return out;
}

function normalizeEmails(emails: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (!emails) return [];
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const raw of emails) {
    const clean = raw.trim().toLowerCase();
    if (!clean || !clean.includes("@") || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function toJsonString(value: unknown): string {
  return JSON.stringify(value);
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function computeOgArtHash(input: ThreadShareArtInput): string {
  return renderThreadShareOgSvg(input).artHash;
}

function buildUrls(input: {
  readonly publicOrigin: string;
  readonly slug: string;
  readonly artHash: string;
  readonly envId: string;
  readonly threadId: string;
  readonly messageId?: string | null;
}) {
  const ogUrl = `${input.publicOrigin}/og/${encodeURIComponent(input.slug)}`;
  const artUrl = `${input.publicOrigin}/og/${encodeURIComponent(input.slug)}/art.${encodeURIComponent(input.artHash)}.png`;
  const directUrl = input.messageId
    ? `${input.publicOrigin}/t3/${encodeURIComponent(input.threadId)}/${encodeURIComponent(input.messageId)}`
    : `${input.publicOrigin}/t3/${encodeURIComponent(input.threadId)}`;
  const deepLinkUrl = input.messageId
    ? `t3code://threads/${encodeURIComponent(input.envId)}/${encodeURIComponent(input.threadId)}?messageId=${encodeURIComponent(input.messageId)}`
    : `t3code://threads/${encodeURIComponent(input.envId)}/${encodeURIComponent(input.threadId)}`;
  return { ogUrl, artUrl, directUrl, deepLinkUrl };
}

function buildHeuristicBrief(input: {
  readonly threadTitle: string;
  readonly projectName: string | null;
  readonly messages: ReadonlyArray<{
    readonly sourceMessageId: string;
    readonly ord: number;
    readonly role: string;
    readonly body: string;
  }>;
  readonly anchorMessageId: string | null;
}): SummarizerBrief {
  const anchorMsg = input.anchorMessageId
    ? input.messages.find((m) => m.sourceMessageId === input.anchorMessageId)
    : undefined;
  const corpus = anchorMsg ? [anchorMsg.body] : input.messages.map((m) => m.body);
  const fullText = corpus.join("\n");
  const hasDiff = /(?:^|\n)[+-]{3}\s|@@\s+-\d+|```diff/m.test(fullText);
  const hasDebug = /\b(stack trace|exception|error:|fixed|root cause|bug|crash|panic)\b/i.test(
    fullText,
  );
  const hasArch =
    /\b(architecture|schema|protocol|proxy|pipeline|instantdb|cloudflare|service)\b/i.test(
      fullText,
    );

  const kind: ThreadShareArtKind = anchorMsg
    ? "highlighted-message"
    : hasDiff
      ? "code-diff"
      : hasDebug
        ? "debugging"
        : hasArch
          ? "architecture"
          : "essay";

  const paletteByKind: Record<ThreadShareArtKind, ThreadShareArtPalette> = {
    "code-diff": "signal-coral",
    architecture: "cobalt-blueprint",
    debugging: "terminal-amber",
    "highlighted-message": "riso-cream",
    essay: "obsidian-mint",
  };
  const motifByKind: Record<ThreadShareArtKind, ThreadShareArtMotif> = {
    "code-diff": "diff-blocks",
    architecture: "constellation",
    debugging: "seismograph",
    "highlighted-message": "typographic-poster",
    essay: "grid-study",
  };

  const plainTitle = stripEntityMaskMarkers(input.threadTitle);
  const title = (plainTitle || input.projectName || "Shared T3 Thread").slice(0, 64);
  const plainCorpus = corpus.map(stripEntityMaskMarkers);
  const plainAnchorBody = anchorMsg ? stripEntityMaskMarkers(anchorMsg.body) : null;
  const pullQuote = verifyPullQuoteAgainstRedacted(plainAnchorBody, plainCorpus, 144);
  const dek =
    pullQuote.length > 0
      ? pullQuote.slice(0, 152)
      : `Conversation in ${input.projectName ?? "T3 Code"} across ${input.messages.length} messages.`;

  const chapters: Array<ThreadShareChapter> = [];
  const step = Math.max(1, Math.floor(input.messages.length / 4));
  for (let i = 0; i < input.messages.length && chapters.length < 4; i += step) {
    const m = input.messages[i]!;
    const snippet = stripEntityMaskMarkers(m.body)
      .replace(/```[\s\S]*?```/g, "")
      .replace(/[#>*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 44);
    if (snippet) {
      chapters.push({
        title: snippet.length >= 44 ? `${snippet}…` : snippet,
        startMessageId: m.sourceMessageId,
      });
    }
  }

  const highlights: Array<ThreadShareHighlight> = anchorMsg
    ? [{ messageId: anchorMsg.sourceMessageId, note: pullQuote.slice(0, 96) || "Anchored message" }]
    : input.messages.length > 0
      ? [
          {
            messageId: input.messages[input.messages.length - 1]!.sourceMessageId,
            note: pullQuote.slice(0, 96) || title,
          },
        ]
      : [];

  return {
    title,
    dek,
    pullQuote,
    kind,
    palette: paletteByKind[kind],
    motif: motifByKind[kind],
    nodes: [input.projectName ?? "T3 Code", "InstantDB", "Thread", "Deep Link", "OG Art"],
    chapters,
    highlights,
  };
}

function parseSummarizerJson(
  raw: string,
  fallback: SummarizerBrief,
  redactedTexts: ReadonlyArray<string>,
  validMessageIds: ReadonlySet<string>,
): SummarizerBrief {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return fallback;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const title =
      typeof parsed.title === "string" && parsed.title.trim().length >= 4
        ? parsed.title.trim().slice(0, 72)
        : fallback.title;
    const dek =
      typeof parsed.dek === "string" && parsed.dek.trim().length >= 8
        ? parsed.dek.trim().slice(0, 168)
        : fallback.dek;
    const pullQuote = verifyPullQuoteAgainstRedacted(
      typeof parsed.pullQuote === "string" ? parsed.pullQuote : fallback.pullQuote,
      redactedTexts,
      148,
    );
    const kind =
      typeof parsed.kind === "string" &&
      (THREAD_SHARE_ART_KINDS as ReadonlyArray<string>).includes(parsed.kind)
        ? (parsed.kind as ThreadShareArtKind)
        : fallback.kind;
    const palette =
      typeof parsed.palette === "string" &&
      (THREAD_SHARE_ART_PALETTES as ReadonlyArray<string>).includes(parsed.palette)
        ? (parsed.palette as ThreadShareArtPalette)
        : fallback.palette;
    const motif =
      typeof parsed.motif === "string" &&
      (THREAD_SHARE_ART_MOTIFS as ReadonlyArray<string>).includes(parsed.motif)
        ? (parsed.motif as ThreadShareArtMotif)
        : fallback.motif;
    const nodes = Array.isArray(parsed.nodes)
      ? parsed.nodes
          .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
          .slice(0, 6)
      : fallback.nodes;
    const chapters: Array<ThreadShareChapter> = Array.isArray(parsed.chapters)
      ? parsed.chapters
          .filter(
            (c): c is { title: string; startMessageId: string } =>
              typeof c === "object" &&
              c !== null &&
              typeof (c as { title?: unknown }).title === "string" &&
              typeof (c as { startMessageId?: unknown }).startMessageId === "string" &&
              validMessageIds.has((c as { startMessageId: string }).startMessageId),
          )
          .slice(0, 6)
          .map((c) => ({ title: c.title.trim().slice(0, 60), startMessageId: c.startMessageId }))
      : [];
    const highlights: Array<ThreadShareHighlight> = Array.isArray(parsed.highlights)
      ? parsed.highlights
          .filter(
            (h): h is { messageId: string; note: string } =>
              typeof h === "object" &&
              h !== null &&
              typeof (h as { messageId?: unknown }).messageId === "string" &&
              typeof (h as { note?: unknown }).note === "string" &&
              validMessageIds.has((h as { messageId: string }).messageId),
          )
          .slice(0, 5)
          .map((h) => ({ messageId: h.messageId, note: h.note.trim().slice(0, 120) }))
      : [];

    return {
      title,
      dek,
      pullQuote,
      kind,
      palette,
      motif,
      nodes: nodes.length >= 3 ? nodes : fallback.nodes,
      chapters: chapters.length > 0 ? chapters : fallback.chapters,
      highlights: highlights.length > 0 ? highlights : fallback.highlights,
    };
  } catch {
    return fallback;
  }
}

export class ThreadShareService extends Context.Service<
  ThreadShareService,
  {
    readonly publish: (
      input: ThreadSharePublishInput,
    ) => Effect.Effect<ThreadSharePublishResult, ThreadShareError>;
    readonly list: (
      input: ThreadShareListInput,
    ) => Effect.Effect<ThreadShareListResult, ThreadShareError>;
    readonly update: (
      input: ThreadShareUpdateInput,
    ) => Effect.Effect<ThreadSharePublishResult, ThreadShareError>;
    readonly revoke: (
      input: ThreadShareRevokeInput,
    ) => Effect.Effect<ThreadShareRevokeResult, ThreadShareError>;
    readonly feedback: (
      input: ThreadShareFeedbackInput,
    ) => Effect.Effect<ThreadShareFeedbackResult, ThreadShareError>;
  }
>()("t3/share/ThreadShareService") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;

  const readEnvId = () =>
    fileSystem.readFileString(serverConfig.environmentIdPath).pipe(
      Effect.map((raw) => raw.trim() || "local"),
      Effect.orElseSucceed(() => "local"),
    );

  const loadConfigOpt = () =>
    fileSystem.readFileString(resolveShareStatePath(path, "instant.json")).pipe(
      Effect.map(parseInstantConfig),
      Effect.orElseSucceed(() => null),
    );

  const requireConfig = (): Effect.Effect<InstantShareConfig, ThreadShareError> =>
    loadConfigOpt().pipe(
      Effect.filterOrFail(
        (cfg): cfg is InstantShareConfig => cfg !== null,
        () =>
          new ThreadShareError({
            reason: "not_configured",
            detail:
              "Self-hosted InstantDB thread sharing is not configured (~/.t3-custom/threads-share/instant.json is missing or has no apiUrl, appId, adminToken or publicOrigin).",
          }),
      ),
    );

  // Read at each check, so a client added to the list counts without a restart.
  const requireClientProjects = (): Effect.Effect<ClientProjects, ThreadShareError> =>
    fileSystem.readFileString(resolveShareStatePath(path, "client-projects.json")).pipe(
      Effect.map((raw) => parseClientProjects(raw, NodeOS.homedir())),
      Effect.orElseSucceed(() => null),
      Effect.filterOrFail(
        (clients): clients is ClientProjects => clients !== null,
        () =>
          new ThreadShareError({
            reason: "not_configured",
            detail:
              'Public sharing needs the list of client projects, and ~/.t3-custom/threads-share/client-projects.json is missing or unreadable. It holds {"names": [], "folders": []}. Use Cloudflare Access users or Private until then.',
          }),
      ),
    );

  const instantPostText = Effect.fn("ThreadShareService.instantPostText")(
    function* (cfg: InstantShareConfig, endpoint: string, payload: unknown, timeoutMs: number) {
      const request = yield* HttpClientRequest.post(`${cfg.apiUrl}${endpoint}`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${cfg.adminToken}`),
        HttpClientRequest.setHeader("app-id", cfg.appId),
        HttpClientRequest.bodyJson(payload),
      );
      const response = yield* httpClient.execute(request).pipe(Effect.timeout(timeoutMs));
      const text = yield* response.text;
      if (response.status < 200 || response.status >= 300) {
        return yield* new ThreadShareError({
          reason: "instant_unavailable",
          detail: `InstantDB ${endpoint} ${response.status}: ${text.slice(0, 240)}`,
        });
      }
      return text;
    },
    Effect.mapError((err) =>
      isThreadShareError(err)
        ? err
        : new ThreadShareError({
            reason: "instant_unavailable",
            detail: err instanceof Error ? err.message : String(err),
          }),
    ),
  );

  const instantQuery = <T>(cfg: InstantShareConfig, query: Record<string, unknown>) =>
    instantPostText(cfg, "/admin/query", { query }, 8_000).pipe(
      Effect.map((text) => safeJsonParse<T>(text, {} as T)),
    );

  const instantTransact = (cfg: InstantShareConfig, steps: ReadonlyArray<ReadonlyArray<unknown>>) =>
    instantPostText(cfg, "/admin/transact", { steps }, 10_000).pipe(
      Effect.map((text) => safeJsonParse<Record<string, unknown>>(text, {})),
    );

  const signOutEmail = (cfg: InstantShareConfig, email: string) =>
    instantPostText(cfg, "/admin/sign_out", { email: email.trim().toLowerCase() }, 5_000).pipe(
      Effect.ignore,
    );

  const ensureUserExists = (cfg: InstantShareConfig, email: string) =>
    instantPostText(
      cfg,
      "/admin/refresh_tokens",
      { email: email.trim().toLowerCase() },
      5_000,
    ).pipe(Effect.ignore);

  const warmOgArtPng = (slug: string, artHash: string) =>
    httpClient
      .execute(
        HttpClientRequest.get(
          `${LOCAL_SHARE_SERVER}/og/${encodeURIComponent(slug)}/art.${encodeURIComponent(artHash)}.png`,
        ),
      )
      .pipe(Effect.timeout("10 seconds"), Effect.ignore);

  const mapShareRow = (
    publicOrigin: string,
    row: InstantShareRow,
    artHash: string,
  ): ThreadShareRecord => {
    const urls = buildUrls({
      publicOrigin,
      slug: row.slug,
      artHash,
      envId: row.envId,
      threadId: row.threadId,
      messageId: row.anchorMessageId ?? null,
    });
    return {
      id: row.id,
      threadId: row.threadId as ThreadId,
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      projectName: row.projectName ?? null,
      modelLabel: row.modelLabel ?? null,
      visibility: row.visibility,
      allowedEmails: (row.grants ?? []).map((g) => g.email).toSorted(),
      mode: row.mode,
      liveUntil: row.liveUntil ?? null,
      expiresAt: row.expiresAt ?? null,
      allowComments: row.allowComments,
      teaserOnly: row.teaserOnly,
      includeTools: row.includeTools,
      issueNumber: row.issueNumber,
      messageCount: row.messages?.length ?? 0,
      chapters: safeJsonParse<ReadonlyArray<ThreadShareChapter>>(row.chaptersJson, []),
      highlights: safeJsonParse<ReadonlyArray<ThreadShareHighlight>>(row.highlightsJson, []),
      ...urls,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  };

  const mapOgCardRow = (
    publicOrigin: string,
    card: InstantOgCardRow,
    envId: string,
  ): ThreadShareOgCardSummary => {
    const urls = buildUrls({
      publicOrigin,
      slug: card.slug,
      artHash: card.artHash,
      envId,
      threadId: card.threadId,
      messageId: card.messageId ?? null,
    });
    return {
      slug: card.slug,
      messageId: card.messageId ?? null,
      title: card.title,
      dek: card.dek,
      pullQuote: card.pullQuote ?? null,
      kind: card.kind,
      palette: card.palette,
      artHash: card.artHash,
      issueNumber: card.issueNumber,
      teaserOnly: card.teaserOnly,
      ...urls,
    };
  };

  /** Runs T3's in-server TextGeneration model to produce editorial copy, chapters, highlights & art direction. */
  const summarizeWithT3Agent = Effect.fn("ThreadShareService.summarizeWithT3Agent")(
    function* (input: {
      readonly projectId: Parameters<typeof resolveProjectSettings>[1];
      readonly cwd: string;
      readonly threadTitle: string;
      readonly projectName: string | null;
      readonly messages: ReadonlyArray<{
        readonly sourceMessageId: string;
        readonly ord: number;
        readonly role: string;
        readonly body: string;
      }>;
      readonly anchorMessageId: string | null;
    }) {
      const fallback = buildHeuristicBrief({
        threadTitle: input.threadTitle,
        projectName: input.projectName,
        messages: input.messages,
        anchorMessageId: input.anchorMessageId,
      });

      const anchorMsg = input.anchorMessageId
        ? input.messages.find((m) => m.sourceMessageId === input.anchorMessageId)
        : undefined;

      const transcriptExcerpt = (
        anchorMsg
          ? [
              `ANCHORED MESSAGE (id=${anchorMsg.sourceMessageId}, ord=${anchorMsg.ord}, role=${anchorMsg.role}):\n${stripEntityMaskMarkers(anchorMsg.body).slice(0, 2600)}`,
              ...input.messages
                .slice(Math.max(0, anchorMsg.ord - 3), anchorMsg.ord + 2)
                .map(
                  (m) =>
                    `[id=${m.sourceMessageId} #${m.ord} ${m.role}] ${stripEntityMaskMarkers(m.body).slice(0, 500)}`,
                ),
            ]
          : input.messages
              .slice(-24)
              .map(
                (m) =>
                  `[id=${m.sourceMessageId} #${m.ord} ${m.role}] ${stripEntityMaskMarkers(m.body).slice(0, 600)}`,
              )
      )
        .join("\n\n")
        .slice(0, 9000);

      const prompt = [
        "You are the editorial art director for T3 Shared Threads.",
        "Analyze this already-redacted coding conversation and output ONLY a valid JSON object (no markdown fences, no prose).",
        "Required JSON keys:",
        '- "title": punchy editorial headline <= 64 chars',
        '- "dek": crisp 1-2 sentence summary <= 155 chars explaining the key insight or outcome',
        '- "pullQuote": a verbatim quote <= 140 chars copied directly from the transcript below',
        `- "kind": one of ${ART_KINDS_JSON} ${anchorMsg ? '(prefer "highlighted-message" since a specific message is anchored)' : ""}`,
        `- "palette": one of ${ART_PALETTES_JSON}`,
        `- "motif": one of ${ART_MOTIFS_JSON}`,
        '- "nodes": array of 4 to 6 short technical concept labels (1-2 words each) from this thread',
        '- "chapters": array of 2 to 5 objects {"title": string <= 48 chars, "startMessageId": exact message id from [id=...]}',
        '- "highlights": array of 1 to 3 objects {"messageId": exact message id from [id=...], "note": short takeaway <= 96 chars}',
        "",
        `Project: ${input.projectName ?? "T3 Code"}`,
        `Thread Title: ${stripEntityMaskMarkers(input.threadTitle)}`,
        "",
        "TRANSCRIPT:",
        transcriptExcerpt,
      ].join("\n");

      const redactedTexts = anchorMsg
        ? [
            stripEntityMaskMarkers(anchorMsg.body),
            ...input.messages.map((m) => stripEntityMaskMarkers(m.body)),
          ]
        : input.messages.map((m) => stripEntityMaskMarkers(m.body));
      const validIds = new Set(input.messages.map((m) => m.sourceMessageId));

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (!settings) return fallback;
      const resolved = resolveProjectSettings(settings, input.projectId).settings;
      const modelSelection = resolved.textGenerationModelSelection;

      const generated = yield* textGeneration
        .generateTranscriptionPostProcessing({
          cwd: input.cwd,
          prompt,
          modelSelection,
        })
        .pipe(
          Effect.timeout("18 seconds"),
          Effect.orElseSucceed(() => null),
        );

      if (!generated?.transcription) return fallback;
      return parseSummarizerJson(generated.transcription, fallback, redactedTexts, validIds);
    },
  );

  const buildRedactedMessages = (
    rawMessages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    secrets: ReadonlyArray<string>,
    shareSalt: string,
    rotateDaily: boolean,
  ) => {
    const completed = rawMessages
      .filter(
        (m) =>
          !m.streaming && (m.role === "user" || m.role === "assistant") && m.text.trim().length > 0,
      )
      .slice(-MAX_PUBLISHED_MESSAGES);

    return completed.map((m, index) => {
      const scrubbed = redactSharedText(m.text, {
        extraSecrets: secrets,
        shareSalt,
        rotateDaily,
        markRedacted: true,
      });
      const hasCode = scrubbed.includes("```");
      return {
        sourceMessageId: m.id,
        ord: index + 1,
        role: m.role as "user" | "assistant",
        kind: hasCode ? ("code" as const) : ("text" as const),
        body: scrubbed,
        createdAt: DateTime.toEpochMillis(m.createdAt),
        durationMs: Math.max(
          0,
          DateTime.toEpochMillis(m.updatedAt) - DateTime.toEpochMillis(m.createdAt),
        ),
      };
    });
  };

  const buildDnaTicks = (
    messages: ReadonlyArray<{
      readonly sourceMessageId: string;
      readonly ord: number;
      readonly role: "user" | "assistant";
      readonly kind: "text" | "code";
      readonly body: string;
    }>,
    anchorMessageId: string | null,
  ): ReadonlyArray<ThreadDnaTick> => {
    const maxLen = Math.max(200, ...messages.map((m) => m.body.length));
    return messages.slice(-88).map((m) => ({
      ord: m.ord,
      role: m.role,
      kind: m.kind,
      weight: Math.min(1, Math.max(0.2, Math.sqrt(m.body.length / maxLen))),
      ...(anchorMessageId && m.sourceMessageId === anchorMessageId ? { highlighted: true } : {}),
    }));
  };

  const syncThreadMessagesOnly = Effect.fn("ThreadShareService.syncThreadMessagesOnly")(function* (
    threadId: ThreadId,
  ) {
    const cfg = yield* loadConfigOpt();
    if (!cfg) return;
    const existingRes = yield* instantQuery<{ shares?: ReadonlyArray<InstantShareRow> }>(cfg, {
      shares: { $: { where: { threadId } } },
    }).pipe(Effect.orElseSucceed(() => ({ shares: [] })));
    const share = existingRes.shares?.[0];
    if (!share || share.revokedAt || share.mode !== "live") return;
    const now = yield* Clock.currentTimeMillis;
    if (share.liveUntil && share.liveUntil <= now) return;

    const projection = yield* orchestrator
      .getThreadRecords(threadId, ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    if (!projection) return;

    const secrets = collectRuntimeEnvSecrets();
    const shareSalt = `${cfg.adminToken}:${threadId}`;
    const redacted = buildRedactedMessages(
      projection.messages,
      secrets,
      shareSalt,
      share.mode === "live",
    );
    const steps: Array<ReadonlyArray<unknown>> = [
      ["update", "shares", share.id, { updatedAt: now }],
    ];
    for (const msg of redacted) {
      const entityId = deterministicShareEntityId(`${threadId}:${msg.sourceMessageId}`);
      steps.push([
        "update",
        "messages",
        entityId,
        {
          sourceMessageId: msg.sourceMessageId,
          ord: msg.ord,
          role: msg.role,
          kind: msg.kind,
          body: msg.body,
          createdAt: msg.createdAt,
          durationMs: msg.durationMs,
        },
      ]);
      steps.push(["link", "messages", entityId, { share: share.id }]);
    }
    yield* instantTransact(cfg, steps).pipe(Effect.ignore);
  });

  // Live "On Air" background watcher: syncs completed turns/messages (never mid-stream tokens!) for live shares.
  yield* Effect.forkScoped(
    orchestrator.streamDomainEvents.pipe(
      Stream.runForEach((event) => {
        if (
          (event.type === "message.updated" && !event.payload.streaming) ||
          (event.type === "run.updated" &&
            (event.payload.status === "completed" || event.payload.status === "failed")) ||
          event.type === "thread.metadata-updated"
        ) {
          if (event.threadId) {
            return syncThreadMessagesOnly(event.threadId);
          }
        }
        return Effect.void;
      }),
      Effect.ignore,
    ),
  );

  const publish: ThreadShareService["Service"]["publish"] = Effect.fn("ThreadShareService.publish")(
    function* (input) {
      const cfg = yield* requireConfig();
      const envId = yield* readEnvId();

      const projection = yield* orchestrator
        .getThreadRecords(input.threadId, ["messages", "runs"])
        .pipe(
          Effect.tapError((cause) =>
            Effect.logDebug("ThreadShareService.publish could not read thread", {
              threadId: input.threadId,
              cause,
            }),
          ),
          Effect.mapError(
            () =>
              new ThreadShareError({
                reason: "thread_not_found",
                detail: "Could not read thread for sharing.",
              }),
          ),
        );

      const projectOpt = yield* projects
        .get(projection.thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const workspacePath =
        projection.thread.worktreePath ??
        (Option.isSome(projectOpt) ? projectOpt.value.workspaceRoot : null);
      const projectName = Option.isSome(projectOpt) ? projectOpt.value.title : null;

      const existingQuery = yield* instantQuery<{
        shares?: ReadonlyArray<InstantShareRow>;
        ogCards?: ReadonlyArray<InstantOgCardRow>;
      }>(cfg, {
        shares: { grants: {}, messages: {} },
        ogCards: { $: { where: { threadId: input.threadId } } },
      });

      const allShares = existingQuery.shares ?? [];
      const existingShare = allShares.find((s) => s.threadId === input.threadId);
      const visibility: ThreadShareVisibility =
        input.visibility ?? existingShare?.visibility ?? "public";

      if (
        visibility === "public" &&
        isClientProjectPath(workspacePath, yield* requireClientProjects())
      ) {
        return yield* new ThreadShareError({
          reason: "client_project_public_forbidden",
          detail:
            "Public sharing is disabled for client workspaces. Use Cloudflare Access users or Private instead.",
        });
      }

      const mode = input.mode ?? existingShare?.mode ?? "snapshot";
      const shareSalt = `${cfg.adminToken}:${input.threadId}`;
      const secrets = collectRuntimeEnvSecrets();
      const redactedMessages = buildRedactedMessages(
        projection.messages,
        secrets,
        shareSalt,
        mode === "live",
      );
      const anchorMessageId = input.messageId ?? null;
      const anchorMsg = anchorMessageId
        ? redactedMessages.find((m) => m.sourceMessageId === anchorMessageId)
        : undefined;

      const existingCards = (existingQuery.ogCards ?? []).filter((c) => !c.revokedAt);
      const existingCardForTarget = anchorMessageId
        ? existingCards.find((c) => c.messageId === anchorMessageId)
        : existingCards.find((c) => !c.messageId);

      const shouldSummarize =
        input.regenerateArt === true ||
        !existingShare ||
        (anchorMessageId !== null && !existingCardForTarget);

      const brief = shouldSummarize
        ? yield* summarizeWithT3Agent({
            projectId: projection.thread.projectId,
            cwd: workspacePath || NodeOS.homedir(),
            threadTitle: redactSharedText(projection.thread.title, {
              extraSecrets: secrets,
              shareSalt,
              rotateDaily: mode === "live",
            }),
            projectName,
            messages: redactedMessages,
            anchorMessageId,
          })
        : {
            title: existingCardForTarget?.title ?? existingShare.title,
            dek: existingCardForTarget?.dek ?? existingShare.summary,
            pullQuote: existingCardForTarget?.pullQuote ?? "",
            kind: input.kind ?? existingCardForTarget?.kind ?? "essay",
            palette: input.palette ?? existingCardForTarget?.palette ?? "riso-cream",
            motif: existingCardForTarget?.motif ?? "grid-study",
            nodes: safeJsonParse<Partial<ThreadShareArtInput>>(
              existingCardForTarget?.artSpecJson,
              {},
            ).nodes ?? [projectName ?? "T3 Code", "InstantDB", "Thread"],
            chapters: safeJsonParse<ReadonlyArray<ThreadShareChapter>>(
              existingShare.chaptersJson,
              [],
            ),
            highlights: safeJsonParse<ReadonlyArray<ThreadShareHighlight>>(
              existingShare.highlightsJson,
              [],
            ),
          };

      const finalKind: ThreadShareArtKind = input.kind ?? brief.kind;
      const finalPalette: ThreadShareArtPalette = input.palette ?? brief.palette;
      const now = yield* Clock.currentTimeMillis;
      const shareId = existingShare?.id ?? deterministicShareEntityId(`share:${input.threadId}`);
      const maxIssue = allShares.reduce((acc, s) => Math.max(acc, s.issueNumber || 0), 0);
      const issueNumber = existingShare?.issueNumber || maxIssue + 1;
      const threadSlug = existingShare?.slug ?? randomSlug();
      const cardSlug = existingCardForTarget?.slug ?? (anchorMessageId ? randomSlug() : threadSlug);

      const liveMinutes = input.liveDurationMinutes ?? DEFAULT_LIVE_MINUTES;
      const liveUntil =
        mode === "live"
          ? input.mode === "live" || !existingShare?.liveUntil
            ? now + liveMinutes * 60 * 1000
            : existingShare.liveUntil
          : null;

      const allowComments = input.allowComments ?? existingShare?.allowComments ?? true;
      const includeTools = input.includeTools ?? existingShare?.includeTools ?? false;
      const defaultTeaserOnly = visibility !== "public";
      const teaserOnly =
        input.teaserOnly ??
        (input.visibility !== undefined
          ? defaultTeaserOnly
          : (existingShare?.teaserOnly ?? defaultTeaserOnly));

      const allowedEmails =
        input.allowedEmails !== undefined
          ? normalizeEmails(input.allowedEmails)
          : (existingShare?.grants ?? []).map((g) => g.email);

      const codeBlocks = redactedMessages.filter((m) => m.kind === "code").length;
      const turns = Math.max(1, redactedMessages.filter((m) => m.role === "user").length);
      const stats = {
        turns,
        messages: redactedMessages.length,
        codeBlocks,
        highlightedOrd: anchorMsg?.ord ?? null,
      };
      const dnaTicks = buildDnaTicks(redactedMessages, anchorMessageId);
      const modelLabel = projection.thread.modelSelection?.model ?? null;

      const artInput: ThreadShareArtInput = {
        site: new URL(cfg.publicOrigin).host,
        slug: cardSlug,
        issueNumber,
        title: stripEntityMaskMarkers(brief.title),
        dek: stripEntityMaskMarkers(brief.dek),
        pullQuote: brief.pullQuote ? stripEntityMaskMarkers(brief.pullQuote) : null,
        kind: finalKind,
        palette: finalPalette,
        motif: brief.motif,
        nodes: brief.nodes,
        projectName,
        modelLabel,
        stats,
        dnaTicks,
        teaserOnly,
        visibility,
        isLive: mode === "live" && (liveUntil === null || liveUntil > now),
      };

      const artHash = computeOgArtHash(artInput);

      const steps: Array<ReadonlyArray<unknown>> = [
        [
          "update",
          "shares",
          shareId,
          {
            threadId: input.threadId,
            envId,
            slug: threadSlug,
            projectName: projectName ?? "",
            modelLabel: modelLabel ?? "",
            title: existingShare && anchorMessageId ? existingShare.title : brief.title,
            summary: existingShare && anchorMessageId ? existingShare.summary : brief.dek,
            visibility,
            scope: anchorMessageId ? "message" : "thread",
            ...(anchorMessageId ? { anchorMessageId } : {}),
            mode,
            ...(liveUntil !== null ? { liveUntil } : { liveUntil: null }),
            allowComments,
            teaserOnly,
            includeTools,
            chaptersJson: toJsonString(brief.chapters),
            highlightsJson: toJsonString(brief.highlights),
            dnaTicksJson: toJsonString(dnaTicks),
            statsJson: toJsonString(stats),
            issueNumber,
            forkable: true,
            revokedAt: null,
            createdAt: existingShare?.createdAt ?? now,
            updatedAt: now,
          },
        ],
      ];

      // Replace grants cleanly when allowedEmails changed or on initial publish
      const oldGrants = existingShare?.grants ?? [];
      const removedEmails = oldGrants
        .map((g) => g.email)
        .filter((email) => !allowedEmails.includes(email));
      for (const oldGrant of oldGrants) {
        if (!allowedEmails.includes(oldGrant.email)) {
          steps.push(["delete", "grants", oldGrant.id]);
        }
      }
      for (const email of allowedEmails) {
        const grantId = deterministicShareEntityId(`grant:${shareId}:${email}`);
        steps.push([
          "update",
          "grants",
          grantId,
          { email, grantedAt: now, grantedBy: cfg.ownerEmail },
        ]);
        steps.push(["link", "grants", grantId, { share: shareId }]);
      }

      // Upsert scrubbed messages idempotently
      for (const msg of redactedMessages) {
        const entityId = deterministicShareEntityId(`${input.threadId}:${msg.sourceMessageId}`);
        steps.push([
          "update",
          "messages",
          entityId,
          {
            sourceMessageId: msg.sourceMessageId,
            ord: msg.ord,
            role: msg.role,
            kind: msg.kind,
            body: msg.body,
            ...(modelLabel && msg.role === "assistant" ? { model: modelLabel } : {}),
            createdAt: msg.createdAt,
            ...(msg.durationMs !== null ? { durationMs: msg.durationMs } : {}),
          },
        ]);
        steps.push(["link", "messages", entityId, { share: shareId }]);
      }

      // Upsert isolated OG card (no InstantDB link to shares!)
      const ogCardId = existingCardForTarget?.id ?? deterministicShareEntityId(`og:${cardSlug}`);
      steps.push([
        "update",
        "ogCards",
        ogCardId,
        {
          slug: cardSlug,
          shareId,
          threadId: input.threadId,
          ...(anchorMessageId ? { messageId: anchorMessageId } : { messageId: null }),
          title: brief.title,
          dek: brief.dek,
          pullQuote: brief.pullQuote || null,
          kind: finalKind,
          palette: finalPalette,
          motif: brief.motif,
          artHash,
          artSpecJson: toJsonString({
            nodes: brief.nodes,
            visibility,
            isLive: mode === "live",
          }),
          statsJson: toJsonString(stats),
          dnaTicksJson: toJsonString(dnaTicks),
          projectName: projectName ?? "",
          modelLabel: modelLabel ?? "",
          issueNumber,
          teaserOnly,
          revokedAt: null,
          createdAt: existingCardForTarget?.createdAt ?? now,
          updatedAt: now,
        },
      ]);

      // If this was a message-level share on a brand-new thread share, also create the thread-level OG card.
      let threadCardArtHash = artHash;
      if (anchorMessageId && !existingShare) {
        const threadCardId = deterministicShareEntityId(`og:${threadSlug}`);
        threadCardArtHash = computeOgArtHash({ ...artInput, slug: threadSlug });
        steps.push([
          "update",
          "ogCards",
          threadCardId,
          {
            slug: threadSlug,
            shareId,
            threadId: input.threadId,
            messageId: null,
            title: brief.title,
            dek: brief.dek,
            pullQuote: brief.pullQuote || null,
            kind: finalKind,
            palette: finalPalette,
            motif: brief.motif,
            artHash: threadCardArtHash,
            artSpecJson: toJsonString({
              nodes: brief.nodes,
              visibility,
              isLive: mode === "live",
            }),
            statsJson: toJsonString(stats),
            dnaTicksJson: toJsonString(dnaTicks),
            projectName: projectName ?? "",
            modelLabel: modelLabel ?? "",
            issueNumber,
            teaserOnly,
            revokedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ]);
      }

      yield* instantTransact(cfg, steps);

      // Pre-render & cache 1200x630 PNG on the local threads-share service before any crawler hits it.
      yield* warmOgArtPng(cardSlug, artHash);
      if (anchorMessageId && !existingShare) {
        yield* warmOgArtPng(threadSlug, threadCardArtHash);
      }

      // Ensure owner & granted emails exist in InstantDB $users, and sign out removed emails.
      yield* ensureUserExists(cfg, cfg.ownerEmail);
      for (const email of allowedEmails) {
        yield* ensureUserExists(cfg, email);
      }
      for (const removed of removedEmails) {
        yield* signOutEmail(cfg, removed);
      }

      const urls = buildUrls({
        publicOrigin: cfg.publicOrigin,
        slug: cardSlug,
        artHash,
        envId,
        threadId: input.threadId,
        messageId: anchorMessageId,
      });

      const ogCard: ThreadShareOgCardSummary = {
        slug: cardSlug,
        messageId: anchorMessageId,
        title: brief.title,
        dek: brief.dek,
        pullQuote: brief.pullQuote || null,
        kind: finalKind,
        palette: finalPalette,
        artHash,
        issueNumber,
        teaserOnly,
        ...urls,
      };

      const shareRecord: ThreadShareRecord = {
        id: shareId,
        threadId: input.threadId,
        slug: threadSlug,
        title: existingShare && anchorMessageId ? existingShare.title : brief.title,
        summary: existingShare && anchorMessageId ? existingShare.summary : brief.dek,
        projectName,
        modelLabel,
        visibility,
        allowedEmails,
        mode,
        liveUntil,
        expiresAt: existingShare?.expiresAt ?? null,
        allowComments,
        teaserOnly,
        includeTools,
        issueNumber,
        messageCount: redactedMessages.length,
        chapters: brief.chapters,
        highlights: brief.highlights,
        ...buildUrls({
          publicOrigin: cfg.publicOrigin,
          slug: threadSlug,
          artHash,
          envId,
          threadId: input.threadId,
          messageId: null,
        }),
        createdAt: existingShare?.createdAt ?? now,
        updatedAt: now,
      };

      return {
        share: shareRecord,
        ogCard,
        ...urls,
      };
    },
  );

  const list: ThreadShareService["Service"]["list"] = Effect.fn("ThreadShareService.list")(
    function* (input) {
      const cfg = yield* requireConfig();
      const envId = yield* readEnvId();
      const where = input.threadId ? { where: { threadId: input.threadId } } : undefined;
      const res = yield* instantQuery<{
        shares?: ReadonlyArray<InstantShareRow>;
        ogCards?: ReadonlyArray<InstantOgCardRow>;
      }>(cfg, {
        shares: { ...(where ? { $: where } : {}), grants: {}, messages: {} },
        ogCards: where ? { $: where } : {},
      });

      const activeCards = (res.ogCards ?? []).filter((c) => !c.revokedAt);
      const cardBySlug = new Map(activeCards.map((c) => [c.slug, c]));
      const shares = (res.shares ?? [])
        .filter((s) => !s.revokedAt)
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => mapShareRow(cfg.publicOrigin, s, cardBySlug.get(s.slug)?.artHash ?? "default"));
      const ogCards = activeCards
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .map((c) => mapOgCardRow(cfg.publicOrigin, c, envId));

      return { shares, ogCards };
    },
  );

  const update: ThreadShareService["Service"]["update"] = Effect.fn("ThreadShareService.update")(
    function* (input) {
      return yield* publish({
        threadId: input.threadId,
        ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
        ...(input.allowedEmails !== undefined ? { allowedEmails: input.allowedEmails } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.liveDurationMinutes !== undefined
          ? { liveDurationMinutes: input.liveDurationMinutes }
          : {}),
        ...(input.allowComments !== undefined ? { allowComments: input.allowComments } : {}),
        ...(input.teaserOnly !== undefined ? { teaserOnly: input.teaserOnly } : {}),
        ...(input.includeTools !== undefined ? { includeTools: input.includeTools } : {}),
        ...(input.regenerateArt !== undefined ? { regenerateArt: input.regenerateArt } : {}),
        ...(input.palette !== undefined ? { palette: input.palette } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
      });
    },
  );

  const revoke: ThreadShareService["Service"]["revoke"] = Effect.fn("ThreadShareService.revoke")(
    function* (input) {
      const cfg = yield* requireConfig();
      const res = yield* instantQuery<{
        shares?: ReadonlyArray<InstantShareRow>;
        ogCards?: ReadonlyArray<InstantOgCardRow>;
      }>(cfg, {
        shares: { $: { where: { threadId: input.threadId } }, grants: {} },
        ogCards: { $: { where: { threadId: input.threadId } } },
      });

      const now = yield* Clock.currentTimeMillis;
      const steps: Array<ReadonlyArray<unknown>> = [];

      if (input.slug) {
        const card = (res.ogCards ?? []).find((c) => c.slug === input.slug);
        if (!card) {
          return { revoked: false, threadId: input.threadId };
        }
        steps.push(["update", "ogCards", card.id, { revokedAt: now, updatedAt: now }]);
        yield* instantTransact(cfg, steps);
        return { revoked: true, threadId: input.threadId };
      }

      const share = res.shares?.[0];
      const cards = res.ogCards ?? [];
      if (!share && cards.length === 0) {
        return { revoked: false, threadId: input.threadId };
      }

      if (share) {
        // Cascade-deleting the share row blanks every live viewer and drops messages/grants immediately.
        steps.push(["delete", "shares", share.id]);
      }
      for (const card of cards) {
        steps.push(["update", "ogCards", card.id, { revokedAt: now, updatedAt: now }]);
      }
      yield* instantTransact(cfg, steps);

      for (const grant of share?.grants ?? []) {
        yield* signOutEmail(cfg, grant.email);
      }

      return { revoked: true, threadId: input.threadId };
    },
  );

  const feedback: ThreadShareService["Service"]["feedback"] = Effect.fn(
    "ThreadShareService.feedback",
  )(function* (input) {
    const cfg = yield* requireConfig();
    const res = yield* instantQuery<{ shares?: ReadonlyArray<InstantShareRow> }>(cfg, {
      shares: {
        $: { where: { threadId: input.threadId } },
        comments: {},
        reactions: {},
        cursors: {},
      },
    });
    const share = res.shares?.[0];
    if (!share) {
      return {
        threadId: input.threadId,
        comments: [],
        reactions: [],
        cursors: [],
      };
    }
    return {
      threadId: input.threadId,
      comments: (share.comments ?? [])
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .map((c) => ({
          id: c.id,
          messageId: c.messageId,
          body: c.body,
          authorEmail: c.authorEmail,
          authorName: c.authorName ?? null,
          kind: c.kind,
          status: c.status,
          createdAt: c.createdAt,
        })),
      reactions: (share.reactions ?? []).map((r) => ({
        id: r.id,
        messageId: r.messageId,
        emoji: r.emoji,
        authorEmail: r.authorEmail,
        createdAt: r.createdAt,
      })),
      cursors: (share.cursors ?? [])
        .toSorted((a, b) => b.seenAt - a.seenAt)
        .map((cur) => ({
          email: cur.email,
          lastOrd: cur.lastOrd,
          lastMessageId: cur.lastMessageId ?? null,
          seenAt: cur.seenAt,
        })),
    };
  });

  return ThreadShareService.of({
    publish,
    list,
    update,
    revoke,
    feedback,
  });
});

export const layer = Layer.effect(ThreadShareService, make);
