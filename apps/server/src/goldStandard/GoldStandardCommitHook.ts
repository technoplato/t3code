import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionNodeVerdict } from "@t3tools/contracts/goldStandard";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface GoldStandardCommitHookInput {
  readonly cwd: string;
  readonly commitSha: string;
  readonly subject: string;
  readonly threadId?: ThreadId | undefined;
  readonly branch?: string | null | undefined;
}

/**
 * Lightweight optional hook tag so `GitManager` can fire non-blocking commit-scale
 * Gold Standard DecisionNode evaluations without creating a module cycle with
 * `GoldStandardService` / `Orchestrator` / `ScheduledTaskService`.
 */
export class GoldStandardCommitHook extends Context.Service<
  GoldStandardCommitHook,
  {
    readonly evaluateActiveCommitNode: (
      input: GoldStandardCommitHookInput,
    ) => Effect.Effect<DecisionNodeVerdict | null>;
  }
>()("t3/goldStandard/GoldStandardCommitHook") {}
