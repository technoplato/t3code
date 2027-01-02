import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  IsoDateTime,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as SettledExportQueueReactor from "./SettledExportQueueReactor.ts";

const T0_MS = 1_798_900_000_000;
const T0 = DateTime.makeUnsafe(T0_MS);
const T0_ISO = IsoDateTime.make(DateTime.formatIso(T0));

const decodeQueueEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SettledExportQueueReactor.SettledExportQueueEntry),
);

interface HarnessOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDirOverride?: string;
  readonly reactorOptions?: SettledExportQueueReactor.SettledExportQueueOptions;
  readonly lifecycleEvents?: Stream.Stream<OrchestrationV2DomainEvent>;
  readonly overrideFileSystem?: (base: FileSystem.FileSystem) => FileSystem.FileSystem;
}

const seedProject = Effect.fn("SettledExportQueueReactorTest.seedProject")(function* (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly sequence: number;
}) {
  const projects = yield* ProjectStore.ProjectStoreV2;
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: input.projectId,
    occurredAt: T0_ISO,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    sequence: input.sequence,
    eventId: EventId.make(`evt:project:${input.projectId}:${String(input.sequence)}`),
    type: "project.created",
    payload: {
      projectId: input.projectId,
      title: input.title,
      workspaceRoot: input.workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: T0_ISO,
      updatedAt: T0_ISO,
    },
  });
});

const seedThread = Effect.fn("SettledExportQueueReactorTest.seedThread")(function* (
  thread: OrchestrationV2AppThread,
  sequence: number,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* projections.applyStoredEvents([
    {
      sequence,
      commandId: null,
      event: threadCreatedEvent(`evt:thread-created:${thread.id}:${String(sequence)}`, thread),
    },
  ]);
});

const applyThreadUpdateEvent = Effect.fn("SettledExportQueueReactorTest.applyThreadUpdateEvent")(
  function* (
    type: "thread.deleted" | "thread.metadata-updated",
    thread: OrchestrationV2AppThread,
    sequence: number,
  ) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* projections.applyStoredEvents([
      {
        sequence,
        commandId: null,
        event: {
          id: EventId.make(`evt:${type}:${thread.id}:${String(sequence)}`),
          type,
          threadId: thread.id,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: thread.updatedAt,
          payload: thread,
        },
      },
    ]);
  },
);

const makeSettledEvent = (
  eventId: string,
  thread: OrchestrationV2AppThread,
  settledAtMs: number,
  extra?: { readonly cleanup?: true },
): OrchestrationV2DomainEvent => {
  const at = DateTime.makeUnsafe(settledAtMs);
  return {
    id: EventId.make(eventId),
    type: "thread.settled" as const,
    threadId: thread.id,
    providerInstanceId: thread.providerInstanceId,
    ...(extra?.cleanup === true ? { cleanup: true as const } : {}),
    occurredAt: at,
    payload: {
      ...thread,
      settledOverride: "settled",
      settledAt: at,
      updatedAt: at,
    },
  };
};

const readQueueLines = Effect.fn("SettledExportQueueReactorTest.readQueueLines")(function* (
  queuePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(queuePath))) {
    return [] as ReadonlyArray<SettledExportQueueReactor.SettledExportQueueEntry>;
  }
  const raw = yield* fs.readFileString(queuePath);
  const lines = raw.split("\n").filter((line) => line.length > 0);
  return yield* Effect.forEach(lines, (line) => decodeQueueEntry(line));
});

const runWithHarness = <A, E>(
  options: HarnessOptions,
  body: (ctx: {
    readonly reactor: SettledExportQueueReactor.SettledExportQueueReactor["Service"];
    readonly queuePath: string;
    readonly homeDir: string;
    readonly stateDir: string;
  }) => Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | Path.Path
    | ProjectStore.ProjectStoreV2
    | ProjectionStore.ProjectionStoreV2
    | Scope.Scope
  >,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const baseFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempHomeDir = yield* baseFs.realPath(
        yield* baseFs.makeTempDirectoryScoped({ prefix: "settled-export-home-" }),
      );
      const effectiveHomeDir = options.homeDirOverride ?? tempHomeDir;
      const fsLayer =
        options.overrideFileSystem !== undefined
          ? Layer.succeed(FileSystem.FileSystem, options.overrideFileSystem(baseFs))
          : Layer.succeed(FileSystem.FileSystem, baseFs);

      const dbLayer = SqlitePersistence.layerMemory;
      const storesLayer = Layer.mergeAll(
        ProjectStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ).pipe(Layer.provideMerge(dbLayer));

      const orchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
        streamReactorEvents: () => options.lifecycleEvents ?? Stream.empty,
      } as unknown as Orchestrator.OrchestratorV2["Service"]);

      const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "settled-export-state-",
      }).pipe(Layer.provide(NodeServices.layer));

      const reactorLayer = (
        options.reactorOptions !== undefined
          ? SettledExportQueueReactor.layerWithOptions(options.reactorOptions)
          : SettledExportQueueReactor.layer
      ).pipe(
        Layer.provideMerge(storesLayer),
        Layer.provideMerge(serverConfigLayer),
        Layer.provideMerge(fsLayer),
        Layer.provideMerge(Layer.succeed(Path.Path, path)),
        Layer.provide(orchestratorLayer),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, effectiveHomeDir)),
        Layer.provide(Layer.succeed(HostProcess.Environment, options.env ?? {})),
      );

      return yield* Effect.gen(function* () {
        const reactor = yield* SettledExportQueueReactor.SettledExportQueueReactor;
        const config = yield* ServerConfig.ServerConfig;
        const queuePath = path.join(
          config.stateDir,
          SettledExportQueueReactor.SETTLED_EXPORT_QUEUE_FILE_NAME,
        );
        return yield* body({
          reactor,
          queuePath,
          homeDir: tempHomeDir,
          stateDir: config.stateDir,
        });
      }).pipe(Effect.provide(reactorLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

describe("SettledExportQueueReactor", () => {
  it.effect(
    "appends valid NDJSON lines for run.completed and thread.settled with mode 0600, includes captains, dedupes replays, and runs via start()",
    () =>
      Effect.gen(function* () {
        const personalProjectId = ProjectId.make("project:personal-core");
        const normalThreadId = ThreadId.make("thread:personal-normal-1");
        const captainThreadId = ThreadId.make("thread:personal-captain-1");
        const streamedThreadId = ThreadId.make("thread:personal-streamed-1");

        const normalThread = makeThread(normalThreadId, T0, {
          projectId: personalProjectId,
          title: "Build event-driven queue",
        });
        const captainThread = makeThread(captainThreadId, T0, {
          projectId: personalProjectId,
          title: "captain workspace",
          captain: { promotedAt: T0_ISO, kind: "project" },
        });
        const streamedThread = makeThread(streamedThreadId, T0, {
          projectId: personalProjectId,
          title: "Streamed lifecycle thread",
        });

        const drained = yield* Deferred.make<void>();
        const streamedEvent = makeSettledEvent(
          "evt:streamed-settled",
          streamedThread,
          T0_MS + 9_000,
        );
        const lifecycleEvents = Stream.concat(
          Stream.make(streamedEvent),
          Stream.fromEffect(Deferred.succeed(drained, undefined)).pipe(Stream.drain),
        );

        yield* runWithHarness(
          {
            lifecycleEvents,
            reactorOptions: { allowUnfilteredExport: true },
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;

              yield* seedProject({
                projectId: personalProjectId,
                title: "personal-core",
                workspaceRoot: "/workspaces/personal-core",
                sequence: 1,
              });
              yield* seedThread(normalThread, 1);
              yield* seedThread(captainThread, 2);
              yield* seedThread(streamedThread, 3);

              // Non-completed run states produce zero lines.
              const runningRun = makeRun(normalThreadId, RunId.make("run:in-progress"), T0, {
                status: "running",
                completedAt: null,
              });
              const failedRun = makeRun(normalThreadId, RunId.make("run:failed"), T0, {
                status: "failed",
                completedAt: T0,
              });
              yield* reactor.handleEvent(
                runEvent("evt:run-running", "run.updated", runningRun, T0),
              );
              yield* reactor.handleEvent(runEvent("evt:run-failed", "run.updated", failedRun, T0));
              assert.isFalse(yield* fs.exists(queuePath));

              // Completed run writes exact JSON line and creates file with mode 0600.
              const completedRun = makeRun(normalThreadId, RunId.make("run:completed-1"), T0, {
                status: "completed",
                completedAt: DateTime.makeUnsafe(T0_MS + 1_000),
              });
              yield* reactor.handleEvent(
                runEvent("evt:run-completed-1", "run.updated", completedRun, T0),
              );
              // Post-checkpoint update for the same completed runId is deduped.
              yield* reactor.handleEvent(
                runEvent("evt:run-completed-1-cp", "run.updated", completedRun, T0),
              );

              assert.strictEqual((yield* fs.stat(queuePath)).mode & 0o777, 0o600);

              // Looser pre-existing file mode is tightened back to 0600 on the next append.
              yield* fs.chmod(queuePath, 0o644);
              yield* reactor.handleEvent(
                makeSettledEvent("evt:thread-settled-1", normalThread, T0_MS + 5_000),
              );
              assert.strictEqual((yield* fs.stat(queuePath)).mode & 0o777, 0o600);

              // Captain threads are eligible too.
              const captainRun = makeRun(captainThreadId, RunId.make("run:captain-1"), T0, {
                status: "completed",
                completedAt: DateTime.makeUnsafe(T0_MS + 7_000),
              });
              yield* reactor.handleEvent(
                runEvent("evt:captain-run-1", "run.updated", captainRun, T0),
              );

              // start() consumes OrchestratorV2.streamReactorEvents("lifecycle") end-to-end.
              yield* reactor.start();
              yield* Deferred.await(drained);

              const raw = yield* fs.readFileString(queuePath);
              assert.isTrue(raw.endsWith("\n"));
              const rawLines = raw.split("\n").filter((line) => line.length > 0);
              assert.deepStrictEqual(rawLines, [
                `{"threadId":"${normalThreadId}","updatedAtMs":${String(T0_MS + 1_000)},"event":"run.completed"}`,
                `{"threadId":"${normalThreadId}","updatedAtMs":${String(T0_MS + 5_000)},"event":"thread.settled"}`,
                `{"threadId":"${captainThreadId}","updatedAtMs":${String(T0_MS + 7_000)},"event":"run.completed"}`,
                `{"threadId":"${streamedThreadId}","updatedAtMs":${String(T0_MS + 9_000)},"event":"thread.settled"}`,
              ]);

              const parsed = yield* readQueueLines(queuePath);
              assert.strictEqual(parsed.length, 4);
            }),
        );
      }),
  );

  it.effect(
    "fails closed when export-exclude.json is missing, empty {}, a dangling symlink, or HOME is empty, unless allowUnfilteredExport is explicitly enabled",
    () =>
      Effect.gen(function* () {
        const projectId = ProjectId.make("project:fail-closed-default");
        const threadId = ThreadId.make("thread:fail-closed-default");
        const thread = makeThread(threadId, T0, { projectId });

        // 1. Default missing export-exclude.json with no env/option rules -> 0 lines emitted.
        yield* runWithHarness({}, ({ reactor, queuePath, homeDir }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            yield* seedProject({
              projectId,
              title: "Personal",
              workspaceRoot: "/workspaces/personal",
              sequence: 1,
            });
            yield* seedThread(thread, 1);

            yield* reactor.handleEvent(makeSettledEvent("evt:missing-file", thread, T0_MS + 100));
            assert.isFalse(yield* fs.exists(queuePath));

            // 2. Empty `{}` config with zero exclusion rules -> 0 lines emitted.
            const configDir = path.join(homeDir, ".config", "tandem-code");
            const configPath = path.join(configDir, "export-exclude.json");
            yield* fs.makeDirectory(configDir, { recursive: true });
            yield* fs.writeFileString(configPath, "{}\n");
            yield* reactor.handleEvent(makeSettledEvent("evt:empty-obj", thread, T0_MS + 200));
            assert.isFalse(yield* fs.exists(queuePath));

            // 3. Explicit empty arrays across all 3 rule lists -> 0 lines emitted.
            yield* fs.writeFileString(
              configPath,
              JSON.stringify({
                schemaVersion: 1,
                excludedProjectIds: [],
                excludedWorkspacePaths: [],
                excludedPatterns: [],
              }),
            );
            yield* reactor.handleEvent(makeSettledEvent("evt:empty-arrays", thread, T0_MS + 300));
            assert.isFalse(yield* fs.exists(queuePath));

            // 4. Dangling symlink at default exclude config path -> fails closed immediately.
            yield* fs.remove(configPath);
            yield* fs.symlink(path.join(homeDir, "nonexistent-exclude-target.json"), configPath);
            yield* reactor.handleEvent(
              makeSettledEvent("evt:dangling-symlink", thread, T0_MS + 400),
            );
            assert.isFalse(yield* fs.exists(queuePath));

            // 5. Replacing dangling symlink with explicit allowUnfilteredExport: true emits cleanly.
            yield* fs.remove(configPath);
            yield* fs.writeFileString(
              configPath,
              JSON.stringify({
                schemaVersion: 1,
                allowUnfilteredExport: true,
              }),
            );
            yield* reactor.handleEvent(
              makeSettledEvent("evt:explicit-unfiltered", thread, T0_MS + 500),
            );
            const entries = yield* readQueueLines(queuePath);
            assert.deepStrictEqual(entries, [
              {
                threadId,
                updatedAtMs: T0_MS + 500,
                event: "thread.settled",
              },
            ]);
          }),
        );

        // 6. Empty HOME fails closed even when allowUnfilteredExport is set in env.
        yield* runWithHarness(
          {
            homeDirOverride: "",
            env: { T3CODE_SETTLED_EXPORT_ALLOW_UNFILTERED: "true" },
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* seedProject({
                projectId,
                title: "Personal",
                workspaceRoot: "/workspaces/personal",
                sequence: 1,
              });
              yield* seedThread(thread, 1);
              yield* reactor.handleEvent(makeSettledEvent("evt:empty-home", thread, T0_MS + 600));
              assert.isFalse(yield* fs.exists(queuePath));
            }),
        );

        // 7. Dangling symlink still fails closed even when T3CODE_SETTLED_EXPORT_ALLOW_UNFILTERED=true.
        yield* runWithHarness(
          { env: { T3CODE_SETTLED_EXPORT_ALLOW_UNFILTERED: "true" } },
          ({ reactor, queuePath, homeDir }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const configDir = path.join(homeDir, ".config", "tandem-code");
              const configPath = path.join(configDir, "export-exclude.json");
              yield* fs.makeDirectory(configDir, { recursive: true });
              yield* fs.symlink(path.join(homeDir, "missing-target.json"), configPath);
              yield* seedProject({
                projectId,
                title: "Personal",
                workspaceRoot: "/workspaces/personal",
                sequence: 1,
              });
              yield* seedThread(thread, 1);
              yield* reactor.handleEvent(
                makeSettledEvent("evt:dangling-with-env", thread, T0_MS + 700),
              );
              assert.isFalse(yield* fs.exists(queuePath));
            }),
        );
      }),
  );

  it.effect(
    "suppresses excluded workspaces, project IDs, and patterns (including Unicode NFC/NFD, comma paths, and JSON array env) while failing closed on non-absolute or invalid config",
    () =>
      Effect.gen(function* () {
        const excludedProjectId = ProjectId.make("project:client-excluded-id");
        const workspaceClientProjectId = ProjectId.make("project:client-workspace");
        const commaClientProjectId = ProjectId.make("project:client-comma");
        const nfdClientProjectId = ProjectId.make("project:client-nfd");
        const siblingAllowedProjectId = ProjectId.make("project:client-sibling-allowed");
        const importedProjectId = ProjectId.make("project:imported-chats");

        yield* runWithHarness(
          {
            env: {
              T3CODE_EXPORT_EXCLUDE_PROJECT_IDS: excludedProjectId,
              T3CODE_EXPORT_EXCLUDE_WORKSPACES: [
                "/workspaces/client-alpha",
                "/tmp/acme, inc",
                "/workspaces/cafe\u0301-client",
              ].join("\n"),
              T3CODE_EXPORT_EXCLUDE_PATTERNS: "acme-corp,github.com/client-org,caf\u00e9-secret",
            },
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;

              yield* seedProject({
                projectId: excludedProjectId,
                title: "Neutral Title",
                workspaceRoot: "/workspaces/neutral",
                sequence: 1,
              });
              yield* seedProject({
                projectId: workspaceClientProjectId,
                title: "App Repo",
                workspaceRoot: "/workspaces/client-alpha/mobile",
                sequence: 2,
              });
              yield* seedProject({
                projectId: commaClientProjectId,
                title: "Comma Workspace",
                workspaceRoot: "/tmp/acme, inc/ios",
                sequence: 3,
              });
              yield* seedProject({
                projectId: nfdClientProjectId,
                title: "Normalized Workspace",
                // NFC form matches NFD rule `/workspaces/cafe\u0301-client` after Unicode NFC normalization.
                workspaceRoot: "/workspaces/caf\u00e9-client/app",
                sequence: 4,
              });
              yield* seedProject({
                projectId: siblingAllowedProjectId,
                title: "Personal Notes",
                workspaceRoot: "/workspaces/client-alpha-notes",
                sequence: 5,
              });
              yield* seedProject({
                projectId: importedProjectId,
                title: "Imported Chats",
                workspaceRoot: "/workspaces/imported",
                sequence: 6,
              });

              const byProjectId = makeThread(ThreadId.make("thread:by-project-id"), T0, {
                projectId: excludedProjectId,
              });
              const byWorkspace = makeThread(ThreadId.make("thread:by-workspace"), T0, {
                projectId: workspaceClientProjectId,
              });
              const byCommaWorkspace = makeThread(ThreadId.make("thread:by-comma"), T0, {
                projectId: commaClientProjectId,
              });
              const byNfdWorkspace = makeThread(ThreadId.make("thread:by-nfd-workspace"), T0, {
                projectId: nfdClientProjectId,
              });
              const byTitlePattern = makeThread(ThreadId.make("thread:by-title-pattern"), T0, {
                projectId: importedProjectId,
                title: "Debug ACME-CORP billing migration",
              });
              const byNfdTitlePattern = makeThread(ThreadId.make("thread:by-nfd-title"), T0, {
                projectId: importedProjectId,
                // NFD title matches NFC pattern `caf\u00e9-secret`.
                title: "Review cafe\u0301-secret launch",
              });
              const byPrPattern = makeThread(ThreadId.make("thread:by-pr-pattern"), T0, {
                projectId: importedProjectId,
                title: "Generic PR review",
                linkedPullRequest: {
                  projectId: importedProjectId,
                  repository: "client-org/service",
                  number: 42,
                  url: "https://github.com/client-org/service/pull/42",
                },
              });
              const byWorktree = makeThread(ThreadId.make("thread:by-worktree"), T0, {
                projectId: siblingAllowedProjectId,
                worktreePath: "/workspaces/client-alpha/worktree-1",
              });
              const siblingAllowed = makeThread(ThreadId.make("thread:sibling-allowed"), T0, {
                projectId: siblingAllowedProjectId,
                title: "Personal notes cleanup",
              });

              const allThreads = [
                byProjectId,
                byWorkspace,
                byCommaWorkspace,
                byNfdWorkspace,
                byTitlePattern,
                byNfdTitlePattern,
                byPrPattern,
                byWorktree,
                siblingAllowed,
              ];
              for (let idx = 0; idx < allThreads.length; idx += 1) {
                yield* seedThread(allThreads[idx]!, idx + 1);
              }

              for (const suppressed of allThreads.slice(0, -1)) {
                yield* reactor.handleEvent(
                  runEvent(
                    `evt:run:${suppressed.id}`,
                    "run.updated",
                    makeRun(suppressed.id, RunId.make(`run:${suppressed.id}`), T0),
                    T0,
                  ),
                );
                yield* reactor.handleEvent(
                  makeSettledEvent(`evt:settled:${suppressed.id}`, suppressed, T0_MS + 1_000),
                );
              }
              assert.isFalse(yield* fs.exists(queuePath));

              // Sibling path `/workspaces/client-alpha-notes` is NOT falsely excluded by `/workspaces/client-alpha`.
              yield* reactor.handleEvent(
                runEvent(
                  "evt:run:sibling",
                  "run.updated",
                  makeRun(siblingAllowed.id, RunId.make("run:sibling"), T0),
                  T0,
                ),
              );
              const entries = yield* readQueueLines(queuePath);
              assert.deepStrictEqual(entries, [
                {
                  threadId: siblingAllowed.id,
                  updatedAtMs: T0_MS,
                  event: "run.completed",
                },
              ]);
            }),
        );

        // JSON array syntax in T3CODE_EXPORT_EXCLUDE_WORKSPACES preserves commas inside paths.
        yield* runWithHarness(
          {
            env: {
              T3CODE_EXPORT_EXCLUDE_WORKSPACES: JSON.stringify(["/tmp/acme, inc"]),
            },
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const commaId = ProjectId.make("project:json-comma");
              const okId = ProjectId.make("project:json-ok");
              yield* seedProject({
                projectId: commaId,
                title: "Comma JSON",
                workspaceRoot: "/tmp/acme, inc/service",
                sequence: 1,
              });
              yield* seedProject({
                projectId: okId,
                title: "Personal JSON",
                workspaceRoot: "/tmp/personal-app",
                sequence: 2,
              });
              const commaThread = makeThread(ThreadId.make("thread:json-comma"), T0, {
                projectId: commaId,
              });
              const okThread = makeThread(ThreadId.make("thread:json-ok"), T0, {
                projectId: okId,
              });
              yield* seedThread(commaThread, 1);
              yield* seedThread(okThread, 2);

              yield* reactor.handleEvent(
                makeSettledEvent("evt:json-comma", commaThread, T0_MS + 10),
              );
              assert.isFalse(yield* fs.exists(queuePath));
              yield* reactor.handleEvent(makeSettledEvent("evt:json-ok", okThread, T0_MS + 20));
              const entries = yield* readQueueLines(queuePath);
              assert.deepStrictEqual(entries, [
                { threadId: okThread.id, updatedAtMs: T0_MS + 20, event: "thread.settled" },
              ]);
            }),
        );

        // Non-absolute, env-var, glob, and comma-separated workspace rules MUST fail closed for the entire policy.
        for (const badWorkspace of [
          "work/client-a",
          "$WORK/client-a",
          "~/$WORK/client-a",
          "/work/$CLIENT-a",
          "/work/${CLIENT}-a",
          "/work/client-*",
          "/zzz,/work/client-a",
          "/zzz,~/work/client-a",
          "/zzz, /work/client-a",
        ]) {
          yield* runWithHarness(
            {
              env: {
                T3CODE_EXPORT_EXCLUDE_WORKSPACES: badWorkspace,
              },
            },
            ({ reactor, queuePath }) =>
              Effect.gen(function* () {
                const fs = yield* FileSystem.FileSystem;
                const okProjectId = ProjectId.make("project:personal-blocked-by-bad-rule");
                yield* seedProject({
                  projectId: okProjectId,
                  title: "Personal",
                  workspaceRoot: "/workspaces/personal",
                  sequence: 1,
                });
                const okThread = makeThread(ThreadId.make("thread:personal-blocked"), T0, {
                  projectId: okProjectId,
                });
                yield* seedThread(okThread, 1);
                yield* reactor.handleEvent(
                  makeSettledEvent(`evt:bad-ws:${badWorkspace}`, okThread, T0_MS + 50),
                );
                assert.isFalse(yield* fs.exists(queuePath));
              }),
          );
        }

        // Default ~/.config/tandem-code/export-exclude.json + symlink realPath resolution + fail-closed checks.
        yield* runWithHarness({}, ({ reactor, queuePath, homeDir }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;

            const realClientDir = path.join(homeDir, "repos", "client-beta");
            const symlinkClientDir = path.join(homeDir, "shortcut-beta");
            yield* fs.makeDirectory(realClientDir, { recursive: true });
            yield* fs.symlink(realClientDir, symlinkClientDir);

            const configDir = path.join(homeDir, ".config", "tandem-code");
            const configPath = path.join(configDir, "export-exclude.json");
            yield* fs.makeDirectory(configDir, { recursive: true });
            yield* fs.writeFileString(
              configPath,
              JSON.stringify({
                schemaVersion: 1,
                excludedWorkspacePaths: [realClientDir],
                excludedPatterns: ["secret-client"],
              }),
            );

            const symlinkProjectId = ProjectId.make("project:symlink-client");
            const personalProjectId = ProjectId.make("project:personal-ok");
            yield* seedProject({
              projectId: symlinkProjectId,
              title: "Shortcut Repo",
              workspaceRoot: symlinkClientDir,
              sequence: 1,
            });
            yield* seedProject({
              projectId: personalProjectId,
              title: "Personal Repo",
              workspaceRoot: path.join(homeDir, "repos", "personal"),
              sequence: 2,
            });

            const symlinkThread = makeThread(ThreadId.make("thread:symlink-client"), T0, {
              projectId: symlinkProjectId,
            });
            const personalThread = makeThread(ThreadId.make("thread:personal-ok"), T0, {
              projectId: personalProjectId,
            });
            yield* seedThread(symlinkThread, 1);
            yield* seedThread(personalThread, 2);

            yield* reactor.handleEvent(
              makeSettledEvent("evt:symlink-settled", symlinkThread, T0_MS + 100),
            );
            assert.isFalse(yield* fs.exists(queuePath));

            // Typo key in export-exclude.json must FAIL CLOSED rather than leak!
            yield* fs.writeFileString(
              configPath,
              JSON.stringify({
                schemaVersion: 1,
                excludeWorkspacePaths: [realClientDir],
              }),
            );
            yield* reactor.handleEvent(
              makeSettledEvent("evt:personal-while-invalid", personalThread, T0_MS + 200),
            );
            assert.isFalse(yield* fs.exists(queuePath));

            // Corrupt JSON also fails closed.
            yield* fs.writeFileString(configPath, "{ not valid json");
            yield* reactor.handleEvent(
              makeSettledEvent("evt:personal-while-corrupt", personalThread, T0_MS + 300),
            );
            assert.isFalse(yield* fs.exists(queuePath));

            // Fixing the config file hot-reloads and resumes emitting personal threads.
            yield* fs.writeFileString(
              configPath,
              JSON.stringify({
                schemaVersion: 1,
                excludedWorkspacePaths: [realClientDir],
              }),
            );
            yield* reactor.handleEvent(
              makeSettledEvent("evt:personal-after-fix", personalThread, T0_MS + 400),
            );
            const entries = yield* readQueueLines(queuePath);
            assert.deepStrictEqual(entries, [
              {
                threadId: personalThread.id,
                updatedAtMs: T0_MS + 400,
                event: "thread.settled",
              },
            ]);
          }),
        );

        // Missing explicit T3CODE_EXPORT_EXCLUDE_PATH must fail closed.
        yield* runWithHarness(
          {
            env: { T3CODE_EXPORT_EXCLUDE_PATH: "/nonexistent/does-not-exist/export-exclude.json" },
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const projectId = ProjectId.make("project:explicit-missing");
              yield* seedProject({
                projectId,
                title: "Personal",
                workspaceRoot: "/workspaces/personal",
                sequence: 1,
              });
              const thread = makeThread(ThreadId.make("thread:explicit-missing"), T0, {
                projectId,
              });
              yield* seedThread(thread, 1);
              yield* reactor.handleEvent(
                makeSettledEvent("evt:explicit-missing", thread, T0_MS + 500),
              );
              assert.isFalse(yield* fs.exists(queuePath));
            }),
        );
      }),
  );

  it.effect(
    "strictly suppresses hidden, subagent, delegated, side-chat, workflow-step, devReplay, imported-history (v1_import / moved), deleted, post-settle deleted/renamed, cleanup, and imported events",
    () =>
      runWithHarness(
        {
          reactorOptions: {
            excludedPatterns: ["client-secret"],
          },
        },
        ({ reactor, queuePath }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const projectId = ProjectId.make("project:personal-filter");
            yield* seedProject({
              projectId,
              title: "Personal",
              workspaceRoot: "/workspaces/personal-filter",
              sequence: 1,
            });

            const parentId = ThreadId.make("thread:parent");
            const suppressedThreads: ReadonlyArray<OrchestrationV2AppThread> = [
              makeThread(ThreadId.make("thread:hidden"), T0, {
                projectId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("thread:hidden"),
                  hidden: true,
                },
              }),
              makeThread(ThreadId.make("thread:subagent"), T0, {
                projectId,
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "subagent",
                  rootThreadId: parentId,
                },
              }),
              makeThread(ThreadId.make("thread:delegated"), T0, {
                projectId,
                delegatedFrom: {
                  environmentId: EnvironmentId.make("env:remote"),
                  threadId: parentId,
                  title: "Remote parent",
                },
              }),
              makeThread(ThreadId.make("thread:sidechat"), T0, {
                projectId,
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: null,
                  rootThreadId: parentId,
                  sideChat: true,
                },
              }),
              makeThread(ThreadId.make("thread:workflow-step"), T0, {
                projectId,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: ThreadId.make("thread:workflow-step"),
                  workflowStep: true,
                },
              }),
              makeThread(ThreadId.make("thread:dev-replay"), T0, {
                projectId,
                providerInstanceId: ProviderInstanceId.make("devReplay"),
              }),
              makeThread(ThreadId.make("thread:v1-import"), T0, {
                projectId,
                historyOrigin: "v1_import",
              }),
              makeThread(ThreadId.make("thread:import:moved-1"), T0, {
                projectId,
              }),
              makeThread(ThreadId.make("thread:deleted"), T0, {
                projectId,
                deletedAt: T0,
              }),
            ];

            let seq = 1;
            for (const thread of suppressedThreads) {
              yield* seedThread(thread, seq);
              seq += 1;
              yield* reactor.handleEvent(
                runEvent(
                  `evt:run:${thread.id}`,
                  "run.updated",
                  makeRun(thread.id, RunId.make(`run:${thread.id}`), T0, {
                    providerInstanceId: thread.providerInstanceId,
                  }),
                  T0,
                ),
              );
              yield* reactor.handleEvent(
                makeSettledEvent(`evt:settled:${thread.id}`, thread, T0_MS + seq * 100),
              );
            }

            // Re-reading live projection on thread.settled suppresses a thread deleted right after settling.
            const deletedAfterSettle = makeThread(
              ThreadId.make("thread:deleted-after-settle"),
              T0,
              {
                projectId,
                title: "Safe before delete",
              },
            );
            yield* seedThread(deletedAfterSettle, seq);
            seq += 1;
            yield* applyThreadUpdateEvent(
              "thread.deleted",
              { ...deletedAfterSettle, deletedAt: DateTime.makeUnsafe(T0_MS + 2_000) },
              seq,
            );
            seq += 1;
            yield* reactor.handleEvent(
              makeSettledEvent("evt:stale-settled-deleted", deletedAfterSettle, T0_MS + 1_500),
            );

            // Re-reading live projection on thread.settled catches a rename to an excluded pattern.
            const renamedAfterSettle = makeThread(
              ThreadId.make("thread:renamed-after-settle"),
              T0,
              {
                projectId,
                title: "Safe title at settle time",
              },
            );
            yield* seedThread(renamedAfterSettle, seq);
            seq += 1;
            yield* applyThreadUpdateEvent(
              "thread.metadata-updated",
              { ...renamedAfterSettle, title: "client-secret incident" },
              seq,
            );
            seq += 1;
            yield* reactor.handleEvent(
              makeSettledEvent("evt:stale-settled-renamed", renamedAfterSettle, T0_MS + 2_500),
            );

            // Cleanup and imported events on a normal personal thread are also suppressed.
            const normalThread = makeThread(ThreadId.make("thread:normal-cleanup"), T0, {
              projectId,
            });
            yield* seedThread(normalThread, seq);
            yield* reactor.handleEvent(
              makeSettledEvent("evt:cleanup-settled", normalThread, T0_MS + 10_000, {
                cleanup: true,
              }),
            );
            for (const importedId of [
              "migration:v1:settled-1",
              "thread-import:v1:settled-2",
              "agent-session-import:v2:settled-3",
            ]) {
              yield* reactor.handleEvent(
                makeSettledEvent(importedId, normalThread, T0_MS + 11_000),
              );
            }

            assert.isFalse(yield* fs.exists(queuePath));
          }),
      ),
  );

  it.effect(
    "handles disk write errors, torn lines, symlink & O_NOFOLLOW TOCTOU, and rotation safely without crashing orchestration",
    () =>
      Effect.gen(function* () {
        const projectId = ProjectId.make("project:disk-resilience");
        const threadId = ThreadId.make("thread:disk-resilience");
        const thread = makeThread(threadId, T0, { projectId });

        // 1. Disk write error fails non-fatally and recovers on next attempt.
        let failOpen = true;
        yield* runWithHarness(
          {
            reactorOptions: { allowUnfilteredExport: true },
            overrideFileSystem: (base) => ({
              ...base,
              open: (targetPath, opts) =>
                failOpen &&
                targetPath.endsWith(SettledExportQueueReactor.SETTLED_EXPORT_QUEUE_FILE_NAME)
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: "PermissionDenied",
                        module: "FileSystem",
                        method: "open",
                        pathOrDescriptor: targetPath,
                      }),
                    )
                  : base.open(targetPath, opts),
            }),
          },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* seedProject({
                projectId,
                title: "Resilience",
                workspaceRoot: "/workspaces/resilience",
                sequence: 1,
              });
              yield* seedThread(thread, 1);

              const firstRun = makeRun(threadId, RunId.make("run:disk-err-1"), T0, {
                completedAt: DateTime.makeUnsafe(T0_MS + 1_000),
              });
              // Disk failure logs non-fatally and does not reject or mark the key seen.
              yield* reactor.handleEvent(runEvent("evt:disk-err-1", "run.updated", firstRun, T0));
              assert.isFalse(yield* fs.exists(queuePath));

              // Once disk recovers, subsequent writes succeed cleanly.
              failOpen = false;
              yield* reactor.handleEvent(
                runEvent("evt:disk-ok-retry", "run.updated", firstRun, T0),
              );
              const entries = yield* readQueueLines(queuePath);
              assert.deepStrictEqual(entries, [
                {
                  threadId,
                  updatedAtMs: T0_MS + 1_000,
                  event: "run.completed",
                },
              ]);
            }),
        );

        // 2. Torn-line guard prepends '\n' when existing queue file does not end with a newline.
        yield* runWithHarness(
          { reactorOptions: { allowUnfilteredExport: true } },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* fs.writeFileString(queuePath, '{"threadId":"torn-partial', { mode: 0o600 });
              yield* seedProject({
                projectId,
                title: "Torn Guard",
                workspaceRoot: "/workspaces/torn-guard",
                sequence: 1,
              });
              yield* seedThread(thread, 1);

              yield* reactor.handleEvent(
                runEvent(
                  "evt:after-torn",
                  "run.updated",
                  makeRun(threadId, RunId.make("run:after-torn"), T0, {
                    completedAt: DateTime.makeUnsafe(T0_MS + 1_500),
                  }),
                  T0,
                ),
              );

              const raw = yield* fs.readFileString(queuePath);
              const lines = raw.split("\n").filter((line) => line.length > 0);
              assert.strictEqual(lines.length, 2);
              assert.strictEqual(lines[0], '{"threadId":"torn-partial');
              assert.deepStrictEqual(yield* decodeQueueEntry(lines[1]!), {
                threadId,
                updatedAtMs: T0_MS + 1_500,
                event: "run.completed",
              });
            }),
        );

        // 3. Symlinked queue target is refused via lstat without touching the target file.
        yield* runWithHarness(
          { reactorOptions: { allowUnfilteredExport: true } },
          ({ reactor, queuePath, homeDir }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const decoyTarget = path.join(homeDir, "decoy.txt");
              yield* fs.writeFileString(decoyTarget, "untouched\n");
              yield* fs.symlink(decoyTarget, queuePath);

              yield* seedProject({
                projectId,
                title: "Symlink Check",
                workspaceRoot: "/workspaces/symlink-check",
                sequence: 1,
              });
              yield* seedThread(thread, 1);
              yield* reactor.handleEvent(
                makeSettledEvent("evt:symlink-refused", thread, T0_MS + 2_000),
              );
              assert.strictEqual(yield* fs.readFileString(decoyTarget), "untouched\n");
            }),
        );

        // 4. TOCTOU symlink swap after lstat is still blocked atomically by kernel O_NOFOLLOW.
        yield* runWithHarness(
          {
            reactorOptions: { allowUnfilteredExport: true },
            overrideFileSystem: (base) => ({
              ...base,
              lstat: (targetPath) =>
                targetPath.endsWith(SettledExportQueueReactor.SETTLED_EXPORT_QUEUE_FILE_NAME)
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: "NotFound",
                        module: "FileSystem",
                        method: "lstat",
                        pathOrDescriptor: targetPath,
                      }),
                    )
                  : base.lstat(targetPath),
            }),
          },
          ({ reactor, queuePath, homeDir }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const decoyTarget = path.join(homeDir, "decoy-toctou.txt");
              yield* fs.writeFileString(decoyTarget, "untouched-toctou\n");
              yield* fs.symlink(decoyTarget, queuePath);

              yield* seedProject({
                projectId,
                title: "TOCTOU Check",
                workspaceRoot: "/workspaces/toctou-check",
                sequence: 1,
              });
              yield* seedThread(thread, 1);
              yield* reactor.handleEvent(
                makeSettledEvent("evt:toctou-refused", thread, T0_MS + 2_100),
              );
              assert.strictEqual(yield* fs.readFileString(decoyTarget), "untouched-toctou\n");
            }),
        );

        // 5. Queue rotation preserves 0600 on both rotated and fresh active queue files.
        yield* runWithHarness(
          { reactorOptions: { allowUnfilteredExport: true, maxQueueBytes: 120 } },
          ({ reactor, queuePath }) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              yield* seedProject({
                projectId,
                title: "Rotation",
                workspaceRoot: "/workspaces/rotation",
                sequence: 1,
              });
              yield* seedThread(thread, 1);

              yield* reactor.handleEvent(
                runEvent(
                  "evt:rot-1",
                  "run.updated",
                  makeRun(threadId, RunId.make("run:rot-1"), T0, {
                    completedAt: DateTime.makeUnsafe(T0_MS + 100),
                  }),
                  T0,
                ),
              );
              yield* reactor.handleEvent(
                runEvent(
                  "evt:rot-2",
                  "run.updated",
                  makeRun(threadId, RunId.make("run:rot-2"), T0, {
                    completedAt: DateTime.makeUnsafe(T0_MS + 200),
                  }),
                  T0,
                ),
              );

              const rotatedPath = `${queuePath}.1`;
              assert.isTrue(yield* fs.exists(rotatedPath));
              assert.strictEqual((yield* fs.stat(rotatedPath)).mode & 0o777, 0o600);
              assert.strictEqual((yield* fs.stat(queuePath)).mode & 0o777, 0o600);

              const rotatedEntries = yield* readQueueLines(rotatedPath);
              const activeEntries = yield* readQueueLines(queuePath);
              assert.deepStrictEqual(rotatedEntries, [
                { threadId, updatedAtMs: T0_MS + 100, event: "run.completed" },
              ]);
              assert.deepStrictEqual(activeEntries, [
                { threadId, updatedAtMs: T0_MS + 200, event: "run.completed" },
              ]);
            }),
        );
      }),
  );

  it.effect(
    "parks RuntimeLayer.layerSettledExportQueueReactor until ServerActivation and emits post-commit events once active",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const homeDir = yield* fs.realPath(
            yield* fs.makeTempDirectoryScoped({ prefix: "settled-export-wire-home-" }),
          );
          const activation = yield* Deferred.make<void>();
          const drained = yield* Deferred.make<void>();

          const projectId = ProjectId.make("project:wire-test");
          const threadId = ThreadId.make("thread:wire-test");
          const thread = makeThread(threadId, T0, { projectId });
          const lifecycleEvents = Stream.concat(
            Stream.make(makeSettledEvent("evt:wire-settled", thread, T0_MS + 3_000)),
            Stream.fromEffect(Deferred.succeed(drained, undefined)).pipe(Stream.drain),
          );

          const dbLayer = SqlitePersistence.layerMemory;
          const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
            prefix: "settled-export-wire-state-",
          });
          const baseEnv = Layer.mergeAll(
            ProjectStore.layer,
            ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
            serverConfigLayer,
            NodeCrypto.layerDigest,
            Layer.succeed(Orchestrator.OrchestratorV2, {
              streamReactorEvents: () => lifecycleEvents,
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
            Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
            Layer.succeed(HostProcess.HomeDirectory, homeDir),
            Layer.succeed(HostProcess.Environment, {
              T3CODE_EXPORT_EXCLUDE_PATTERNS: "client-placeholder",
            }),
          ).pipe(Layer.provideMerge(dbLayer));

          yield* Effect.gen(function* () {
            yield* seedProject({
              projectId,
              title: "Wire Test",
              workspaceRoot: "/workspaces/wire-test",
              sequence: 1,
            });
            yield* seedThread(thread, 1);
            const config = yield* ServerConfig.ServerConfig;
            const queuePath = path.join(
              config.stateDir,
              SettledExportQueueReactor.SETTLED_EXPORT_QUEUE_FILE_NAME,
            );

            // Mount the exact runtime layer wired into server.ts.
            yield* Layer.build(RuntimeLayer.layerSettledExportQueueReactor);
            // Parked prior to ServerActivation: nothing written yet.
            assert.isFalse(yield* fs.exists(queuePath));

            yield* Deferred.succeed(activation, undefined);
            yield* Deferred.await(drained);

            const entries = yield* readQueueLines(queuePath);
            assert.deepStrictEqual(entries, [
              {
                threadId,
                updatedAtMs: T0_MS + 3_000,
                event: "thread.settled",
              },
            ]);
            assert.strictEqual((yield* fs.stat(queuePath)).mode & 0o777, 0o600);
          }).pipe(Effect.provide(baseEnv));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
