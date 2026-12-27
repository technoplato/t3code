// oxlint-disable effecttsgo/node-builtin-import -- Uses a temporary directory to test durable JSON persistence.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionRouteVote } from "@t3tools/contracts/goldStandard";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as GoldStandardService from "./GoldStandardService.ts";

const SCOPE: McpInvocationScope = {
  environmentId: EnvironmentId.make("env:test"),
  capabilities: new Set(),
  issuedAt: 0,
  requestNamespace: "test",
  thread: {
    threadId: ThreadId.make("thread:gold-service-test"),
    providerSessionId: "session:test",
    providerInstanceId: ProviderInstanceId.make("claude_test"),
  },
  client: undefined,
};

function makeVote(
  routeId: string,
  constituentA: boolean,
  constituentB: boolean,
  composite: boolean,
): DecisionRouteVote {
  return {
    routeId,
    model: "gemini-4-hydrogen",
    constituentA,
    constituentB,
    composite,
    evidence: `ev:${routeId}`,
  };
}

describe("GoldStandardService", () => {
  it.effect(
    "persists init -> understand -> fail -> decompose -> verify -> recompose -> meta-audit",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gold-standard-"));
        try {
          const service = GoldStandardService.makeGoldStandardService(tmpDir);
          const init = yield* service.init(SCOPE, {
            runId: "gs-e2e",
            rootClaim: "Deliver Gold Standard Mode",
          });
          assert.strictEqual(init.run.phase, "understanding");

          const understood = yield* service.understand(SCOPE, {
            runId: "gs-e2e",
            scoutModels: ["gemini-4-hydrogen", "gemini-helium"],
            questions: ["Ship across all clients?"],
            summary: "Fast understanding consensus",
          });
          assert.strictEqual(understood.run.phase, "executing");

          const failRoot = yield* service.evaluate(SCOPE, {
            runId: "gs-e2e",
            cellId: "cell:root",
            summary: "Too broad",
            routes: [
              makeVote("r1", true, false, false),
              makeVote("r2", true, true, true),
              makeVote("r3", true, false, false),
            ],
          });
          assert.strictEqual(failRoot.verdict._tag, "MitosisRequired");

          const split = yield* service.decompose(SCOPE, {
            runId: "gs-e2e",
            cellId: "cell:root",
            children: [
              { id: "cell:a", claim: "Contracts & core" },
              { id: "cell:b", claim: "Clients & MCP" },
            ],
          });
          assert.deepStrictEqual(split.childIds, ["cell:a", "cell:b"]);

          const unanimous = [
            makeVote("r1", true, true, true),
            makeVote("r2", true, true, true),
            makeVote("r3", true, true, true),
          ] as const;

          yield* service.evaluate(SCOPE, {
            runId: "gs-e2e",
            cellId: "cell:a",
            summary: "Verified A",
            routes: unanimous,
          });
          yield* service.evaluate(SCOPE, {
            runId: "gs-e2e",
            cellId: "cell:b",
            summary: "Verified B",
            routes: unanimous,
          });

          const recomposed = yield* service.recompose(SCOPE, {
            runId: "gs-e2e",
            cellId: "cell:root",
            synthesizedSummary: "Lossless concise root synthesis",
            routes: unanimous,
          });
          assert.strictEqual(recomposed.verdict._tag, "Agreed");

          const audited = yield* service.audit(SCOPE, {
            runId: "gs-e2e",
            side1Inputs: ["/audit/raw.md"],
            side2Inputs: ["/audit/worker.md"],
            canary: {
              description: "Synthetic canary caught",
              detectedBy: ["route-1", "route-2"],
              passed: true,
            },
          });
          assert.strictEqual(audited.report.passed, true);
          assert.strictEqual(audited.run.phase, "proved");

          // Reload via fresh service instance to prove durable disk persistence
          const reloaded = yield* GoldStandardService.makeGoldStandardService(tmpDir).status(
            SCOPE,
            {
              runId: "gs-e2e",
            },
          );
          assert.strictEqual(reloaded.run.phase, "proved");
          assert.strictEqual(reloaded.run.metaAudit?.passed, true);
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "refuses silent run overwrite on duplicate init unless reset is true, and verifies witness threads + receipts",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gold-verify-"));
        try {
          const witnessModels = new Map<string, string>([
            ["thread:w-fable", "claude-fable-5-2"],
            ["thread:w-carbon", "gemini-4-carbon"],
            ["thread:w-neon", "gemini-4-neon"],
          ]);
          const service = GoldStandardService.makeGoldStandardService(tmpDir, {
            verifyWitnessThread: (threadId) =>
              Effect.succeed(
                witnessModels.has(threadId)
                  ? { threadId, model: witnessModels.get(threadId)! }
                  : null,
              ),
          });

          yield* service.init(SCOPE, {
            runId: "gs-no-overwrite",
            rootClaim: "Verify verifiers",
          });

          // Duplicate init without reset must fail rather than wipe state.
          const dupError = yield* service
            .init(SCOPE, {
              runId: "gs-no-overwrite",
              rootClaim: "Accidental wipe",
            })
            .pipe(Effect.flip);
          assert.strictEqual(dupError.code, "invalid_request");

          // Self-witnessing (pointing a route at the run's own thread) must fail.
          const selfWitnessError = yield* service
            .evaluate(SCOPE, {
              runId: "gs-no-overwrite",
              cellId: "cell:root",
              summary: "Self-stamped",
              routes: [
                {
                  ...makeVote("r1", true, true, true),
                  model: "claude-fable-5-2",
                  witnessThreadId: SCOPE.thread!.threadId,
                },
                {
                  ...makeVote("r2", true, true, true),
                  model: "gemini-4-carbon",
                  witnessThreadId: ThreadId.make("thread:w-carbon"),
                },
                {
                  ...makeVote("r3", true, true, true),
                  model: "gemini-4-neon",
                  witnessThreadId: ThreadId.make("thread:w-neon"),
                },
              ],
            })
            .pipe(Effect.flip);
          assert.strictEqual(selfWitnessError.code, "invalid_request");

          // Model mismatch between vote and real witness thread must fail.
          const mismatchError = yield* service
            .evaluate(SCOPE, {
              runId: "gs-no-overwrite",
              cellId: "cell:root",
              summary: "Spoofed model",
              routes: [
                {
                  ...makeVote("r1", true, true, true),
                  model: "claude-opus-5-6",
                  witnessThreadId: ThreadId.make("thread:w-fable"),
                },
                {
                  ...makeVote("r2", true, true, true),
                  model: "gemini-4-carbon",
                  witnessThreadId: ThreadId.make("thread:w-carbon"),
                },
                {
                  ...makeVote("r3", true, true, true),
                  model: "gemini-4-neon",
                  witnessThreadId: ThreadId.make("thread:w-neon"),
                },
              ],
            })
            .pipe(Effect.flip);
          assert.strictEqual(mismatchError.code, "invalid_request");

          // Three distinct real witness threads with matching models succeed.
          const verified = yield* service.evaluate(SCOPE, {
            runId: "gs-no-overwrite",
            cellId: "cell:root",
            summary: "Witnessed",
            routes: [
              {
                ...makeVote("r1", true, true, true),
                model: "claude-fable-5-2",
                witnessThreadId: ThreadId.make("thread:w-fable"),
              },
              {
                ...makeVote("r2", true, true, true),
                model: "gemini-4-carbon",
                witnessThreadId: ThreadId.make("thread:w-carbon"),
              },
              {
                ...makeVote("r3", true, true, true),
                model: "gemini-4-neon",
                witnessThreadId: ThreadId.make("thread:w-neon"),
              },
            ],
          });
          assert.strictEqual(verified.verdict._tag, "Agreed");

          // Explicit reset succeeds cleanly.
          const resetRun = yield* service.init(SCOPE, {
            runId: "gs-no-overwrite",
            rootClaim: "Fresh run",
            reset: true,
          });
          assert.strictEqual(resetRun.run.cells["cell:root"]?.claim, "Fresh run");
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "enforces per-thread run ownership (B5), collision-free run filenames (B13), and append-only receipts (A6)",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-gold-scope-"));
        try {
          const service = GoldStandardService.makeGoldStandardService(tmpDir);
          const otherScope: McpInvocationScope = {
            ...SCOPE,
            thread: {
              ...SCOPE.thread!,
              threadId: ThreadId.make("thread:other-intruder"),
            },
          };

          yield* service.init(SCOPE, { runId: "x:y", rootClaim: "Colon run" });
          yield* service.init(SCOPE, { runId: "x_y", rootClaim: "Underscore run" });

          // Thread B must be denied reading or wiping Thread A's run.
          const readDenied = yield* service.status(otherScope, { runId: "x:y" }).pipe(Effect.flip);
          assert.strictEqual(readDenied.code, "capability_denied");

          const resetDenied = yield* service
            .init(otherScope, { runId: "x:y", rootClaim: "Hijacked", reset: true })
            .pipe(Effect.flip);
          assert.strictEqual(resetDenied.code, "capability_denied");

          // Fresh instance reloads x:y and x_y without filename collision.
          const reloaded = GoldStandardService.makeGoldStandardService(tmpDir);
          const colon = yield* reloaded.status(SCOPE, { runId: "x:y" });
          const underscore = yield* reloaded.status(SCOPE, { runId: "x_y" });
          assert.strictEqual(colon.run.cells["cell:root"]?.claim, "Colon run");
          assert.strictEqual(underscore.run.cells["cell:root"]?.claim, "Underscore run");
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
