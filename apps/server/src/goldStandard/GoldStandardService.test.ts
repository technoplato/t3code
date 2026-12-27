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
});
