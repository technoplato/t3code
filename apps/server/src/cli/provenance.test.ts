import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROVENANCE_SCHEMA_VERSION,
  type ProvenanceLookupResult,
} from "@t3tools/contracts/provenance";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { formatProvenanceNarrow, parseTargetSpec } from "./provenance.ts";

const CliTestLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  VcsProcess.layer.pipe(Layer.provide(NodeServices.layer)),
);

describe("CLI provenance & blame", () => {
  it("parses file:line, file paths, and commit refs accurately", () => {
    assert.deepStrictEqual(parseTargetSpec("src/app.ts:42"), {
      kind: "file",
      value: "src/app.ts",
      line: 42,
    });
    assert.deepStrictEqual(parseTargetSpec("HEAD"), {
      kind: "commit",
      value: "HEAD",
    });
    assert.deepStrictEqual(parseTargetSpec("abc1234"), {
      kind: "commit",
      value: "abc1234",
    });
    assert.deepStrictEqual(parseTargetSpec("abc1234", { forceFile: true }), {
      kind: "file",
      value: "abc1234",
    });
  });

  it("formats narrow <=80-column human provenance output with unbroken clickable deep links", () => {
    const sample: ProvenanceLookupResult = {
      schemaVersion: PROVENANCE_SCHEMA_VERSION,
      source: "merged",
      entries: [
        {
          id: "commit:abcdef1",
          schemaVersion: PROVENANCE_SCHEMA_VERSION,
          kind: "commit",
          repoDir: "/repo/.git",
          cwd: "/repo",
          branch: "main",
          commitSha: "abcdef1234567890abcdef1234567890abcdef12",
          commitSubject: "feat(provenance): automatic end-to-end code attribution across providers",
          sourceTurnIds: ["turn:1"],
          threadId: ThreadId.make("worker-1"),
          threadLink: "t3-thread://v2/env-1/worker-1",
          rootThreadId: ThreadId.make("captain-1"),
          rootThreadLink: "t3-thread://v2/env-1/captain-1",
          ancestorChain: [
            {
              threadId: ThreadId.make("captain-1"),
              title: "captain t3",
              link: "t3-thread://v2/env-1/captain-1",
              role: "captain",
              createdBy: "user",
            },
          ],
          runId: null,
          checkpointRef: null,
          providerInstanceId: null,
          model: "gemini-4-neon",
          promptText:
            "Basically I would like any change I make to any piece of software and the Tandem recording to be co-located without doing any thinking about it.",
          prompts: [
            {
              threadId: ThreadId.make("captain-1"),
              threadLink: "t3-thread://v2/env-1/captain-1",
              text: "Basically I would like any change I make to any piece of software and the Tandem recording to be co-located without doing any thinking about it.",
              createdAt: "2027-01-02T01:15:05.000Z",
            },
          ],
          fileRanges: [{ path: "src/app.ts", startLine: 10, endLine: 25 }],
          tandemMoments: [
            {
              recordingId: "d92e9aac-701b-430f-9545-051d0a7d10aa",
              title: "Recording 655",
              sectionId: "01a2d3f4-f5fc-74c8-8c74-1552a9189d81",
              timestampSec: 10948.51,
              url: "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa/section/01a2d3f4-f5fc-74c8-8c74-1552a9189d81?t=10948.51",
              excerpt: "You could look at a file and immediately know all the recordings.",
            },
          ],
          recordedAt: "2027-01-02T01:20:00.000Z",
        },
      ],
    };

    const output = formatProvenanceNarrow(sample, "Provenance for src/app.ts:12");
    assert.include(output, "t3-thread://v2/env-1/captain-1");
    assert.include(
      output,
      "https://og.pisspoursoftware.xyz/recording/d92e9aac-701b-430f-9545-051d0a7d10aa",
    );
    // Every non-URL prose line respects the 80-column budget.
    for (const line of output.split("\n")) {
      if (line.trim().startsWith("https://") || line.trim().startsWith("t3-thread://")) continue;
      assert.isAtMost(line.length, 80, `Expected <=80 chars: ${line}`);
    }
  });

  it.live(
    "runs `t3 provenance bind-commit`, `t3 provenance HEAD --json`, and `t3 blame <abs-file:line>` without --cwd end-to-end",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcs = yield* VcsProcess.VcsProcess;

        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-prov-repo-" }),
        );
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-prov-base-" }),
        );

        const runGit = (args: ReadonlyArray<string>) =>
          vcs.run({ operation: "cli.provenance.test.git", command: "git", args, cwd: repoDir });

        yield* runGit(["init", "-b", "main"]);
        yield* runGit(["config", "user.email", "test@example.com"]);
        yield* runGit(["config", "user.name", "Test User"]);
        const helloFile = path.join(repoDir, "hello.ts");
        yield* fs.writeFileString(helloFile, "export const v = 1;\n");
        yield* runGit(["add", "hello.ts"]);
        yield* runGit(["commit", "-m", "feat: add hello"]);
        const sha = (yield* runGit(["rev-parse", "HEAD"])).stdout.trim();

        yield* runCliWith(
          [
            "provenance",
            "bind-commit",
            "HEAD",
            "--cwd",
            repoDir,
            "--base-dir",
            baseDir,
            "--thread-id",
            "thread-cli-test",
            "--json",
          ],
          { version: "0.0.0" },
        );

        // Omit `--cwd` and pass absolute file path directly — CLI resolves repo from the file path.
        yield* runCliWith(["blame", `${helloFile}:1`, "--base-dir", baseDir, "--json"], {
          version: "0.0.0",
        });

        // Symbolic commit ref `HEAD` resolves cleanly before calling the hex-validated service.
        yield* runCliWith(
          ["provenance", "HEAD", "--cwd", repoDir, "--base-dir", baseDir, "--json"],
          { version: "0.0.0" },
        );

        const lines = (yield* TestConsole.logLines).map(String);
        assert.isAtLeast(lines.length, 3);
        const bindPayload = JSON.parse(lines[0]!) as { bound: boolean; commitSha: string };
        assert.isTrue(bindPayload.bound);
        assert.strictEqual(bindPayload.commitSha, sha);

        const blamePayload = JSON.parse(lines[1]!) as ProvenanceLookupResult;
        assert.strictEqual(blamePayload.schemaVersion, PROVENANCE_SCHEMA_VERSION);
        assert.strictEqual(blamePayload.entries.length, 1);
        assert.strictEqual(blamePayload.entries[0]!.commitSha, sha);

        const headPayload = JSON.parse(lines[2]!) as ProvenanceLookupResult;
        assert.strictEqual(headPayload.entries.length, 1);
        assert.strictEqual(headPayload.entries[0]!.commitSha, sha);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(CliTestLayer, Layer.fresh(TestConsole.layer))),
      ),
  );

  it.live(
    "returns empty moments cleanly when reading a pre-195 readonly DB without moment table",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-cli-prov-pre195-" }),
        );
        const derived = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
        yield* fs.makeDirectory(derived.stateDir, { recursive: true });

        // Create an existing pre-195 SQLite file lacking the `moment` table.
        yield* SqlClient.SqlClient.pipe(
          Effect.flatMap((sql) => sql`CREATE TABLE dummy_pre195 (id TEXT PRIMARY KEY)`),
          Effect.provide(NodeSqliteClient.layer({ filename: derived.dbPath })),
        );

        yield* runCliWith(
          ["provenance", "message", "msg-missing", "--base-dir", baseDir, "--json"],
          {
            version: "0.0.0",
          },
        );

        const lines = (yield* TestConsole.logLines).map(String);
        assert.strictEqual(lines.length, 1);
        const payload = JSON.parse(lines[0]!) as {
          readonly schemaVersion: number;
          readonly moments: ReadonlyArray<unknown>;
        };
        assert.strictEqual(payload.schemaVersion, PROVENANCE_SCHEMA_VERSION);
        assert.deepStrictEqual(payload.moments, []);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(CliTestLayer, Layer.fresh(TestConsole.layer))),
      ),
  );
});
