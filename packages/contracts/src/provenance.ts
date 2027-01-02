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

/**
 * Agent-Trace-compatible line range within a repository-relative file path.
 * `0` denotes a file-level attribution (deletion, binary file, or empty file) with no line span.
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
  url: TrimmedNonEmptyString,
  excerpt: Schema.String,
  speaker: Schema.optional(Schema.String),
});
export type Moment = typeof Moment.Type;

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

/** Compact versioned JSON payload stored in local Git Notes (`refs/notes/t3-provenance`). */
export const Note = Schema.Struct({
  schemaVersion: ProvenanceSchemaVersion,
  kind: Schema.Literal("commit"),
  commitSha: TrimmedNonEmptyString,
  recordedAt: IsoDateTime,
  entries: Schema.Array(Provenance),
});
export type Note = typeof Note.Type;

export const NoteJson = Schema.fromJsonString(Note);

export const ProvenanceLookupInput = Schema.Struct({
  cwd: NonBlankString,
  relativePath: Schema.optional(TrimmedNonEmptyString),
  commitSha: Schema.optional(TrimmedNonEmptyString),
  line: Schema.optional(PositiveInt),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
});
export type ProvenanceLookupInput = typeof ProvenanceLookupInput.Type;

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
