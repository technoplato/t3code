import * as Schema from "effect/Schema";

import { MessageId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ThreadShareVisibility = Schema.Literals(["public", "cloudflare_users", "private"]);
export type ThreadShareVisibility = typeof ThreadShareVisibility.Type;

export const ThreadShareMode = Schema.Literals(["snapshot", "live"]);
export type ThreadShareMode = typeof ThreadShareMode.Type;

export const ThreadShareArtKind = Schema.Literals([
  "code-diff",
  "architecture",
  "debugging",
  "highlighted-message",
  "essay",
]);
export type ThreadShareArtKind = typeof ThreadShareArtKind.Type;

export const ThreadShareArtPalette = Schema.Literals([
  "riso-cream",
  "cobalt-blueprint",
  "signal-coral",
  "terminal-amber",
  "obsidian-mint",
  "violet-press",
]);
export type ThreadShareArtPalette = typeof ThreadShareArtPalette.Type;

export const ThreadShareChapter = Schema.Struct({
  title: Schema.String,
  startMessageId: Schema.String,
});
export type ThreadShareChapter = typeof ThreadShareChapter.Type;

export const ThreadShareHighlight = Schema.Struct({
  messageId: Schema.String,
  note: Schema.String,
});
export type ThreadShareHighlight = typeof ThreadShareHighlight.Type;

export const ThreadShareOgCardSummary = Schema.Struct({
  slug: TrimmedNonEmptyString,
  messageId: Schema.NullOr(Schema.String),
  title: Schema.String,
  dek: Schema.String,
  pullQuote: Schema.NullOr(Schema.String),
  kind: ThreadShareArtKind,
  palette: ThreadShareArtPalette,
  artHash: Schema.String,
  issueNumber: Schema.Number,
  teaserOnly: Schema.Boolean,
  ogUrl: TrimmedNonEmptyString,
  artUrl: TrimmedNonEmptyString,
  directUrl: TrimmedNonEmptyString,
  deepLinkUrl: TrimmedNonEmptyString,
});
export type ThreadShareOgCardSummary = typeof ThreadShareOgCardSummary.Type;

export const ThreadShareRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  slug: TrimmedNonEmptyString,
  title: Schema.String,
  summary: Schema.String,
  projectName: Schema.NullOr(Schema.String),
  modelLabel: Schema.NullOr(Schema.String),
  visibility: ThreadShareVisibility,
  allowedEmails: Schema.Array(Schema.String),
  mode: ThreadShareMode,
  liveUntil: Schema.NullOr(Schema.Number),
  expiresAt: Schema.NullOr(Schema.Number),
  allowComments: Schema.Boolean,
  teaserOnly: Schema.Boolean,
  includeTools: Schema.Boolean,
  issueNumber: Schema.Number,
  messageCount: Schema.Number,
  chapters: Schema.Array(ThreadShareChapter),
  highlights: Schema.Array(ThreadShareHighlight),
  ogUrl: TrimmedNonEmptyString,
  artUrl: TrimmedNonEmptyString,
  directUrl: TrimmedNonEmptyString,
  deepLinkUrl: TrimmedNonEmptyString,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type ThreadShareRecord = typeof ThreadShareRecord.Type;

export const ThreadSharePublishInput = Schema.Struct({
  threadId: ThreadId,
  messageId: Schema.optional(Schema.NullOr(MessageId)),
  visibility: Schema.optional(ThreadShareVisibility),
  allowedEmails: Schema.optional(Schema.Array(Schema.String)),
  mode: Schema.optional(ThreadShareMode),
  liveDurationMinutes: Schema.optional(Schema.Number),
  allowComments: Schema.optional(Schema.Boolean),
  teaserOnly: Schema.optional(Schema.Boolean),
  includeTools: Schema.optional(Schema.Boolean),
  regenerateArt: Schema.optional(Schema.Boolean),
  palette: Schema.optional(ThreadShareArtPalette),
  kind: Schema.optional(ThreadShareArtKind),
});
export type ThreadSharePublishInput = typeof ThreadSharePublishInput.Type;

export const ThreadSharePublishResult = Schema.Struct({
  share: ThreadShareRecord,
  ogCard: ThreadShareOgCardSummary,
  ogUrl: TrimmedNonEmptyString,
  directUrl: TrimmedNonEmptyString,
  artUrl: TrimmedNonEmptyString,
  deepLinkUrl: TrimmedNonEmptyString,
});
export type ThreadSharePublishResult = typeof ThreadSharePublishResult.Type;

export const ThreadShareListInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
});
export type ThreadShareListInput = typeof ThreadShareListInput.Type;

export const ThreadShareListResult = Schema.Struct({
  shares: Schema.Array(ThreadShareRecord),
  ogCards: Schema.Array(ThreadShareOgCardSummary),
});
export type ThreadShareListResult = typeof ThreadShareListResult.Type;

export const ThreadShareUpdateInput = Schema.Struct({
  threadId: ThreadId,
  visibility: Schema.optional(ThreadShareVisibility),
  allowedEmails: Schema.optional(Schema.Array(Schema.String)),
  mode: Schema.optional(ThreadShareMode),
  liveDurationMinutes: Schema.optional(Schema.Number),
  allowComments: Schema.optional(Schema.Boolean),
  teaserOnly: Schema.optional(Schema.Boolean),
  includeTools: Schema.optional(Schema.Boolean),
  regenerateArt: Schema.optional(Schema.Boolean),
  palette: Schema.optional(ThreadShareArtPalette),
  kind: Schema.optional(ThreadShareArtKind),
});
export type ThreadShareUpdateInput = typeof ThreadShareUpdateInput.Type;

export const ThreadShareRevokeInput = Schema.Struct({
  threadId: ThreadId,
  slug: Schema.optional(TrimmedNonEmptyString),
});
export type ThreadShareRevokeInput = typeof ThreadShareRevokeInput.Type;

export const ThreadShareRevokeResult = Schema.Struct({
  revoked: Schema.Boolean,
  threadId: ThreadId,
});
export type ThreadShareRevokeResult = typeof ThreadShareRevokeResult.Type;

export const ThreadShareComment = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String,
  body: Schema.String,
  authorEmail: Schema.String,
  authorName: Schema.NullOr(Schema.String),
  kind: Schema.String,
  status: Schema.String,
  createdAt: Schema.Number,
});
export type ThreadShareComment = typeof ThreadShareComment.Type;

export const ThreadShareReaction = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String,
  emoji: Schema.String,
  authorEmail: Schema.String,
  createdAt: Schema.Number,
});
export type ThreadShareReaction = typeof ThreadShareReaction.Type;

export const ThreadShareCursor = Schema.Struct({
  email: Schema.String,
  lastOrd: Schema.Number,
  lastMessageId: Schema.NullOr(Schema.String),
  seenAt: Schema.Number,
});
export type ThreadShareCursor = typeof ThreadShareCursor.Type;

export const ThreadShareFeedbackInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadShareFeedbackInput = typeof ThreadShareFeedbackInput.Type;

export const ThreadShareFeedbackResult = Schema.Struct({
  threadId: ThreadId,
  comments: Schema.Array(ThreadShareComment),
  reactions: Schema.Array(ThreadShareReaction),
  cursors: Schema.Array(ThreadShareCursor),
});
export type ThreadShareFeedbackResult = typeof ThreadShareFeedbackResult.Type;

export class ThreadShareError extends Schema.TaggedError<ThreadShareError>()("ThreadShareError", {
  reason: Schema.Literals([
    "not_configured",
    "thread_not_found",
    "client_project_public_forbidden",
    "instant_unavailable",
    "share_not_found",
    "invalid_input",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
