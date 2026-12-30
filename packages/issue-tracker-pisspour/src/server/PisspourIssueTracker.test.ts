import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { VcsProcessSpawnError } from "@t3tools/contracts/vcs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { PISSPOUR_HOST, PISSPOUR_KIND, parsePisspourIssueUrl } from "../shared/issueUrl.ts";
import * as PisspourCli from "./PisspourCli.ts";
import * as PisspourDriver from "./driver.ts";
import { toPisspourState } from "./PisspourIssueTracker.ts";

const SAMPLE_ISSUE = {
  id: "4771",
  title: "Support issues.pisspoursoftware.xyz URLs",
  status: "Open",
  priority: "P2",
  issueType: "feature",
  area: "T3 Code / issue tracker",
  claimantId: "antigravity/impl@t3",
  product: { id: "scribe", name: "Scribe" },
  details: "Support linking Pisspour issues across all surfaces.",
  viewerURL: "https://issues.pisspoursoftware.xyz/issues/4771",
  createdAtMs: 1798658250846,
  updatedAtMs: 1798658300000,
  workLog: [
    {
      id: "work-4771-filed",
      agentId: "claude-code",
      commitSha: null,
      occurredAtMs: 1798658250721,
      state: "filed",
      summary: "Filed from audit.",
    },
    {
      id: "work-4771-progress",
      agentId: "antigravity",
      commitSha: "abc1234",
      occurredAtMs: 1798658290000,
      state: "progress",
      summary: "Implemented tracker package.",
    },
  ],
};

function makeFakeHost(
  run: SourceControlHost.SourceControlHost["Service"]["process"]["run"],
): Layer.Layer<SourceControlHost.SourceControlHost> {
  return Layer.succeed(
    SourceControlHost.SourceControlHost,
    SourceControlHost.SourceControlHost.of({
      settings: {
        get: Effect.die("unused settings.get"),
        getWithSecrets: () => Effect.die("unused settings.getWithSecrets"),
        update: () => Effect.die("unused settings.update"),
      },
      process: { run },
      git: {
        execute: () => Effect.die("unused git"),
        resolveCommit: () => Effect.die("unused git"),
        remotes: () => Effect.die("unused git"),
        readConfigValue: () => Effect.die("unused git"),
        resolvePrimaryRemoteName: () => Effect.die("unused git"),
        ensureRemote: () => Effect.die("unused git"),
        listLocalBranchNames: () => Effect.die("unused git"),
        fetchRemoteBranch: () => Effect.die("unused git"),
        fetchRemoteTrackingBranch: () => Effect.die("unused git"),
        setBranchUpstream: () => Effect.die("unused git"),
        createBranch: () => Effect.die("unused git"),
        writeConfigValue: () => Effect.die("unused git"),
        switchRef: () => Effect.die("unused git"),
      },
    }),
  );
}

describe("parsePisspourIssueUrl", () => {
  it.each([
    "https://issues.pisspoursoftware.xyz/issues/4771",
    "https://issues.pisspoursoftware.xyz/issues/4771/",
    "https://issues.pisspoursoftware.xyz/issues/4771#evidence-logs",
    "https://issues.pisspoursoftware.xyz/issues/4771?tab=work",
    "https://ISSUES.PISSPOURSOFTWARE.XYZ/issues/4771",
  ])("parses %s", (href) => {
    expect(parsePisspourIssueUrl(new URL(href))).toEqual({
      host: PISSPOUR_HOST,
      workspace: PISSPOUR_HOST,
      scope: "issues",
      key: "4771",
    });
  });

  it.each([
    "http://issues.pisspoursoftware.xyz/issues/4771",
    "https://issues.pisspoursoftware.xyz.evil.example/issues/4771",
    "https://issues.pisspoursoftware.xyz/issues/0",
    "https://issues.pisspoursoftware.xyz/issues/abc",
    "https://issues.pisspoursoftware.xyz/issues/4771/extra",
    "https://issues.pisspoursoftware.xyz/products/scribe",
  ])("rejects %s", (href) => {
    expect(parsePisspourIssueUrl(new URL(href))).toBeNull();
  });
});

describe("toPisspourState", () => {
  it.each(["Verified", "Closed", "Resolved", "Fixed", "verified"])(
    "maps %s to closed",
    (status) => {
      expect(toPisspourState(status)).toEqual({
        category: "closed",
        name: status,
        closeReason: "completed",
      });
    },
  );

  it.each(["Open", "InProgress", "FeedbackRequested", "VerificationNeeded", "PartiallyDone"])(
    "maps %s to open",
    (status) => {
      expect(toPisspourState(status)).toEqual({ category: "open", name: status });
    },
  );
});

describe("resolveIssuesBinary", () => {
  it.effect("falls back to ~/.local/bin/issues when PATH omits it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pisspour-home-" });
      const localBin = path.join(tempHome, ".local", "bin");
      const binary = path.join(localBin, "issues");
      yield* fs.makeDirectory(localBin, { recursive: true });
      yield* fs.writeFileString(binary, "#!/bin/sh\n");

      const resolved = yield* PisspourCli.resolveIssuesBinary().pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.HomeDirectory, tempHome),
        Effect.provideService(HostProcess.Environment, { PATH: "/usr/bin:/bin" }),
      );
      expect(resolved).toBe(binary);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prefers issues found on PATH over ~/.local/bin/issues", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pisspour-path-" });
      const pathBin = path.join(tempRoot, "custom-bin");
      const localBin = path.join(tempRoot, "home", ".local", "bin");
      const pathBinary = path.join(pathBin, "issues");
      const fallbackBinary = path.join(localBin, "issues");
      yield* fs.makeDirectory(pathBin, { recursive: true });
      yield* fs.makeDirectory(localBin, { recursive: true });
      yield* fs.writeFileString(pathBinary, "#!/bin/sh\n");
      yield* fs.writeFileString(fallbackBinary, "#!/bin/sh\n");

      const resolved = yield* PisspourCli.resolveIssuesBinary().pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.HomeDirectory, path.join(tempRoot, "home")),
        Effect.provideService(HostProcess.Environment, { PATH: `${pathBin}:/usr/bin` }),
      );
      expect(resolved).toBe(pathBinary);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("PisspourIssueTracker", () => {
  it.effect("decodes issues show JSON into IssueDetail and IssueLink", () => {
    const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
    const hostLayer = makeFakeHost((input) => {
      calls.push({ command: input.command, args: input.args });
      return Effect.succeed({
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout: JSON.stringify(SAMPLE_ISSUE),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    });

    return Effect.gen(function* () {
      const tracker = yield* PisspourDriver.make;
      expect(tracker.kind).toBe(PISSPOUR_KIND);
      expect(tracker.standalone.credential).toBeNull();
      expect(tracker.capabilities).toMatchObject({
        search: true,
        create: false,
        comment: false,
        edit: false,
      });

      const detail = yield* tracker.getIssue({
        cwd: "/w/project",
        host: PISSPOUR_HOST,
        scope: "issues",
        key: "#4771",
      });
      expect(calls[0]?.args).toEqual(["show", "4771", "--json", "--stored"]);
      expect(detail).toMatchObject({
        key: "4771",
        displayKey: "#4771",
        title: SAMPLE_ISSUE.title,
        url: SAMPLE_ISSUE.viewerURL,
        state: { category: "open", name: "Open" },
        body: SAMPLE_ISSUE.details,
        closedAt: null,
        author: { login: "claude-code", name: null, avatarUrl: null },
        assignees: [{ login: "antigravity/impl@t3", name: null, avatarUrl: null }],
        commentCount: 2,
        states: [],
        viewerPermissions: {
          setState: false,
          comment: false,
          edit: false,
          labels: false,
          assignees: false,
        },
      });
      expect(detail.labels.map((label) => label.name)).toEqual([
        "P2",
        "feature",
        "Scribe",
        "T3 Code / issue tracker",
      ]);
      expect(detail.comments[1]).toMatchObject({
        id: "work-4771-progress",
        author: { login: "antigravity", name: null, avatarUrl: null },
        body: "**[progress]** `abc1234` Implemented tracker package.",
      });

      const link = yield* tracker.getIssueLink!({
        cwd: "/w/project",
        host: PISSPOUR_HOST,
        scope: "issues",
        key: "4771",
      });
      expect(link).toEqual({
        title: SAMPLE_ISSUE.title,
        url: SAMPLE_ISSUE.viewerURL,
        displayKey: "#4771",
      });
    }).pipe(
      Effect.provide(Layer.mergeAll(hostLayer, NodeServices.layer)),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
      Effect.provideService(HostProcess.HomeDirectory, "/nonexistent-home"),
    );
  });

  it.effect("maps exit 3 to not-found and ENOENT spawn error to missing-tool", () => {
    let mode: "not-found" | "missing-tool" = "not-found";
    const hostLayer = makeFakeHost((input) =>
      mode === "not-found"
        ? Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(3),
            stdout: "",
            stderr: "Issue #999999 does not exist.\n",
            stdoutTruncated: false,
            stderrTruncated: false,
          })
        : Effect.fail(
            new VcsProcessSpawnError({
              operation: input.operation,
              command: input.command,
              cwd: input.cwd,
              cause: Object.assign(new Error("spawn issues ENOENT"), { code: "ENOENT" }),
            }),
          ),
    );

    return Effect.gen(function* () {
      const tracker = yield* PisspourDriver.make;
      const missingIssue = yield* Effect.flip(
        tracker.getIssue({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "issues",
          key: "999999",
        }),
      );
      expect(missingIssue.reason).toBe("not-found");

      mode = "missing-tool";
      const missingCli = yield* Effect.flip(tracker.probeCredential({ token: "", fields: {} }));
      expect(missingCli.reason).toBe("missing-tool");
    }).pipe(
      Effect.provide(Layer.mergeAll(hostLayer, NodeServices.layer)),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
      Effect.provideService(HostProcess.HomeDirectory, "/nonexistent-home"),
    );
  });

  it.effect(
    "caches probeCredential, binds equals-attached flags, and filters listIssues cleanly",
    () => {
      let versionCalls = 0;
      const listCalls: Array<{
        readonly args: ReadonlyArray<string>;
        readonly outputMode: string | undefined;
      }> = [];
      const hostLayer = makeFakeHost((input) => {
        if (input.args[0] === "version") {
          versionCalls += 1;
          return Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: "1.33.0: commit abcdef\n",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          });
        }
        listCalls.push({ args: input.args, outputMode: input.outputMode });
        return Effect.succeed({
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: JSON.stringify([
            SAMPLE_ISSUE,
            {
              ...SAMPLE_ISSUE,
              id: "4749",
              status: "Verified",
              createdAtMs: 1e20,
              updatedAtMs: 1798659000000,
            },
          ]),
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        });
      });

      return Effect.gen(function* () {
        const tracker = yield* PisspourDriver.make;
        const first = yield* tracker.probeCredential({ token: "", fields: {} });
        const second = yield* tracker.probeCredential({ token: "", fields: {} });
        expect(first).toEqual({
          account: "issues CLI 1.33.0",
          workspace: PISSPOUR_HOST,
          scopes: [{ key: "issues", name: "All issues" }],
        });
        expect(second).toEqual(first);
        expect(versionCalls).toBe(1);

        // Leading-dash query/product stay attached with `=` so Effect CLI cannot parse them as flags.
        const page = yield* tracker.listIssues({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "-scribe",
          involvement: "all",
          state: "open",
          limit: 10,
          query: "--help",
          sort: "updated",
        });
        expect(listCalls[0]).toEqual({
          args: [
            "list",
            "--json",
            "--brief",
            "--product=-scribe",
            "--search=--help",
            "--limit=200",
          ],
          outputMode: "error",
        });
        expect(page.items.map((item) => item.key)).toEqual(["4771"]);
        expect(page.nextCursor).toBeNull();

        // Out-of-range finite timestamps degrade cleanly to epoch ISO instead of throwing.
        const closed = yield* tracker.listIssues({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "issues",
          involvement: "all",
          state: "closed",
          limit: 10,
          sort: "updated",
        });
        expect(closed.items[0]?.createdAt).toBe("1970-01-01T00:00:00.000Z");

        // Involvement filters never silently return unrelated rows.
        const authoredMatch = yield* tracker.listIssues({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "issues",
          involvement: "authored",
          viewer: "claude-code",
          state: "all",
          limit: 10,
          sort: "updated",
        });
        expect(authoredMatch.items.map((item) => item.key)).toEqual(["4749", "4771"]);

        const authoredMiss = yield* tracker.listIssues({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "issues",
          involvement: "authored",
          viewer: "someone-else",
          state: "all",
          limit: 10,
          sort: "updated",
        });
        expect(authoredMiss.items).toEqual([]);

        const beforeMentioned = listCalls.length;
        const mentioned = yield* tracker.listIssues({
          cwd: "/w/project",
          host: PISSPOUR_HOST,
          scope: "issues",
          involvement: "mentioned",
          viewer: "claude-code",
          state: "all",
          limit: 10,
          sort: "updated",
        });
        expect(mentioned).toEqual({ items: [], nextCursor: null });
        expect(listCalls.length).toBe(beforeMentioned);
      }).pipe(
        Effect.provide(Layer.mergeAll(hostLayer, NodeServices.layer)),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provideService(HostProcess.HomeDirectory, "/nonexistent-home"),
      );
    },
  );
});
