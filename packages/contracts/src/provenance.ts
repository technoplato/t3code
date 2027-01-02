import * as Schema from "effect/Schema";
import {
  CheckpointRef,
  IsoDateTime,
  MessageId,
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const PROVENANCE_SCHEMA_VERSION = 1 as const;
export const PROVENANCE_GIT_NOTES_REF = "refs/notes/t3-provenance" as const;

export const ProvenanceSchemaVersion = Schema.Literal(PROVENANCE_SCHEMA_VERSION);
export type ProvenanceSchemaVersion = typeof ProvenanceSchemaVersion.Type;

export const ProvenanceKind = Schema.Literals(["turn", "commit"]);
export type ProvenanceKind = typeof ProvenanceKind.Type;

export const COMMIT_SHA_PATTERN = /^[0-9a-fA-F]{4,40}$/;

const isCommitShaPrefix = Schema.makeFilter((value: string) => COMMIT_SHA_PATTERN.test(value), {
  expected: "a 4-40 character hexadecimal commit SHA",
});

export const CommitShaPrefix = TrimmedNonEmptyString.check(isCommitShaPrefix);
export type CommitShaPrefix = typeof CommitShaPrefix.Type;

const isHttpsUrl = Schema.makeFilter(
  (value: string) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  },
  {
    expected: "an https:// URL",
  },
);

export const HttpsUrl = TrimmedNonEmptyString.check(isHttpsUrl);
export type HttpsUrl = typeof HttpsUrl.Type;

/**
 * Agent-Trace-compatible line range within a repository-relative file path.
 * `0` denotes a file-level attribution (deleted, binary, or empty file) with no line span.
 */
export const Span = Schema.Struct({
  path: TrimmedNonEmptyString,
  startLine: NonNegativeInt,
  endLine: NonNegativeInt,
});
export type Span = typeof Span.Type;

export const AncestorRole = Schema.Literals(["root", "captain", "parent", "worker"]);
export type AncestorRole = typeof AncestorRole.Type;

export const Ancestor = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  link: TrimmedNonEmptyString,
  role: AncestorRole,
  createdBy: Schema.Literals(["user", "agent", "system"]),
});
export type Ancestor = typeof Ancestor.Type;

export const Moment = Schema.Struct({
  recordingId: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  sectionId: Schema.optional(TrimmedNonEmptyString),
  timestampSec: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  url: HttpsUrl,
  excerpt: Schema.String,
  speaker: Schema.optional(Schema.String),
});
export type Moment = typeof Moment.Type;

export const MomentKind = Schema.Literals(["sent", "received"]);
export type MomentKind = typeof MomentKind.Type;

export const TandemRecordingStatus = Schema.Literals(["recording", "paused", "live"]);
export type TandemRecordingStatus = typeof TandemRecordingStatus.Type;

/**
 * Single-word versioned ADT entity (`moment`) recording an ongoing Tandem recording's
 * deep link at the exact instant a T3 Code message was sent or received (`#5205`).
 */
export const MessageMoment = Schema.Struct({
  id: TrimmedNonEmptyString,
  schemaVersion: ProvenanceSchemaVersion,
  kind: MomentKind,
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  recordingId: TrimmedNonEmptyString,
  recordingNumber: Schema.NullOr(NonNegativeInt),
  segmentId: Schema.NullOr(TrimmedNonEmptyString),
  segmentNumber: Schema.NullOr(NonNegativeInt),
  offsetSeconds: Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  device: Schema.NullOr(Schema.String),
  status: TandemRecordingStatus,
  url: HttpsUrl,
  capturedAt: IsoDateTime,
});
export type MessageMoment = typeof MessageMoment.Type;

export const ProvenanceMessageMomentsInput = Schema.Struct({
  threadId: ThreadId,
  messageIds: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(500))),
});
export type ProvenanceMessageMomentsInput = typeof ProvenanceMessageMomentsInput.Type;

export const ProvenanceMessageMomentsResult = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  moments: Schema.Array(MessageMoment),
});
export type ProvenanceMessageMomentsResult = typeof ProvenanceMessageMomentsResult.Type;

export const ProvenanceSubscribeMessageMomentsInput = Schema.Struct({
  threadId: ThreadId,
});
export type ProvenanceSubscribeMessageMomentsInput =
  typeof ProvenanceSubscribeMessageMomentsInput.Type;

export const ProvenanceMessageMomentsStreamEvent = Schema.Union([
  Schema.Struct({
    schemaVersion: ProvenanceSchemaVersion,
    kind: Schema.Literal("snapshot"),
    moments: Schema.Array(MessageMoment),
  }),
  Schema.Struct({
    schemaVersion: ProvenanceSchemaVersion,
    kind: Schema.Literal("delta"),
    moments: Schema.Array(MessageMoment),
  }),
]);
export type ProvenanceMessageMomentsStreamEvent = typeof ProvenanceMessageMomentsStreamEvent.Type;

export const Prompt = Schema.Struct({
  messageId: Schema.optional(MessageId),
  threadId: ThreadId,
  threadLink: TrimmedNonEmptyString,
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type Prompt = typeof Prompt.Type;

const ProvenanceBaseFields = {
  id: TrimmedNonEmptyString,
  schemaVersion: ProvenanceSchemaVersion,
  repoDir: TrimmedNonEmptyString,
  cwd: TrimmedNonEmptyString,
  branch: Schema.NullOr(Schema.String),
  threadId: ThreadId,
  threadLink: TrimmedNonEmptyString,
  rootThreadId: ThreadId,
  rootThreadLink: TrimmedNonEmptyString,
  ancestorChain: Schema.Array(Ancestor),
  runId: Schema.NullOr(RunId),
  checkpointRef: Schema.NullOr(CheckpointRef),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  model: Schema.NullOr(Schema.String),
  promptText: Schema.NullOr(Schema.String),
  prompts: Schema.Array(Prompt),
  fileRanges: Schema.Array(Span),
  tandemMoments: Schema.Array(Moment),
  recordedAt: IsoDateTime,
};

export const TurnProvenance = Schema.Struct({
  ...ProvenanceBaseFields,
  kind: Schema.Literal("turn"),
  commitSha: Schema.NullOr(TrimmedNonEmptyString),
});
export type TurnProvenance = typeof TurnProvenance.Type;

export const CommitProvenance = Schema.Struct({
  ...ProvenanceBaseFields,
  kind: Schema.Literal("commit"),
  commitSha: TrimmedNonEmptyString,
  commitSubject: Schema.optional(Schema.String),
  patchId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  sourceTurnIds: Schema.Array(TrimmedNonEmptyString),
});
export type CommitProvenance = typeof CommitProvenance.Type;

/**
 * Single-word versioned ADT entity for code-to-T3-to-Tandem provenance.
 * Discriminated by `kind: "turn" | "commit"` and verified at both server and client boundaries.
 */
export const Provenance = Schema.Union([TurnProvenance, CommitProvenance]);
export type Provenance = typeof Provenance.Type;

export const ProvenanceJson = Schema.fromJsonString(Provenance);

/**
 * Strict allow-list entry serialized inside scrubbed Git Notes (`t3.provenance.notes = scrub`).
 * Contains zero local paths, zero thread/run/checkpoint identifiers, zero prompts, and zero audio/recording fields.
 */
export const ScrubbedNoteEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  schemaVersion: ProvenanceSchemaVersion,
  kind: Schema.Literal("commit"),
  commitSha: TrimmedNonEmptyString,
  branch: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  fileRanges: Schema.Array(Span),
  recordedAt: IsoDateTime,
});
export type ScrubbedNoteEntry = typeof ScrubbedNoteEntry.Type;

/** Scrubbed Git Note payload serialized strictly by allow-list. */
export const ScrubbedNote = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  kind: Schema.Literal("commit"),
  privacy: Schema.Literal("scrub"),
  commitSha: TrimmedNonEmptyString,
  recordedAt: IsoDateTime,
  entries: Schema.Array(ScrubbedNoteEntry),
});
export type ScrubbedNote = typeof ScrubbedNote.Type;

/** Full local-only Git Note payload (`t3.provenance.notes = local`). */
export const FullNote = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  kind: Schema.Literal("commit"),
  privacy: Schema.optional(Schema.Literal("local")),
  commitSha: TrimmedNonEmptyString,
  recordedAt: IsoDateTime,
  entries: Schema.Array(Provenance),
});
export type FullNote = typeof FullNote.Type;

/** Compact versioned JSON payload stored in local Git Notes (`refs/notes/t3-provenance`). */
export const Note = Schema.Union([ScrubbedNote, FullNote]);
export type Note = typeof Note.Type;

export const NoteJson = Schema.fromJsonString(Note);
export const ScrubbedNoteJson = Schema.fromJsonString(ScrubbedNote);
export const FullNoteJson = Schema.fromJsonString(FullNote);

export const ProvenanceLookupInput = Schema.Struct({
  cwd: NonBlankString,
  relativePath: Schema.optional(TrimmedNonEmptyString),
  commitSha: Schema.optional(CommitShaPrefix),
  line: Schema.optional(PositiveInt),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
});
export type ProvenanceLookupInput = typeof ProvenanceLookupInput.Type;

export const ProvenanceFilesInput = Schema.Struct({
  cwd: NonBlankString,
  relativePaths: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(500)),
});
export type ProvenanceFilesInput = typeof ProvenanceFilesInput.Type;

export const ProvenanceFilesResult = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  paths: Schema.Array(TrimmedNonEmptyString),
});
export type ProvenanceFilesResult = typeof ProvenanceFilesResult.Type;

export const ProvenanceLookupSource = Schema.Literals(["sqlite", "notes", "merged", "empty"]);
export type ProvenanceLookupSource = typeof ProvenanceLookupSource.Type;

export const ProvenanceLookupResult = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  entries: Schema.Array(Provenance),
  source: ProvenanceLookupSource,
});
export type ProvenanceLookupResult = typeof ProvenanceLookupResult.Type;

export class ProvenanceError extends Schema.TaggedError<ProvenanceError>()("ProvenanceError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Provenance ${this.operation} failed: ${this.detail}`;
  }
}

export const isProvenanceError = Schema.is(ProvenanceError);
