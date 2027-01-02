import { CheckpointRef, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadCaptain } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  COMMIT_SHA_PATTERN,
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  type Ancestor,
  type AncestorRole,
  type CommitProvenance,
  type MessageMoment,
  type Moment,
  type Prompt,
  type Provenance,
  type ProvenanceFilesInput,
  type ProvenanceFilesResult,
  type ProvenanceLookupInput,
  type ProvenanceLookupResult,
  type ProvenanceMessageMomentsInput,
  type ProvenanceMessageMomentsResult,
  type ProvenanceMessageMomentsStreamEvent,
  type ProvenanceSubscribeMessageMomentsInput,
  type Span,
  type TurnProvenance,
} from "@t3tools/contracts/provenance";
import { threadLinkHref } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { mergeAndSortSpans, normalizeRepoRelativePath, spansMatchFileLine } from "./diffSpans.ts";
import {
  blameFileLine,
  computeCommitPatchId,
  diffRefsUnifiedZero,
  extractCherryPickSourceShas,
  inspectTurnGitAuthorship,
  installPostCommitHook,
  listDirtyPathsRelativeToHead,
  listProvenanceNoteCommitShas,
  postCommitHookStatus,
  readCommitMessage,
  readCommitNote,
  recentCommitsForFile,
  resolveCommitInfo,
  resolveCommitShaRef,
  resolveRepoContext,
  toRepoRelativePath,
  uninstallPostCommitHook,
  writeCommitNote,
  type NotesPrivacyMode,
  type PostCommitHookInstallOptions,
  type PostCommitHookResult,
} from "./gitNotes.ts";
import * as ProvenanceStore from "./ProvenanceStore.ts";
import { findTandemMoments } from "./tandemMoments.ts";

const MAX_ANCESTOR_DEPTH = 16;
const MAX_PROMPT_TEXT_CHARS = 2_000;
const DEFAULT_LOOKUP_LIMIT = 20;
const MAX_NOTE_FILES_SCAN_COMMITS = 20;
const PROMPT_TANDEM_AFTER_MS = 15_000;

const ThreadRowPayloadSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  createdBy: Schema.optional(Schema.Literals(["user", "agent", "system"])),
  captain: Schema.optional(Schema.NullOr(ThreadCaptain)),
  lineage: Schema.optional(
    Schema.Struct({
      parentThreadId: Schema.optional(Schema.NullOr(Schema.String)),
      rootThreadId: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});

const MessageRowPayloadSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  createdBy: Schema.optional(Schema.Literals(["user", "agent", "system"])),
  createdAt: Schema.optional(Schema.String),
  delegatedCompletion: Schema.optional(Schema.Unknown),
  notification: Schema.optional(Schema.Unknown),
});

function isWakeOnlyMessage(payload: typeof MessageRowPayloadSchema.Type): boolean {
  return (
    (payload.delegatedCompletion !== undefined && payload.delegatedCompletion !== null) ||
    (payload.notification !== undefined && payload.notification !== null)
  );
}

const CheckpointRefRowPayloadSchema = Schema.Struct({
  ref: Schema.optional(Schema.String),
});

const decodeThreadPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(ThreadRowPayloadSchema),
);
const decodeMessagePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(MessageRowPayloadSchema),
);
const decodeCheckpointRefPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(CheckpointRefRowPayloadSchema),
);

export interface RecordTurnProvenanceInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly scopeId: string;
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
  readonly baselineRef?: CheckpointRef | null | undefined;
  readonly baselineOrdinal?: number | undefined;
  readonly userMessageId?: MessageId | null | undefined;
  readonly fallbackPaths?: ReadonlyArray<string> | undefined;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly requestedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc;
  readonly recordingsDir?: string | undefined;
}

export interface BindCommitProvenanceInput {
  readonly cwd: string;
  readonly commitSha: string;
  readonly subject?: string | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly branch?: string | null | undefined;
  readonly recordingsDir?: string | undefined;
}

export interface BindCommitProvenanceResult {
  readonly bound: boolean;
  readonly commitSha: string | null;
  readonly boundTurnCount: number;
  readonly noteWritten: boolean;
  readonly notesPrivacyMode: NotesPrivacyMode | null;
  readonly entry: CommitProvenance | null;
}

interface ResolvedLineage {
  readonly threadLink: string;
  readonly rootThreadId: ThreadId;
  readonly rootThreadLink: string;
  readonly ancestorChain: ReadonlyArray<Ancestor>;
  readonly promptText: string | null;
  readonly prompts: ReadonlyArray<Prompt>;
  readonly originatingHumanPromptAtMs: number | null;
}

function truncatePrompt(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_PROMPT_TEXT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_PROMPT_TEXT_CHARS - 1).trimEnd()}…`;
}

function minIsoTimestamp(candidates: ReadonlyArray<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    if (trimmed.length === 0) continue;
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      if (parsed < bestMs) {
        bestMs = parsed;
        best = trimmed;
      }
    } else if (best === null || trimmed < best) {
      best = trimmed;
    }
  }
  return best;
}

function deduplicateMoments(moments: ReadonlyArray<Moment>): ReadonlyArray<Moment> {
  const byUrl = new Map<string, Moment>();
  for (const moment of moments) {
    if (!byUrl.has(moment.url)) {
      byUrl.set(moment.url, moment);
    }
  }
  return Array.from(byUrl.values()).slice(0, 12);
}

function deduplicatePrompts(prompts: ReadonlyArray<Prompt>): ReadonlyArray<Prompt> {
  const seen = new Set<string>();
  const result: Prompt[] = [];
  for (const prompt of prompts) {
    const key = prompt.messageId ?? `${prompt.threadId}:${prompt.text.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(prompt);
  }
  return result.slice(0, 8);
}

function filterEntrySpansForFile(entry: Provenance, relativePath?: string): Provenance {
  if (relativePath === undefined || relativePath.trim().length === 0) return entry;
  const target = normalizeRepoRelativePath(relativePath);
  const matching = entry.fileRanges.filter(
    (span) => normalizeRepoRelativePath(span.path) === target,
  );
  if (matching.length === entry.fileRanges.length) return entry;
  return { ...entry, fileRanges: matching };
}

function mergeLookupEntries(
  sqliteEntries: ReadonlyArray<Provenance>,
  noteEntries: ReadonlyArray<Provenance>,
  limit: number,
  options?: {
    readonly authoritativeCommitShas?: ReadonlySet<string> | undefined;
    readonly preferUncommitted?: boolean | undefined;
    readonly filterRelativePath?: string | undefined;
  },
): {
  readonly entries: ReadonlyArray<Provenance>;
  readonly source: ProvenanceLookupResult["source"];
} {
  const hasSqlite = sqliteEntries.length > 0;
  const hasNotes = noteEntries.length > 0;
  if (!hasSqlite && !hasNotes) {
    return { entries: [], source: "empty" };
  }

  const byId = new Map<string, Provenance>();
  // Prefer SQLite records when both exist (they carry full unredacted local links/prompts),
  // then add any Git Note records that SQLite does not know about (e.g., moved/cloned repo).
  for (const entry of noteEntries) {
    byId.set(entry.id, entry);
  }
  for (const entry of sqliteEntries) {
    byId.set(entry.id, entry);
  }

  const all = Array.from(byId.values());
  const coveredCommitShas = new Set(
    all
      .filter((entry): entry is CommitProvenance => entry.kind === "commit")
      .map((entry) => entry.commitSha.toLowerCase()),
  );
  const filtered = all.filter(
    (entry) =>
      entry.kind === "commit" ||
      entry.commitSha === null ||
      !coveredCommitShas.has(entry.commitSha.toLowerCase()),
  );

  const authoritative = options?.authoritativeCommitShas;
  const preferUncommitted = options?.preferUncommitted ?? true;

  const rankOf = (entry: Provenance): number => {
    if (
      authoritative !== undefined &&
      authoritative.size > 0 &&
      entry.commitSha !== null &&
      authoritative.has(entry.commitSha.toLowerCase())
    ) {
      return entry.kind === "commit" ? 0 : 1;
    }
    if (preferUncommitted && entry.kind === "turn" && entry.commitSha === null) {
      return 2;
    }
    return 3;
  };

  const sorted = filtered
    .toSorted((left, right) => {
      const leftRank = rankOf(left);
      const rightRank = rankOf(right);
      if (leftRank !== rightRank) return leftRank - rightRank;
      return right.recordedAt.localeCompare(left.recordedAt);
    })
    .slice(0, limit)
    .map((entry) => filterEntrySpansForFile(entry, options?.filterRelativePath));

  const source: ProvenanceLookupResult["source"] =
    hasSqlite && hasNotes ? "merged" : hasSqlite ? "sqlite" : "notes";
  return { entries: sorted, source };
}

export class ProvenanceService extends Context.Service<
  ProvenanceService,
  {
    readonly recordTurn: (
      input: RecordTurnProvenanceInput,
    ) => Effect.Effect<TurnProvenance | null, ProvenanceError>;
    readonly bindCommit: (
      input: BindCommitProvenanceInput,
    ) => Effect.Effect<BindCommitProvenanceResult, ProvenanceError>;
    readonly lookup: (
      input: ProvenanceLookupInput,
    ) => Effect.Effect<ProvenanceLookupResult, ProvenanceError>;
    readonly filesWithProvenance: (
      input: ProvenanceFilesInput,
    ) => Effect.Effect<ProvenanceFilesResult, ProvenanceError>;
    readonly messageMoments: (
      input: ProvenanceMessageMomentsInput,
    ) => Effect.Effect<ProvenanceMessageMomentsResult, ProvenanceError>;
    readonly subscribeMessageMoments: (
      input: ProvenanceSubscribeMessageMomentsInput,
    ) => Stream.Stream<ProvenanceMessageMomentsStreamEvent, ProvenanceError>;
    readonly momentsForMessage: (
      messageId: string,
    ) => Effect.Effect<ReadonlyArray<MessageMoment>, ProvenanceError>;
    readonly installHook: (
      cwd: string,
      options?: PostCommitHookInstallOptions,
    ) => Effect.Effect<PostCommitHookResult, ProvenanceError>;
    readonly hookStatus: (cwd: string) => Effect.Effect<PostCommitHookResult, ProvenanceError>;
    readonly uninstallHook: (cwd: string) => Effect.Effect<PostCommitHookResult, ProvenanceError>;
  }
>()("t3/provenance/ProvenanceService") {}

const make = Effect.gen(function* () {
  const store = yield* ProvenanceStore.ProvenanceStore;
  const sql = yield* SqlClient.SqlClient;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environmentIdentity = yield* Effect.serviceOption(
    ServerEnvironment.ServerEnvironmentIdentity,
  );
  const knownWorkspaces = yield* Effect.serviceOption(KnownWorkspaces.KnownWorkspaces);

  const provideEnv = <A, E>(
    effect: Effect.Effect<A, E, VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path>,
  ) =>
    effect.pipe(
      Effect.provideService(VcsProcess.VcsProcess, vcsProcess),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const assertKnownWorkspace = Effect.fnUntraced(function* (operation: string, cwd: string) {
    if (Option.isNone(knownWorkspaces)) return;
    yield* knownWorkspaces.value.assertContains(cwd).pipe(
      Effect.mapError(
        (cause) =>
          new ProvenanceError({
            operation,
            detail: cause.message,
            cause,
          }),
      ),
    );
  });

  const readEnvironmentId = Effect.fnUntraced(function* () {
    if (Option.isNone(environmentIdentity)) return null;
    return yield* environmentIdentity.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => null));
  });

  // Walks thread -> parent -> root with delegation cutoffs and direct SQL `createdBy = 'user'` lookup.
  const resolveLineageAndPrompts = Effect.fn("ProvenanceService.resolveLineageAndPrompts")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly cutoffIso: string;
      readonly userMessageId?: MessageId | null | undefined;
    }): Effect.fn.Return<ResolvedLineage> {
      const environmentId = yield* readEnvironmentId();
      const formatLink = (id: ThreadId) => threadLinkHref({ environmentId, threadId: id });

      // Read the triggering run message up front so reused child threads anchor their parent's
      // prompt cutoff to this turn's incoming delegation/follow-up message rather than thread birth.
      let leafAgentTriggerAtIso: string | null = null;
      let directPromptRow: {
        readonly message_id: string;
        readonly thread_id: string;
        readonly created_at: string;
        readonly payload_json: string;
      } | null = null;
      if (input.userMessageId !== undefined && input.userMessageId !== null) {
        const directRows = yield* sql<{
          readonly message_id: string;
          readonly thread_id: string;
          readonly created_at: string;
          readonly payload_json: string;
        }>`
          SELECT message_id, thread_id, created_at, payload_json
          FROM orchestration_v2_projection_messages
          WHERE message_id = ${input.userMessageId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        directPromptRow = directRows[0] ?? null;
        if (directPromptRow !== null && directPromptRow.thread_id === input.threadId) {
          const decodedDirect = decodeMessagePayload(directPromptRow.payload_json);
          if (
            decodedDirect._tag === "Some" &&
            decodedDirect.value.createdBy !== "user" &&
            !isWakeOnlyMessage(decodedDirect.value)
          ) {
            leafAgentTriggerAtIso = decodedDirect.value.createdAt ?? directPromptRow.created_at;
          }
        }
      }

      const chainLeafToRoot: Array<{
        readonly threadId: ThreadId;
        readonly title: string;
        readonly createdBy: "user" | "agent" | "system";
        readonly captain: boolean;
        readonly cutoffIso: string;
      }> = [];
      const visited = new Set<string>();
      let cursor: ThreadId | null = input.threadId;
      let cursorCutoffIso = input.cutoffIso;

      for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && cursor !== null; depth += 1) {
        if (visited.has(cursor)) break;
        visited.add(cursor);

        const threadRows = yield* sql<{
          readonly thread_id: string;
          readonly title: string;
          readonly created_at: string;
          readonly payload_json: string;
        }>`
          SELECT thread_id, title, created_at, payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${cursor}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));

        const row = threadRows[0];
        if (!row) {
          chainLeafToRoot.push({
            threadId: cursor,
            title: String(cursor),
            createdBy: depth === 0 ? "user" : "agent",
            captain: false,
            cutoffIso: cursorCutoffIso,
          });
          break;
        }

        const decoded = decodeThreadPayload(row.payload_json);
        const payload = decoded._tag === "Some" ? decoded.value : undefined;
        const title = payload?.title?.trim() || row.title.trim() || row.thread_id;
        const createdBy = payload?.createdBy ?? "user";
        const captain = payload?.captain !== undefined && payload?.captain !== null;
        chainLeafToRoot.push({
          threadId: cursor,
          title,
          createdBy,
          captain,
          cutoffIso: cursorCutoffIso,
        });

        const currentThreadId = cursor;
        const subagentRows: ReadonlyArray<{
          readonly thread_id: string;
          readonly started_at: string | null;
          readonly updated_at: string;
        }> = yield* sql<{
          readonly thread_id: string;
          readonly started_at: string | null;
          readonly updated_at: string;
        }>`
          SELECT thread_id, started_at, updated_at
          FROM orchestration_v2_projection_subagents
          WHERE child_thread_id = ${currentThreadId}
          ORDER BY COALESCE(started_at, updated_at) ASC
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        const subagentRow = subagentRows[0];

        const parentId =
          payload?.lineage?.parentThreadId?.trim() || subagentRow?.thread_id?.trim() || null;

        // Anchor the parent's prompt cutoff to the incoming agent/delegation trigger message for
        // THIS turn so follow-up work on a reused child thread credits the new ask, falling back
        // to thread/subagent creation time only when no incoming trigger message exists.
        let triggerAtIso: string | null = depth === 0 ? leafAgentTriggerAtIso : null;
        if (triggerAtIso === null && parentId !== null) {
          const triggerRows: ReadonlyArray<{
            readonly created_at: string;
            readonly payload_json: string;
          }> = yield* sql<{
            readonly created_at: string;
            readonly payload_json: string;
          }>`
            SELECT created_at, payload_json
            FROM orchestration_v2_projection_messages
            WHERE thread_id = ${currentThreadId}
              AND role = 'user'
              AND json_valid(payload_json)
              AND json_extract(payload_json, '$.createdBy') != 'user'
              AND json_extract(payload_json, '$.delegatedCompletion') IS NULL
              AND json_extract(payload_json, '$.notification') IS NULL
              AND created_at <= ${cursorCutoffIso}
            ORDER BY created_at DESC, message_id DESC
            LIMIT 1
          `.pipe(Effect.orElseSucceed(() => []));
          const latestTrigger = triggerRows[0];
          if (latestTrigger !== undefined) {
            const decodedTrigger = decodeMessagePayload(latestTrigger.payload_json);
            triggerAtIso =
              decodedTrigger._tag === "Some"
                ? (decodedTrigger.value.createdAt ?? latestTrigger.created_at)
                : latestTrigger.created_at;
          }
        }

        const nextCutoff =
          triggerAtIso !== null
            ? minIsoTimestamp([cursorCutoffIso, triggerAtIso])
            : minIsoTimestamp([cursorCutoffIso, row.created_at, subagentRow?.started_at]);
        if (nextCutoff !== null) {
          cursorCutoffIso = nextCutoff;
        }

        cursor = parentId !== null && parentId.length > 0 ? ThreadId.make(parentId) : null;
      }

      const chainRootToLeaf = [...chainLeafToRoot].toReversed();
      const ancestorChain: Ancestor[] = chainRootToLeaf.map((node, index) => {
        const isLast = index === chainRootToLeaf.length - 1;
        const role: AncestorRole =
          chainRootToLeaf.length > 1 && isLast
            ? "worker"
            : node.captain
              ? "captain"
              : index === 0
                ? "root"
                : "parent";
        return {
          threadId: node.threadId,
          title: node.title,
          link: formatLink(node.threadId),
          role,
          createdBy: node.createdBy,
        };
      });

      const rootNode = chainRootToLeaf[0];
      const rootThreadId = rootNode?.threadId ?? input.threadId;
      const humanPrompts: Prompt[] = [];
      let fallbackAgentPrompt: Prompt | null = null;

      // Check the direct run userMessageId first so direct human requests into the thread
      // always rank ahead of unrelated earlier captain chatter.
      if (directPromptRow !== null) {
        const direct = directPromptRow;
        const decoded = decodeMessagePayload(direct.payload_json);
        const text = decoded._tag === "Some" ? (decoded.value.text?.trim() ?? "") : "";
        if (decoded._tag === "Some" && text.length > 0 && !isWakeOnlyMessage(decoded.value)) {
          const directThreadId = ThreadId.make(direct.thread_id);
          const promptEntry: Prompt = {
            messageId: MessageId.make(direct.message_id),
            threadId: directThreadId,
            threadLink: formatLink(directThreadId),
            text: truncatePrompt(text),
            createdAt: decoded.value.createdAt ?? direct.created_at,
          };
          if (decoded.value.createdBy === "user") {
            humanPrompts.push(promptEntry);
          } else {
            fallbackAgentPrompt = promptEntry;
          }
        }
      }

      // Walk leaf -> parent -> root querying `createdBy = 'user'` directly in SQL with each
      // node's strict delegation/launch cutoff. Closer human requests rank FIRST ahead of older
      // ancestor chatter.
      for (const node of chainLeafToRoot) {
        const humanRows = yield* sql<{
          readonly message_id: string;
          readonly created_at: string;
          readonly payload_json: string;
        }>`
          SELECT message_id, created_at, payload_json
          FROM orchestration_v2_projection_messages
          WHERE thread_id = ${node.threadId}
            AND role = 'user'
            AND json_valid(payload_json)
            AND json_extract(payload_json, '$.createdBy') = 'user'
            AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
            AND json_extract(payload_json, '$.delegatedCompletion') IS NULL
            AND json_extract(payload_json, '$.notification') IS NULL
            AND created_at <= ${node.cutoffIso}
          ORDER BY created_at DESC, message_id DESC
          LIMIT 5
        `.pipe(Effect.orElseSucceed(() => []));

        let matchedHuman: Prompt | null = null;
        for (const msgRow of humanRows) {
          const decoded = decodeMessagePayload(msgRow.payload_json);
          if (decoded._tag === "None") continue;
          const text = decoded.value.text?.trim() ?? "";
          if (text.length === 0) continue;
          matchedHuman = {
            messageId: MessageId.make(msgRow.message_id),
            threadId: node.threadId,
            threadLink: formatLink(node.threadId),
            text: truncatePrompt(text),
            createdAt: decoded.value.createdAt ?? msgRow.created_at,
          };
          break;
        }

        if (matchedHuman !== null) {
          humanPrompts.push(matchedHuman);
        } else if (fallbackAgentPrompt === null) {
          const agentRows = yield* sql<{
            readonly message_id: string;
            readonly created_at: string;
            readonly payload_json: string;
          }>`
            SELECT message_id, created_at, payload_json
            FROM orchestration_v2_projection_messages
            WHERE thread_id = ${node.threadId}
              AND role = 'user'
              AND json_valid(payload_json)
              AND json_extract(payload_json, '$.delegatedCompletion') IS NULL
              AND json_extract(payload_json, '$.notification') IS NULL
              AND created_at <= ${node.cutoffIso}
            ORDER BY created_at DESC, message_id DESC
            LIMIT 3
          `.pipe(Effect.orElseSucceed(() => []));
          for (const msgRow of agentRows) {
            const decoded = decodeMessagePayload(msgRow.payload_json);
            if (decoded._tag === "None") continue;
            const text = decoded.value.text?.trim() ?? "";
            if (text.length === 0) continue;
            fallbackAgentPrompt = {
              messageId: MessageId.make(msgRow.message_id),
              threadId: node.threadId,
              threadLink: formatLink(node.threadId),
              text: truncatePrompt(text),
              createdAt: decoded.value.createdAt ?? msgRow.created_at,
            };
            break;
          }
        }
      }

      // Closest human prompt (direct thread request -> captain -> chief) ranks FIRST.
      const orderedHumanPrompts = deduplicatePrompts(humanPrompts);
      const primaryHumanPrompt = orderedHumanPrompts[0] ?? null;
      const parsedHumanAtMs =
        primaryHumanPrompt === null ? Number.NaN : Date.parse(primaryHumanPrompt.createdAt);
      const originatingHumanPromptAtMs = Number.isFinite(parsedHumanAtMs) ? parsedHumanAtMs : null;

      const prompts =
        orderedHumanPrompts.length > 0
          ? orderedHumanPrompts
          : fallbackAgentPrompt !== null
            ? [fallbackAgentPrompt]
            : [];
      const promptText = prompts[0]?.text ?? null;

      return {
        threadLink: formatLink(input.threadId),
        rootThreadId,
        rootThreadLink: formatLink(rootThreadId),
        ancestorChain,
        promptText,
        prompts,
        originatingHumanPromptAtMs,
      };
    },
  );

  const messageMomentToProvenanceMoment = (row: MessageMoment): Moment => {
    const recPart = row.recordingNumber !== null ? `R${row.recordingNumber}` : null;
    const segPart = row.segmentNumber !== null ? `#${row.segmentNumber}` : null;
    const primary = [recPart, segPart].filter(Boolean).join(" ");
    const devicePart = row.device?.trim() || null;
    const title = [primary || null, devicePart].filter(Boolean).join(" · ") || undefined;
    return {
      recordingId: row.recordingId,
      ...(title ? { title } : {}),
      ...(row.segmentId !== null ? { sectionId: row.segmentId } : {}),
      timestampSec: row.offsetSeconds ?? 0,
      url: row.url,
      excerpt: "",
    };
  };

  const findPromptAnchoredTandemMoments = Effect.fnUntraced(function* (input: {
    readonly promptMessageIds?: ReadonlyArray<MessageId> | undefined;
    readonly originatingHumanPromptAtMs: number | null;
    readonly maxEndMs?: number | undefined;
    readonly recordingsDir?: string | undefined;
  }): Effect.fn.Return<ReadonlyArray<Moment>> {
    // Instant O(1) SQLite lookup of captured `#5205` message moments before scanning transcripts.
    const promptMessageIds = input.promptMessageIds ?? [];
    if (promptMessageIds.length > 0) {
      const storedRows = yield* store
        .findMomentsByMessageIds(promptMessageIds)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<MessageMoment>));
      if (storedRows.length > 0) {
        const sentRows = storedRows.filter((row) => row.kind === "sent");
        const selected = sentRows.length > 0 ? sentRows : storedRows;
        return deduplicateMoments(selected.map(messageMomentToProvenanceMoment));
      }
    }

    // Fallback to `#5090` bounded transcript scan only for older messages without stored `moment` rows.
    if (input.originatingHumanPromptAtMs === null) return [];
    const windowStartMs = input.originatingHumanPromptAtMs;
    const rawWindowEndMs = input.originatingHumanPromptAtMs + PROMPT_TANDEM_AFTER_MS;
    const windowEndMs =
      input.maxEndMs !== undefined ? Math.min(rawWindowEndMs, input.maxEndMs) : rawWindowEndMs;
    return yield* findTandemMoments({
      windowStartMs,
      windowEndMs: Math.max(windowStartMs, windowEndMs),
      recordingsDir: input.recordingsDir,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  });

  const bindCommitInternal = Effect.fn("ProvenanceService.bindCommitInternal")(function* (
    input: BindCommitProvenanceInput & {
      readonly dirtyPathsToKeepPending?: ReadonlySet<string> | undefined;
    },
  ): Effect.fn.Return<BindCommitProvenanceResult, ProvenanceError> {
    const repo = yield* provideEnv(resolveRepoContext(input.cwd));
    if (repo === null) {
      return {
        bound: false,
        commitSha: null,
        boundTurnCount: 0,
        noteWritten: false,
        notesPrivacyMode: null,
        entry: null,
      };
    }

    const commitInfo = yield* provideEnv(
      resolveCommitInfo({ cwd: repo.topLevel, ref: input.commitSha, includePatchId: true }),
    );
    if (commitInfo === null) {
      return {
        bound: false,
        commitSha: null,
        boundTurnCount: 0,
        noteWritten: false,
        notesPrivacyMode: null,
        entry: null,
      };
    }

    const commitPaths = Array.from(new Set(commitInfo.fileRanges.map((span) => span.path)));
    // Empty-path commits (such as clean merge commits) never swallow unrelated pending turns.
    if (commitPaths.length === 0) {
      return {
        bound: false,
        commitSha: commitInfo.commitSha,
        boundTurnCount: 0,
        noteWritten: false,
        notesPrivacyMode: null,
        entry: null,
      };
    }

    // Scope pending turn matching strictly by canonical checkout root (`repo.topLevel`) + paths.
    const uncommittedTurns = yield* store.findUncommittedTurns({
      repoDir: repo.repoDir,
      cwd: repo.topLevel,
      paths: commitPaths,
      limit: 50,
    });

    const existingEntries = yield* store
      .findByCommit({ repoDir: repo.repoDir, commitSha: commitInfo.commitSha })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
    const existingCommit =
      existingEntries.find(
        (item): item is CommitProvenance =>
          item.kind === "commit" &&
          item.commitSha.toLowerCase() === commitInfo.commitSha.toLowerCase(),
      ) ?? null;

    const now = yield* DateTime.now;
    const recordedAt = DateTime.formatIso(now);

    let entry: CommitProvenance | null = null;
    if (uncommittedTurns.length > 0) {
      const latestTurn = uncommittedTurns[0]!;
      const commitPathSet = new Set(commitPaths);
      const turnSpansForCommit = uncommittedTurns.flatMap((turn) =>
        turn.fileRanges.filter((span) => commitPathSet.has(normalizeRepoRelativePath(span.path))),
      );
      const candidateRanges =
        commitInfo.fileRanges.length > 0 ? commitInfo.fileRanges : turnSpansForCommit;
      const fileRanges = ProvenanceStore.capSpansForPersistence(
        mergeAndSortSpans(
          existingCommit ? [...existingCommit.fileRanges, ...candidateRanges] : candidateRanges,
        ),
      );
      const newPrompts = uncommittedTurns.flatMap((turn) => turn.prompts);
      const newMoments = uncommittedTurns.flatMap((turn) => turn.tandemMoments);
      const keepExistingPrimary =
        existingCommit !== null && existingCommit.sourceTurnIds.length > 0;
      const prompts = deduplicatePrompts(
        keepExistingPrimary
          ? [...existingCommit.prompts, ...newPrompts]
          : [...newPrompts, ...(existingCommit?.prompts ?? [])],
      );
      const tandemMoments = deduplicateMoments(
        keepExistingPrimary
          ? [...existingCommit.tandemMoments, ...newMoments]
          : [...newMoments, ...(existingCommit?.tandemMoments ?? [])],
      );
      const sourceTurnIds = Array.from(
        new Set([
          ...(existingCommit?.sourceTurnIds ?? []),
          ...uncommittedTurns.map((turn) => turn.id),
        ]),
      );

      entry = {
        id: `commit:${commitInfo.commitSha}`,
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        kind: "commit",
        repoDir: repo.repoDir,
        cwd: keepExistingPrimary ? existingCommit.cwd : repo.topLevel,
        branch: (keepExistingPrimary ? existingCommit.branch : null) ?? input.branch ?? repo.branch,
        commitSha: commitInfo.commitSha,
        commitSubject: existingCommit?.commitSubject ?? input.subject ?? commitInfo.subject,
        patchId: existingCommit?.patchId ?? commitInfo.patchId,
        sourceTurnIds,
        threadId: keepExistingPrimary ? existingCommit.threadId : latestTurn.threadId,
        threadLink: keepExistingPrimary ? existingCommit.threadLink : latestTurn.threadLink,
        rootThreadId: keepExistingPrimary ? existingCommit.rootThreadId : latestTurn.rootThreadId,
        rootThreadLink: keepExistingPrimary
          ? existingCommit.rootThreadLink
          : latestTurn.rootThreadLink,
        ancestorChain: keepExistingPrimary
          ? existingCommit.ancestorChain
          : latestTurn.ancestorChain,
        runId: keepExistingPrimary ? (existingCommit.runId ?? latestTurn.runId) : latestTurn.runId,
        checkpointRef: keepExistingPrimary
          ? (existingCommit.checkpointRef ?? latestTurn.checkpointRef)
          : latestTurn.checkpointRef,
        providerInstanceId: keepExistingPrimary
          ? (existingCommit.providerInstanceId ?? latestTurn.providerInstanceId)
          : latestTurn.providerInstanceId,
        model: keepExistingPrimary ? (existingCommit.model ?? latestTurn.model) : latestTurn.model,
        promptText:
          prompts[0]?.text ??
          (keepExistingPrimary ? existingCommit.promptText : latestTurn.promptText),
        prompts,
        fileRanges,
        tandemMoments,
        recordedAt: keepExistingPrimary ? existingCommit.recordedAt : recordedAt,
      };
    } else if (existingCommit !== null) {
      // Never downgrade or overwrite an existing commit record when re-bound with zero new turns.
      entry = existingCommit;
    } else if (input.threadId !== undefined) {
      const lineage = yield* resolveLineageAndPrompts({
        threadId: input.threadId,
        cutoffIso: recordedAt,
      });
      const promptMessageIds = lineage.prompts
        .map((prompt) => prompt.messageId)
        .filter((id): id is MessageId => id !== undefined);
      const tandemMoments = yield* findPromptAnchoredTandemMoments({
        promptMessageIds,
        originatingHumanPromptAtMs: lineage.originatingHumanPromptAtMs,
        maxEndMs: DateTime.toEpochMillis(now),
        recordingsDir: input.recordingsDir,
      });
      entry = {
        id: `commit:${commitInfo.commitSha}`,
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        kind: "commit",
        repoDir: repo.repoDir,
        cwd: repo.topLevel,
        branch: input.branch ?? repo.branch,
        commitSha: commitInfo.commitSha,
        commitSubject: input.subject ?? commitInfo.subject,
        patchId: commitInfo.patchId,
        sourceTurnIds: [],
        threadId: input.threadId,
        threadLink: lineage.threadLink,
        rootThreadId: lineage.rootThreadId,
        rootThreadLink: lineage.rootThreadLink,
        ancestorChain: lineage.ancestorChain,
        runId: null,
        checkpointRef: null,
        providerInstanceId: null,
        model: null,
        promptText: lineage.promptText,
        prompts: lineage.prompts,
        fileRanges: ProvenanceStore.capSpansForPersistence(commitInfo.fileRanges),
        tandemMoments,
        recordedAt,
      };
    }

    if (entry === null) {
      return {
        bound: false,
        commitSha: commitInfo.commitSha,
        boundTurnCount: 0,
        noteWritten: false,
        notesPrivacyMode: null,
        entry: null,
      };
    }

    if (entry !== existingCommit) {
      yield* store.upsert(entry);
    }
    if (uncommittedTurns.length > 0) {
      const pathsToMarkBound =
        input.dirtyPathsToKeepPending === undefined || input.dirtyPathsToKeepPending.size === 0
          ? commitPaths
          : commitPaths.filter((filePath) => !input.dirtyPathsToKeepPending!.has(filePath));
      if (pathsToMarkBound.length > 0) {
        yield* store.markAttributionsBound({
          turnIds: uncommittedTurns.map((turn) => turn.id),
          paths: pathsToMarkBound,
          commitSha: commitInfo.commitSha,
        });
      }
    }

    const noteResult = yield* provideEnv(
      writeCommitNote({
        cwd: repo.topLevel,
        commitSha: commitInfo.commitSha,
        entries: [entry],
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("ProvenanceService.bindCommit failed to attach git note", {
          commitSha: commitInfo.commitSha,
          cause,
        }).pipe(Effect.as({ written: false, mode: null as NotesPrivacyMode | null })),
      ),
    );

    return {
      bound: true,
      commitSha: commitInfo.commitSha,
      boundTurnCount: uncommittedTurns.length,
      noteWritten: noteResult.written,
      notesPrivacyMode: noteResult.mode,
      entry,
    };
  });

  const recordTurn: ProvenanceService["Service"]["recordTurn"] = Effect.fn(
    "ProvenanceService.recordTurn",
  )(function* (input) {
    const repo = yield* provideEnv(resolveRepoContext(input.cwd));
    if (repo === null) return null;

    let resolvedBaselineRef: string | null = input.baselineRef ?? null;
    if (resolvedBaselineRef === null && input.baselineOrdinal !== undefined) {
      const baselineRows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json
        FROM orchestration_v2_projection_checkpoints
        WHERE scope_id = ${input.scopeId}
          AND ordinal_within_scope = ${input.baselineOrdinal}
          AND status = 'ready'
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
      const raw = baselineRows[0]?.payload_json;
      if (raw !== undefined) {
        const decoded = decodeCheckpointRefPayload(raw);
        if (decoded._tag === "Some" && decoded.value.ref && decoded.value.ref.trim().length > 0) {
          resolvedBaselineRef = decoded.value.ref.trim();
        }
      }
    }

    const fromRef = resolvedBaselineRef ?? "HEAD";
    const [diffSpans, authorship] = yield* Effect.all(
      [
        provideEnv(
          diffRefsUnifiedZero({
            cwd: repo.topLevel,
            fromRef,
            toRef: input.checkpointRef,
          }),
        ),
        provideEnv(
          inspectTurnGitAuthorship({
            cwd: repo.topLevel,
            baselineRef: resolvedBaselineRef,
            checkpointRef: input.checkpointRef,
            requestedAtMs: DateTime.toEpochMillis(input.requestedAt),
            completedAtMs: DateTime.toEpochMillis(input.completedAt),
          }),
        ),
      ],
      { concurrency: 2 },
    );

    const fallbackSpans: ReadonlyArray<Span> = (input.fallbackPaths ?? [])
      .map(normalizeRepoRelativePath)
      .filter((value) => value.length > 0)
      .map((filePath) => ({ path: filePath, startLine: 0, endLine: 0 }));

    const rawRanges = diffSpans.length > 0 ? diffSpans : mergeAndSortSpans(fallbackSpans);
    // When HEAD moved during the turn (e.g., fast-forward merge, `git pull`, or clean merge),
    // restrict turn spans strictly to paths authored by THIS turn so merged/pulled files never
    // get attributed to this turn or left pending for later human commits.
    const authoredRanges =
      authorship.authoredPaths === null
        ? rawRanges
        : rawRanges.filter((span) =>
            authorship.authoredPaths!.has(normalizeRepoRelativePath(span.path)),
          );
    const fileRanges = ProvenanceStore.capSpansForPersistence(authoredRanges);
    if (fileRanges.length === 0) return null;

    const requestedIso = DateTime.formatIso(input.requestedAt);
    const completedIso = DateTime.formatIso(input.completedAt);
    const lineage = yield* resolveLineageAndPrompts({
      threadId: input.threadId,
      cutoffIso: requestedIso,
      userMessageId: input.userMessageId,
    });

    const promptMessageIds = lineage.prompts
      .map((prompt) => prompt.messageId)
      .filter((id): id is MessageId => id !== undefined);
    const tandemMoments = yield* findPromptAnchoredTandemMoments({
      promptMessageIds,
      originatingHumanPromptAtMs: lineage.originatingHumanPromptAtMs,
      maxEndMs: DateTime.toEpochMillis(input.completedAt),
      recordingsDir: input.recordingsDir,
    });

    const entry: TurnProvenance = {
      id: `turn:${input.runId}:${input.scopeId}`,
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "turn",
      repoDir: repo.repoDir,
      cwd: repo.topLevel,
      branch: repo.branch,
      commitSha: null,
      threadId: input.threadId,
      threadLink: lineage.threadLink,
      rootThreadId: lineage.rootThreadId,
      rootThreadLink: lineage.rootThreadLink,
      ancestorChain: lineage.ancestorChain,
      runId: input.runId,
      checkpointRef: input.checkpointRef,
      providerInstanceId: input.providerInstanceId,
      model: input.model,
      promptText: lineage.promptText,
      prompts: lineage.prompts,
      fileRanges,
      tandemMoments,
      recordedAt: completedIso,
    };

    yield* store.upsert(entry);

    // Bind only commits directly authored in this checkout's HEAD reflog during the turn, and
    // never overwrite a commit already attributed to another thread.
    if (authorship.authoredCommits.length > 0) {
      const dirtyPaths = yield* provideEnv(listDirtyPathsRelativeToHead(repo.topLevel));
      let lastBoundCommitSha: string | null = null;
      const boundCleanPaths = new Set<string>();
      for (const midSha of authorship.authoredCommits) {
        const existingForCommit = yield* store
          .findByCommit({ repoDir: repo.repoDir, commitSha: midSha })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
        const alreadyAttributed = existingForCommit.some(
          (existing) =>
            existing.kind === "commit" &&
            existing.commitSha.toLowerCase() === midSha.toLowerCase() &&
            existing.threadId !== input.threadId,
        );
        if (alreadyAttributed) continue;

        const bound = yield* bindCommitInternal({
          cwd: repo.topLevel,
          commitSha: midSha,
          dirtyPathsToKeepPending: dirtyPaths,
          recordingsDir: input.recordingsDir,
        }).pipe(Effect.orElseSucceed(() => null));
        if (bound?.bound && bound.entry !== null) {
          lastBoundCommitSha = bound.commitSha;
          for (const span of bound.entry.fileRanges) {
            const p = normalizeRepoRelativePath(span.path);
            if (!dirtyPaths.has(p)) {
              boundCleanPaths.add(p);
            }
          }
        }
      }
      const turnPaths = Array.from(
        new Set(entry.fileRanges.map((span) => normalizeRepoRelativePath(span.path))),
      );
      if (
        lastBoundCommitSha !== null &&
        turnPaths.length > 0 &&
        turnPaths.every((p) => boundCleanPaths.has(p))
      ) {
        return { ...entry, commitSha: lastBoundCommitSha };
      }
    }

    return entry;
  });

  const bindCommit: ProvenanceService["Service"]["bindCommit"] = Effect.fn(
    "ProvenanceService.bindCommit",
  )((input) => bindCommitInternal(input));

  const lookupCommitWithFallbacks = Effect.fn("ProvenanceService.lookupCommitWithFallbacks")(
    function* (input: {
      readonly repoDir: string;
      readonly topLevel: string;
      readonly commitSha: string;
      readonly annotatedShas: ReadonlySet<string>;
    }): Effect.fn.Return<{
      readonly sqliteEntries: ReadonlyArray<Provenance>;
      readonly noteEntries: ReadonlyArray<Provenance>;
      readonly authoritativeShas: ReadonlySet<string>;
    }> {
      const shaLower = input.commitSha.toLowerCase();
      const authoritativeShas = new Set<string>([shaLower]);

      const directSqlite = yield* store
        .findByCommit({ repoDir: input.repoDir, commitSha: input.commitSha })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
      const directNotes = input.annotatedShas.has(shaLower)
        ? yield* provideEnv(readCommitNote({ cwd: input.topLevel, commitSha: input.commitSha }))
        : ([] as ReadonlyArray<Provenance>);

      if (directSqlite.length > 0 || directNotes.length > 0) {
        return { sqliteEntries: directSqlite, noteEntries: directNotes, authoritativeShas };
      }

      // Fallback 1: `(cherry picked from commit <sha>)` trailer in commit message.
      const fallbackSqlite: Provenance[] = [];
      const fallbackNotes: Provenance[] = [];
      const message = yield* provideEnv(
        readCommitMessage({ cwd: input.topLevel, commitSha: input.commitSha }),
      );
      const cherryPickSources = extractCherryPickSourceShas(message);
      for (const sourceRef of cherryPickSources) {
        const resolvedSource = yield* provideEnv(
          resolveCommitShaRef({ cwd: input.topLevel, ref: sourceRef }),
        ).pipe(Effect.orElseSucceed(() => null));
        const lookupSha = resolvedSource ?? sourceRef;
        authoritativeShas.add(lookupSha.toLowerCase());
        const srcSqlite = yield* store
          .findByCommit({ repoDir: input.repoDir, commitSha: lookupSha })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
        fallbackSqlite.push(...srcSqlite);
        if (input.annotatedShas.has(lookupSha.toLowerCase())) {
          const srcNotes = yield* provideEnv(
            readCommitNote({ cwd: input.topLevel, commitSha: lookupSha }),
          );
          fallbackNotes.push(...srcNotes);
        }
      }
      if (fallbackSqlite.length > 0 || fallbackNotes.length > 0) {
        return { sqliteEntries: fallbackSqlite, noteEntries: fallbackNotes, authoritativeShas };
      }

      // Fallback 2: stable Git `patch-id` match (cherry-picks without `-x`, rebases, amends).
      const patchId = yield* provideEnv(
        computeCommitPatchId({ cwd: input.topLevel, commitSha: input.commitSha }),
      );
      if (patchId !== null) {
        const byPatch = yield* store
          .findByPatchId({ repoDir: input.repoDir, patchId })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
        for (const entry of byPatch) {
          if (entry.commitSha !== null) {
            authoritativeShas.add(entry.commitSha.toLowerCase());
          }
        }
        return { sqliteEntries: byPatch, noteEntries: [], authoritativeShas };
      }

      return { sqliteEntries: [], noteEntries: [], authoritativeShas };
    },
  );

  const lookup: ProvenanceService["Service"]["lookup"] = Effect.fn("ProvenanceService.lookup")(
    function* (input) {
      yield* assertKnownWorkspace("lookup", input.cwd);
      const limit = input.limit ?? DEFAULT_LOOKUP_LIMIT;
      const repo = yield* provideEnv(resolveRepoContext(input.cwd, { includeBranch: false }));
      if (repo === null) {
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          entries: [],
          source: "empty",
        };
      }

      if (input.commitSha !== undefined) {
        const rawSha = input.commitSha.trim();
        if (!COMMIT_SHA_PATTERN.test(rawSha)) {
          return yield* new ProvenanceError({
            operation: "lookup",
            detail: "Invalid commit SHA format.",
          });
        }
        const resolvedSha = yield* provideEnv(
          resolveCommitShaRef({ cwd: repo.topLevel, ref: rawSha }),
        ).pipe(Effect.orElseSucceed(() => null));
        const sha = resolvedSha ?? rawSha;
        const annotatedShas = yield* provideEnv(listProvenanceNoteCommitShas(repo.topLevel));
        const found = yield* lookupCommitWithFallbacks({
          repoDir: repo.repoDir,
          topLevel: repo.topLevel,
          commitSha: sha,
          annotatedShas,
        });
        const merged = mergeLookupEntries(found.sqliteEntries, found.noteEntries, limit, {
          authoritativeCommitShas: found.authoritativeShas,
        });
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          entries: merged.entries,
          source: merged.source,
        };
      }

      if (input.relativePath !== undefined) {
        const repoRelPath = yield* toRepoRelativePath(
          input.cwd,
          repo.topLevel,
          input.relativePath,
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );

        const annotatedShas = yield* provideEnv(listProvenanceNoteCommitShas(repo.topLevel));

        if (input.line !== undefined) {
          const blame = yield* provideEnv(
            blameFileLine({ cwd: repo.topLevel, relativePath: repoRelPath, line: input.line }),
          );
          if (blame !== null) {
            // Committed line: `git blame` is authoritative. Never fall back to stale line-range
            // matches when the blamed commit has no provenance (for example, a human-authored line).
            const blamed = yield* lookupCommitWithFallbacks({
              repoDir: repo.repoDir,
              topLevel: repo.topLevel,
              commitSha: blame.commitSha,
              annotatedShas,
            });
            const merged = mergeLookupEntries(blamed.sqliteEntries, blamed.noteEntries, limit, {
              authoritativeCommitShas: blamed.authoritativeShas,
              preferUncommitted: false,
              filterRelativePath: repoRelPath,
            });
            return {
              schemaVersion: PROVENANCE_SCHEMA_VERSION,
              entries: merged.entries,
              source: merged.source,
            };
          }

          // Uncommitted line (`git blame` returned all-zero SHA or file is untracked): match local turns.
          const uncommittedMatches = yield* store
            .findByFile({
              repoDir: repo.repoDir,
              path: repoRelPath,
              line: input.line,
              limit,
            })
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
          const merged = mergeLookupEntries(uncommittedMatches, [], limit, {
            preferUncommitted: true,
            filterRelativePath: repoRelPath,
          });
          return {
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            entries: merged.entries,
            source: merged.source,
          };
        }

        const sqliteMatches = yield* store
          .findByFile({
            repoDir: repo.repoDir,
            path: repoRelPath,
            limit,
          })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));

        const noteMatches: Provenance[] = [];
        if (annotatedShas.size > 0) {
          // Only query `git log` + `git notes show` when `refs/notes/t3-provenance` actually has notes.
          const commits = yield* provideEnv(
            recentCommitsForFile({
              cwd: repo.topLevel,
              relativePath: repoRelPath,
              limit: Math.min(limit, 15),
            }),
          );
          const annotatedFileCommits = commits.filter((sha) =>
            annotatedShas.has(sha.toLowerCase()),
          );
          const perCommitNotes = yield* Effect.forEach(
            annotatedFileCommits,
            (commitSha) => provideEnv(readCommitNote({ cwd: repo.topLevel, commitSha })),
            { concurrency: 4 },
          );
          for (const entries of perCommitNotes) {
            for (const entry of entries) {
              if (
                entry.fileRanges.length === 0 ||
                spansMatchFileLine(entry.fileRanges, repoRelPath)
              ) {
                noteMatches.push(entry);
              }
            }
          }
        }

        const merged = mergeLookupEntries(sqliteMatches, noteMatches, limit, {
          preferUncommitted: true,
          filterRelativePath: repoRelPath,
        });
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          entries: merged.entries,
          source: merged.source,
        };
      }

      const recent = yield* store
        .findRecentByRepo({ repoDir: repo.repoDir, limit })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));
      return {
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        entries: recent,
        source: recent.length > 0 ? "sqlite" : "empty",
      };
    },
  );

  const filesWithProvenance: ProvenanceService["Service"]["filesWithProvenance"] = Effect.fn(
    "ProvenanceService.filesWithProvenance",
  )(function* (input) {
    yield* assertKnownWorkspace("filesWithProvenance", input.cwd);
    if (input.relativePaths.length === 0) {
      return { schemaVersion: PROVENANCE_SCHEMA_VERSION, paths: [] };
    }
    const repo = yield* provideEnv(resolveRepoContext(input.cwd, { includeBranch: false }));
    if (repo === null) {
      return { schemaVersion: PROVENANCE_SCHEMA_VERSION, paths: [] };
    }

    const inputToNormalized = new Map<string, string>();
    const normalizedSet = new Set<string>();
    for (const rawPath of input.relativePaths) {
      const normalized = yield* toRepoRelativePath(input.cwd, repo.topLevel, rawPath).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      if (normalized.length > 0) {
        inputToNormalized.set(rawPath, normalized);
        normalizedSet.add(normalized);
      }
    }
    if (normalizedSet.size === 0) {
      return { schemaVersion: PROVENANCE_SCHEMA_VERSION, paths: [] };
    }

    const sqliteMatched = yield* store
      .findFilesWithProvenance({
        repoDir: repo.repoDir,
        paths: Array.from(normalizedSet),
      })
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const foundNormalized = new Set(sqliteMatched);

    if (foundNormalized.size < normalizedSet.size) {
      const annotatedShas = yield* provideEnv(listProvenanceNoteCommitShas(repo.topLevel));
      if (annotatedShas.size > 0) {
        const shasToCheck = Array.from(annotatedShas).slice(0, MAX_NOTE_FILES_SCAN_COMMITS);
        const notes = yield* Effect.forEach(
          shasToCheck,
          (commitSha) => provideEnv(readCommitNote({ cwd: repo.topLevel, commitSha })),
          { concurrency: 4 },
        );
        for (const entries of notes) {
          for (const entry of entries) {
            for (const span of entry.fileRanges) {
              const spanPath = normalizeRepoRelativePath(span.path);
              if (normalizedSet.has(spanPath)) {
                foundNormalized.add(spanPath);
              }
            }
          }
        }
      }
    }

    const matchedInputPaths: string[] = [];
    for (const [rawPath, normalized] of inputToNormalized.entries()) {
      if (foundNormalized.has(normalized)) {
        matchedInputPaths.push(rawPath);
      }
    }

    return {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      paths: matchedInputPaths,
    };
  });

  const messageMoments: ProvenanceService["Service"]["messageMoments"] = Effect.fn(
    "ProvenanceService.messageMoments",
  )(function* (input) {
    const moments = yield* store.findMomentsByThread({
      threadId: input.threadId,
      messageIds: input.messageIds,
    });
    return {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      moments,
    };
  });

  const subscribeMessageMoments: ProvenanceService["Service"]["subscribeMessageMoments"] = (
    input,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading the snapshot so post-commit writes during the read are never missed.
        const deltas = yield* store.openThreadMomentsSubscription(input.threadId);
        const initial = yield* store.findMomentsByThread({ threadId: input.threadId });
        const snapshotEvent: ProvenanceMessageMomentsStreamEvent = {
          kind: "snapshot",
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          moments: initial,
        };
        const deltaStream = deltas.pipe(
          Stream.map((moments): ProvenanceMessageMomentsStreamEvent => ({
            kind: "delta",
            schemaVersion: PROVENANCE_SCHEMA_VERSION,
            moments,
          })),
        );
        return Stream.concat(Stream.make(snapshotEvent), deltaStream);
      }),
    );

  const momentsForMessage: ProvenanceService["Service"]["momentsForMessage"] = Effect.fn(
    "ProvenanceService.momentsForMessage",
  )(function* (messageId) {
    return yield* store.findMomentsByMessageIds([messageId]);
  });

  const installHook: ProvenanceService["Service"]["installHook"] = Effect.fn(
    "ProvenanceService.installHook",
  )((cwd, options) => provideEnv(installPostCommitHook(cwd, options)));

  const hookStatus: ProvenanceService["Service"]["hookStatus"] = Effect.fn(
    "ProvenanceService.hookStatus",
  )((cwd) => provideEnv(postCommitHookStatus(cwd)));

  const uninstallHook: ProvenanceService["Service"]["uninstallHook"] = Effect.fn(
    "ProvenanceService.uninstallHook",
  )((cwd) => provideEnv(uninstallPostCommitHook(cwd)));

  return ProvenanceService.of({
    recordTurn,
    bindCommit,
    lookup,
    filesWithProvenance,
    messageMoments,
    subscribeMessageMoments,
    momentsForMessage,
    installHook,
    hookStatus,
    uninstallHook,
  });
});

export const layer = Layer.effect(ProvenanceService, make).pipe(
  Layer.provideMerge(ProvenanceStore.layer),
);
