import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitManager from "../git/GitManager.ts";
import { forkParked } from "../serverActivation.ts";
import * as ProvenanceService from "./ProvenanceService.ts";

/**
 * Non-blocking reactor subscribing to `GitManager.subscribeCommitEvents` so every commit created
 * through T3 Code automatically binds matching turn provenance into SQLite and local Git Notes
 * (`refs/notes/t3-provenance`).
 */
export class ProvenanceCommitReactor extends Context.Service<
  ProvenanceCommitReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handleCommit: (event: GitManager.GitCommitEvent) => Effect.Effect<void>;
  }
>()("t3/provenance/ProvenanceCommitReactor") {}

const make = Effect.gen(function* () {
  const provenance = yield* ProvenanceService.ProvenanceService;
  const gitManagerOption = yield* Effect.serviceOption(GitManager.GitManager);

  const handleCommit: ProvenanceCommitReactor["Service"]["handleCommit"] = Effect.fn(
    "ProvenanceCommitReactor.handleCommit",
  )(
    function* (event) {
      yield* provenance.bindCommit({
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
          Effect.logWarning("ProvenanceCommitReactor failed to bind commit provenance", {
            cwd: event.cwd,
            commitSha: event.commitSha,
            cause,
          }),
        ),
      ),
  );

  const start: ProvenanceCommitReactor["Service"]["start"] = Effect.fn(
    "ProvenanceCommitReactor.start",
  )(function* () {
    if (Option.isNone(gitManagerOption)) return;
    const keyedLock = yield* KeyedLock.makeRunner<string>();
    const commitStream = yield* gitManagerOption.value.subscribeCommitEvents;
    yield* forkParked(
      Stream.runForEach(commitStream, (commitEvent) =>
        keyedLock.run(`cwd:${commitEvent.cwd}`, handleCommit(commitEvent)),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("ProvenanceCommitReactor commit stream failed", { cause }),
        ),
      ),
    );
  });

  return ProvenanceCommitReactor.of({
    start,
    handleCommit,
  });
});

export const layer = Layer.effect(ProvenanceCommitReactor, make);
