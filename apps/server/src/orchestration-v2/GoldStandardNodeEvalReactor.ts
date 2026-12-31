import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitManager from "../git/GitManager.ts";
import * as GoldStandardService from "../goldStandard/GoldStandardService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Non-blocking reactor for invisible DecisionNode evaluations on `checkpoint.captured`
 * (milestone scale) and `GitManager` commits (commit scale) for active `gold-standard` runs.
 */
export class GoldStandardNodeEvalReactor extends Context.Service<
  GoldStandardNodeEvalReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handleEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly handleCommit: (event: GitManager.GitCommitEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/GoldStandardNodeEvalReactor") {}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const goldStandard = yield* GoldStandardService.GoldStandardService;
  const settingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const gitManagerOption = yield* Effect.serviceOption(GitManager.GitManager);

  const isGoldStandardEnabled = Option.isSome(settingsOption)
    ? settingsOption.value.getSettings.pipe(
        Effect.map((settings) => settings.goldStandardEnabled !== false),
        Effect.orElseSucceed(() => true),
      )
    : Effect.succeed(true);

  // Per-event handler; most lifecycle events return before any I/O.
  const handleEvent: GoldStandardNodeEvalReactor["Service"]["handleEvent"] = Effect.fnUntraced(
    function* (event) {
      if (event.type !== "checkpoint.captured") return;
      const checkpoint = event.payload;
      if (
        checkpoint.runId === null ||
        checkpoint.conversationOnly === true ||
        checkpoint.status !== "ready" ||
        checkpoint.files.length === 0
      ) {
        return;
      }
      if (!(yield* isGoldStandardEnabled)) return;

      const shell = yield* projections.getThreadShell(event.threadId);
      if (shell === null || shell.deletedAt !== null || shell.interactionMode !== "gold-standard") {
        return;
      }

      const records = yield* projections
        .getThreadRecords(event.threadId, ["checkpointScopes"])
        .pipe(Effect.orElseSucceed(() => null));
      const scopeCwd = records?.checkpointScopes.find(
        (scope) => scope.id === checkpoint.scopeId,
      )?.cwd;
      const workspaceRoot = scopeCwd ?? shell.worktreePath;
      if (!workspaceRoot) return;

      const existingCandidates = checkpoint.files
        .filter((file) => file.kind !== "deleted")
        .map((file) => file.path);
      const deletedFiles = checkpoint.files
        .filter((file) => file.kind === "deleted")
        .map((file) => file.path);

      yield* goldStandard.evaluateActiveMilestoneNode({
        threadId: event.threadId,
        checkpointId: checkpoint.id,
        runId: checkpoint.runId,
        workspaceRoot,
        files: existingCandidates,
        deletedFiles,
        declaredIntent: shell.title,
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("GoldStandardNodeEvalReactor checkpoint evaluation failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const handleCommit: GoldStandardNodeEvalReactor["Service"]["handleCommit"] = Effect.fnUntraced(
    function* (event) {
      if (!(yield* isGoldStandardEnabled)) return;
      if (event.threadId !== undefined) {
        const shell = yield* projections.getThreadShell(event.threadId);
        if (
          shell === null ||
          shell.deletedAt !== null ||
          shell.interactionMode !== "gold-standard"
        ) {
          return;
        }
      }
      yield* goldStandard.evaluateActiveCommitNode({
        cwd: event.cwd,
        commitSha: event.commitSha,
        subject: event.subject,
        threadId: event.threadId,
        branch: event.branch,
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("GoldStandardNodeEvalReactor commit evaluation failed", {
            cwd: event.cwd,
            commitSha: event.commitSha,
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: GoldStandardNodeEvalReactor["Service"]["start"] = Effect.fn(
    "GoldStandardNodeEvalReactor.start",
  )(function* () {
    const keyedLock = yield* KeyedLock.makeRunner<string>();

    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        event.type !== "checkpoint.captured"
          ? Effect.void
          : keyedLock.run(`thread:${event.threadId}`, handleEvent(event)),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("GoldStandardNodeEvalReactor checkpoint stream failed", { cause }),
        ),
      ),
    );

    if (Option.isSome(gitManagerOption)) {
      const commitStream = yield* gitManagerOption.value.subscribeCommitEvents;
      yield* forkParked(
        Stream.runForEach(commitStream, (commitEvent) =>
          keyedLock.run(
            commitEvent.threadId ? `thread:${commitEvent.threadId}` : `cwd:${commitEvent.cwd}`,
            handleCommit(commitEvent),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("GoldStandardNodeEvalReactor commit stream failed", { cause }),
          ),
        ),
      );
    }
  });

  return GoldStandardNodeEvalReactor.of({
    start,
    handleEvent,
    handleCommit,
  });
});

export const layer = Layer.effect(GoldStandardNodeEvalReactor, make);
