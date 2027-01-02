import { CheckpointRef, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PROVENANCE_SCHEMA_VERSION,
  ProvenanceError,
  type Ancestor,
  type AncestorRole,
  type CommitProvenance,
  type Moment,
  type Prompt,
  type Provenance,
  type ProvenanceLookupInput,
  type ProvenanceLookupResult,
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
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { mergeAndSortSpans, normalizeRepoRelativePath, spansMatchFileLine } from "./diffSpans.ts";
import {
  blameFileLine,
  diffRefsUnifiedZero,
  installPostCommitHook,
  postCommitHookStatus,
  readCommitNote,
  recentCommitsForFile,
  resolveCommitInfo,
  resolveRepoContext,
  toRepoRelativePath,
  uninstallPostCommitHook,
  writeCommitNote,
  type NotesPrivacyMode,
  type PostCommitHookResult,
} from "./gitNotes.ts";
import * as ProvenanceStore from "./ProvenanceStore.ts";
import { findTandemMoments } from "./tandemMoments.ts";

const MAX_ANCESTOR_DEPTH = 16;
const MAX_PROMPT_TEXT_CHARS = 2_000;
const DEFAULT_LOOKUP_LIMIT = 20;

const ThreadRowPayloadSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  createdBy: Schema.optional(Schema.Literals(["user", "agent", "system"])),
  captain: Schema.optional(Schema.NullOr(Schema.Boolean)),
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
});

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
}

function truncatePrompt(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_PROMPT_TEXT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_PROMPT_TEXT_CHARS - 1).trimEnd()}…`;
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

function mergeLookupEntries(
  sqliteEntries: ReadonlyArray<Provenance>,
  noteEntries: ReadonlyArray<Provenance>,
  limit: number,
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
  // Prefer SQLite records when both exist (they always carry unredacted local links/prompts),
  // then add any Git Note records that SQLite doesn't know about (e.g., moved/cloned repo).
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
      .map((entry) => entry.commitSha),
  );
  const filtered = all.filter(
    (entry) =>
      entry.kind === "commit" ||
      entry.commitSha === null ||
      !coveredCommitShas.has(entry.commitSha),
  );

  const sorted = filtered
    .toSorted((left, right) => {
      // Uncommitted turns come first, then newest commits/turns descending.
      const leftUncommitted = left.kind === "turn" && left.commitSha === null ? 0 : 1;
      const rightUncommitted = right.kind === "turn" && right.commitSha === null ? 0 : 1;
      if (leftUncommitted !== rightUncommitted) return leftUncommitted - rightUncommitted;
      return right.recordedAt.localeCompare(left.recordedAt);
    })
    .slice(0, limit);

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
    readonly installHook: (cwd: string) => Effect.Effect<PostCommitHookResult, ProvenanceError>;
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

  const provideEnv = <A, E>(
    effect: Effect.Effect<A, E, VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path>,
  ) =>
    effect.pipe(
      Effect.provideService(VcsProcess.VcsProcess, vcsProcess),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const readEnvironmentId = Effect.fnUntraced(function* () {
    if (Option.isNone(environmentIdentity)) return null;
    return yield* environmentIdentity.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => null));
  });

  // Walks thread -> parentThreadId -> rootThreadId in SQLite and resolves originating human prompts.
  const resolveLineageAndPrompts = Effect.fn("ProvenanceService.resolveLineageAndPrompts")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly beforeIso: string;
      readonly userMessageId?: MessageId | null | undefined;
    }): Effect.fn.Return<ResolvedLineage> {
      const environmentId = yield* readEnvironmentId();
      const formatLink = (id: ThreadId) => threadLinkHref({ environmentId, threadId: id });

      const chainLeafToRoot: Array<{
        readonly threadId: ThreadId;
        readonly title: string;
        readonly createdBy: "user" | "agent" | "system";
        readonly captain: boolean;
      }> = [];
      const visited = new Set<string>();
      let cursor: ThreadId | null = input.threadId;

      for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && cursor !== null; depth += 1) {
        if (visited.has(cursor)) break;
        visited.add(cursor);

        const threadRows = yield* sql<{
          readonly thread_id: string;
          readonly title: string;
          readonly payload_json: string;
        }>`
          SELECT thread_id, title, payload_json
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
          });
          break;
        }

        const decoded = decodeThreadPayload(row.payload_json);
        const payload = decoded._tag === "Some" ? decoded.value : undefined;
        const title = payload?.title?.trim() || row.title.trim() || row.thread_id;
        const createdBy = payload?.createdBy ?? "user";
        const captain = payload?.captain === true;
        chainLeafToRoot.push({
          threadId: cursor,
          title,
          createdBy,
          captain,
        });

        let parentId: string | null = payload?.lineage?.parentThreadId?.trim() || null;
        if (parentId === null) {
          const currentThreadId = cursor;
          const subagentRows: ReadonlyArray<{ readonly thread_id: string }> = yield* sql<{
            readonly thread_id: string;
          }>`
            SELECT thread_id
            FROM orchestration_v2_projection_subagents
            WHERE child_thread_id = ${currentThreadId}
            ORDER BY updated_at DESC
            LIMIT 1
          `.pipe(Effect.orElseSucceed(() => []));
          parentId = subagentRows[0]?.thread_id?.trim() || null;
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

      // If this run references a specific user message directly, check it first so we never miss
      // the exact turn prompt when a thread has many turns.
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
        const direct = directRows[0];
        if (direct) {
          const decoded = decodeMessagePayload(direct.payload_json);
          const text = decoded._tag === "Some" ? (decoded.value.text?.trim() ?? "") : "";
          if (decoded._tag === "Some" && text.length > 0) {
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
      }

      // Walk from leaf up to root so we find both the closest human prompt and any higher captain/root prompt.
      for (const node of chainLeafToRoot) {
        const msgRows = yield* sql<{
          readonly message_id: string;
          readonly created_at: string;
          readonly payload_json: string;
        }>`
          SELECT message_id, created_at, payload_json
          FROM orchestration_v2_projection_messages
          WHERE thread_id = ${node.threadId}
            AND role = 'user'
          ORDER BY created_at DESC, message_id DESC
          LIMIT 25
        `.pipe(Effect.orElseSucceed(() => []));

        let matchedHuman: Prompt | null = null;
        let matchedAnyBefore: Prompt | null = null;
        for (const msgRow of msgRows) {
          const decoded = decodeMessagePayload(msgRow.payload_json);
          if (decoded._tag === "None") continue;
          const text = decoded.value.text?.trim() ?? "";
          if (text.length === 0) continue;
          const createdAt = decoded.value.createdAt ?? msgRow.created_at;
          const promptEntry: Prompt = {
            messageId: MessageId.make(msgRow.message_id),
            threadId: node.threadId,
            threadLink: formatLink(node.threadId),
            text: truncatePrompt(text),
            createdAt,
          };
          const isBeforeOrAt = createdAt <= input.beforeIso;
          if (decoded.value.createdBy === "user") {
            if (isBeforeOrAt) {
              matchedHuman = promptEntry;
              break;
            }
            if (matchedHuman === null) {
              matchedHuman = promptEntry;
            }
          } else if (isBeforeOrAt && matchedAnyBefore === null) {
            matchedAnyBefore = promptEntry;
          } else if (fallbackAgentPrompt === null) {
            fallbackAgentPrompt = promptEntry;
          }
        }

        if (matchedHuman !== null) {
          humanPrompts.push(matchedHuman);
        } else if (matchedAnyBefore !== null && fallbackAgentPrompt === null) {
          fallbackAgentPrompt = matchedAnyBefore;
        }
      }

      // Present originating root/captain human prompt first.
      const orderedPrompts = deduplicatePrompts([...humanPrompts].toReversed());
      const prompts =
        orderedPrompts.length > 0
          ? orderedPrompts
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
      };
    },
  );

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
    const diffSpans = yield* provideEnv(
      diffRefsUnifiedZero({
        cwd: input.cwd,
        fromRef,
        toRef: input.checkpointRef,
      }),
    );

    const fallbackSpans: ReadonlyArray<Span> = (input.fallbackPaths ?? [])
      .map(normalizeRepoRelativePath)
      .filter((value) => value.length > 0)
      .map((filePath) => ({ path: filePath, startLine: 0, endLine: 0 }));

    const fileRanges = diffSpans.length > 0 ? diffSpans : mergeAndSortSpans(fallbackSpans);
    if (fileRanges.length === 0) return null;

    const completedIso = DateTime.formatIso(input.completedAt);
    const lineage = yield* resolveLineageAndPrompts({
      threadId: input.threadId,
      beforeIso: completedIso,
      userMessageId: input.userMessageId,
    });

    const tandemMoments = yield* findTandemMoments({
      windowStartMs: DateTime.toEpochMillis(input.requestedAt),
      windowEndMs: DateTime.toEpochMillis(input.completedAt),
      recordingsDir: input.recordingsDir,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const entry: TurnProvenance = {
      id: `turn:${input.runId}:${input.scopeId}`,
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      kind: "turn",
      repoDir: repo.repoDir,
      cwd: input.cwd,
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
    return entry;
  });

  const bindCommit: ProvenanceService["Service"]["bindCommit"] = Effect.fn(
    "ProvenanceService.bindCommit",
  )(function* (input) {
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
      resolveCommitInfo({ cwd: input.cwd, ref: input.commitSha }),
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
    const uncommittedTurns = yield* store.findUncommittedTurns({
      repoDir: repo.repoDir,
      paths: commitPaths,
      threadId: input.threadId,
      limit: 50,
    });

    const now = yield* DateTime.now;
    const recordedAt = DateTime.formatIso(now);

    let entry: CommitProvenance | null = null;
    if (uncommittedTurns.length > 0) {
      const latestTurn = uncommittedTurns[0]!;
      const commitPathSet = new Set(commitPaths);
      const turnSpansForCommit = uncommittedTurns.flatMap((turn) =>
        commitPathSet.size === 0
          ? turn.fileRanges
          : turn.fileRanges.filter((span) =>
              commitPathSet.has(normalizeRepoRelativePath(span.path)),
            ),
      );
      const fileRanges = mergeAndSortSpans(
        commitInfo.fileRanges.length > 0 ? commitInfo.fileRanges : turnSpansForCommit,
      );
      const prompts = deduplicatePrompts(
        [...uncommittedTurns].toReversed().flatMap((turn) => turn.prompts),
      );
      const tandemMoments = deduplicateMoments(
        [...uncommittedTurns].toReversed().flatMap((turn) => turn.tandemMoments),
      );

      entry = {
        id: `commit:${commitInfo.commitSha}`,
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        kind: "commit",
        repoDir: repo.repoDir,
        cwd: input.cwd,
        branch: input.branch ?? repo.branch,
        commitSha: commitInfo.commitSha,
        commitSubject: input.subject ?? commitInfo.subject,
        sourceTurnIds: uncommittedTurns.map((turn) => turn.id),
        threadId: latestTurn.threadId,
        threadLink: latestTurn.threadLink,
        rootThreadId: latestTurn.rootThreadId,
        rootThreadLink: latestTurn.rootThreadLink,
        ancestorChain: latestTurn.ancestorChain,
        runId: latestTurn.runId,
        checkpointRef: latestTurn.checkpointRef,
        providerInstanceId: latestTurn.providerInstanceId,
        model: latestTurn.model,
        promptText: prompts[0]?.text ?? latestTurn.promptText,
        prompts,
        fileRanges,
        tandemMoments,
        recordedAt,
      };
    } else if (input.threadId !== undefined) {
      const lineage = yield* resolveLineageAndPrompts({
        threadId: input.threadId,
        beforeIso: recordedAt,
      });
      const nowMs = DateTime.toEpochMillis(now);
      const tandemMoments = yield* findTandemMoments({
        windowStartMs: nowMs - 60_000,
        windowEndMs: nowMs,
        recordingsDir: input.recordingsDir,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      entry = {
        id: `commit:${commitInfo.commitSha}`,
        schemaVersion: PROVENANCE_SCHEMA_VERSION,
        kind: "commit",
        repoDir: repo.repoDir,
        cwd: input.cwd,
        branch: input.branch ?? repo.branch,
        commitSha: commitInfo.commitSha,
        commitSubject: input.subject ?? commitInfo.subject,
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
        fileRanges: commitInfo.fileRanges,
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

    yield* store.upsert(entry);
    if (uncommittedTurns.length > 0) {
      yield* store.markTurnsBound({
        turnIds: uncommittedTurns.map((turn) => turn.id),
        commitSha: commitInfo.commitSha,
      });
    }

    const noteResult = yield* provideEnv(
      writeCommitNote({
        cwd: input.cwd,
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

  const lookup: ProvenanceService["Service"]["lookup"] = Effect.fn("ProvenanceService.lookup")(
    function* (input) {
      const limit = input.limit ?? DEFAULT_LOOKUP_LIMIT;
      const repo = yield* provideEnv(resolveRepoContext(input.cwd));
      if (repo === null) {
        return {
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          entries: [],
          source: "empty",
        };
      }

      if (input.commitSha !== undefined) {
        const resolved = yield* provideEnv(
          resolveCommitInfo({ cwd: input.cwd, ref: input.commitSha }),
        ).pipe(Effect.orElseSucceed(() => null));
        const sha = resolved?.commitSha ?? input.commitSha;
        const [sqliteEntries, noteEntries] = yield* Effect.all(
          [
            store
              .findByCommit({ repoDir: repo.repoDir, commitSha: sha })
              .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>)),
            provideEnv(readCommitNote({ cwd: input.cwd, commitSha: sha })),
          ],
          { concurrency: 2 },
        );
        const merged = mergeLookupEntries(sqliteEntries, noteEntries, limit);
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

        const sqliteMatches = yield* store
          .findByFile({
            repoDir: repo.repoDir,
            path: repoRelPath,
            line: input.line,
            limit,
          })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>));

        const noteMatches: Provenance[] = [];
        const extraSqliteMatches: Provenance[] = [];
        if (input.line !== undefined) {
          const blame = yield* provideEnv(
            blameFileLine({ cwd: repo.topLevel, relativePath: repoRelPath, line: input.line }),
          );
          if (blame !== null) {
            const [blamedSqlite, blamedNotes] = yield* Effect.all(
              [
                store
                  .findByCommit({ repoDir: repo.repoDir, commitSha: blame.commitSha })
                  .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Provenance>)),
                provideEnv(readCommitNote({ cwd: repo.topLevel, commitSha: blame.commitSha })),
              ],
              { concurrency: 2 },
            );
            extraSqliteMatches.push(...blamedSqlite);
            noteMatches.push(...blamedNotes);
          }
        } else {
          const commits = yield* provideEnv(
            recentCommitsForFile({
              cwd: repo.topLevel,
              relativePath: repoRelPath,
              limit: Math.min(limit, 15),
            }),
          );
          const perCommitNotes = yield* Effect.forEach(
            commits,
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

        const merged = mergeLookupEntries(
          [...sqliteMatches, ...extraSqliteMatches],
          noteMatches,
          limit,
        );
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

  const installHook: ProvenanceService["Service"]["installHook"] = Effect.fn(
    "ProvenanceService.installHook",
  )((cwd) => provideEnv(installPostCommitHook(cwd)));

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
    installHook,
    hookStatus,
    uninstallHook,
  });
});

export const layer = Layer.effect(ProvenanceService, make).pipe(
  Layer.provideMerge(ProvenanceStore.layer),
);
