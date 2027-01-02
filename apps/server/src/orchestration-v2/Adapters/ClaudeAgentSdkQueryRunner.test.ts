// oxlint-disable effecttsgo/node-builtin-import -- the fake CLI and its leftover child are real processes.
import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Gateway from "../../mcp/McpGateway.ts";
import * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  ClaudeAgentSdkQueryRunner,
  type ClaudeAgentSdkBindings,
  type ClaudeAgentSdkQueryOpenInput,
  isClaudeInternalFsmonitorArgv,
  layerQueryRunner,
  makeClaudeDescendantPoll,
  makeClaudeJobProbe,
  makeClaudeProcessMarkerReader,
  makeLayerQueryRunner,
  selectMarkedMacOsDescendants,
  spawnClaudeProcessGroup,
} from "./ClaudeAdapter.ts";

const FORK_SESSION_ID = "11111111-1111-4111-8111-111111111111";

const sessionEntry = (uuid: string, parentUuid: string | null, message: unknown) => ({
  type: parentUuid === null ? "user" : "assistant",
  uuid,
  parentUuid,
  sessionId: FORK_SESSION_ID,
  cwd: "/repo",
  isSidechain: false,
  timestamp: "2026-10-01T00:00:00.000Z",
  message,
});

const writeClaudeSession = Effect.fnUntraced(function* (
  configDir: string,
  entries: ReadonlyArray<unknown> = [
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000001", null, { role: "user", content: "hello" }),
    sessionEntry("aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000001", {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
    }),
  ],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectDir = path.join(configDir, "projects", "-repo");
  yield* fileSystem.makeDirectory(projectDir, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(projectDir, `${FORK_SESSION_ID}.jsonl`),
    entries.map((line) => JSON.stringify(line)).join("\n"),
  );
  return projectDir;
});

const makeTestQueryRunner = (sdk: ClaudeAgentSdkBindings = {}) =>
  makeLayerQueryRunner(sdk).pipe(
    Layer.provide(PortScanner.layerTest),
    Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

it.effect("forks a session stored under the instance's own CLAUDE_CONFIG_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-fork-config-",
      });
      const projectDir = yield* writeClaudeSession(configDir);
      const hostConfigDir = (yield* HostProcess.Environment).CLAUDE_CONFIG_DIR;

      const runner = yield* ClaudeAgentSdkQueryRunner.pipe(Effect.provide(makeTestQueryRunner()));
      const forked = yield* runner.forkSession({
        sessionId: FORK_SESSION_ID,
        options: { dir: "/repo" },
        environment: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        threadId: ThreadId.make("thread-fork-config-dir"),
        providerSessionId: ProviderSessionId.make("session-fork-config-dir"),
      });

      assert.notEqual(forked.sessionId, FORK_SESSION_ID);
      const transcript = yield* fileSystem.readFileString(
        path.join(projectDir, `${forked.sessionId}.jsonl`),
      );
      assert.include(transcript, '"content":"hello"');
      assert.include(transcript, '"text":"hi"');
      const inheritedHead = transcript
        .trim()
        .split("\n")
        .findLast((line) => line.includes('"type":"assistant"'))
        ?.match(/"uuid"\s*:\s*"([^"]+)"/)?.[1];
      assert.isString(inheritedHead);
      assert.equal(forked.headMessageId, inheritedHead);
      assert.equal((yield* HostProcess.Environment).CLAUDE_CONFIG_DIR, hostConfigDir);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("finds a subagent's launch call under the instance's own CLAUDE_CONFIG_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-subagent-config-",
      });
      const subagentsDir = path.join(
        yield* writeClaudeSession(configDir),
        FORK_SESSION_ID,
        "subagents",
      );
      yield* fileSystem.makeDirectory(subagentsDir, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(subagentsDir, "agent-a1.jsonl"),
        JSON.stringify({
          ...sessionEntry("bbbbbbbb-0000-4000-8000-000000000001", null, {
            role: "user",
            content: "launch brief",
          }),
          isSidechain: true,
          agentId: "a1",
        }),
      );
      // Current CLIs record the launch call only in this sidecar, not in the transcript.
      yield* fileSystem.writeFileString(
        path.join(subagentsDir, "agent-a1.meta.json"),
        JSON.stringify({ agentType: "general-purpose", toolUseId: "toolu_launch" }),
      );

      const runner = yield* ClaudeAgentSdkQueryRunner.pipe(Effect.provide(makeTestQueryRunner()));
      const toolUseId = yield* runner.subagentLaunchToolUseId({
        sessionId: FORK_SESSION_ID,
        agentId: "a1",
        dir: "/repo",
        environment: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        threadId: ThreadId.make("thread-subagent-config-dir"),
        providerSessionId: ProviderSessionId.make("session-subagent-config-dir"),
      });

      assert.equal(toolUseId, "toolu_launch");
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const realQueryRunner = makeTestQueryRunner();

const resumedMcpQueryInput = {
  threadId: ThreadId.make("thread-restart-registration"),
  providerSessionId: ProviderSessionId.make("session-restart-registration"),
  options: {
    resume: FORK_SESSION_ID,
    model: "claude-sonnet-4-6",
    tools: [],
    permissionMode: "default",
    mcpServers: {
      "t3-code": {
        type: "http",
        url: "http://localhost:3773/mcp",
        headers: { Authorization: "Bearer test-mcp-credential" },
      },
    },
  },
} satisfies ClaudeAgentSdkQueryOpenInput;

it.effect("resumes a session whose history exceeds the status-probe output limit", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-claude-large-history-",
    });
    yield* writeClaudeSession(configDir, [
      sessionEntry("aaaaaaaa-0000-4000-8000-000000000001", null, {
        role: "user",
        content: "x".repeat(9 * 1024 * 1024),
      }),
    ]);
    const queryCalls: Array<Parameters<typeof ClaudeSdk.query>[0]> = [];
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: (input) => {
            queryCalls.push(input);
            return { close: () => {} } as unknown as ClaudeSdk.Query;
          },
        }),
      ),
    );
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const session = yield* runner.open({
      ...resumedMcpQueryInput,
      resume: true,
      options: { ...options, cwd: "/repo", env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } },
    });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    assert.equal(queryCalls.length, 1);
    assert.equal(queryCalls[0]?.options?.resume, FORK_SESSION_ID);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "reopens a stalled MCP registration with every server before delivering the resumed prompt",
  () =>
    Effect.gen(function* () {
      const input = {
        ...resumedMcpQueryInput,
        options: {
          ...resumedMcpQueryInput.options,
          mcpServers: {
            tracker: { type: "http", url: "http://localhost:3900/mcp/" },
            offline: { type: "http", url: "http://10.255.255.1:3900/mcp/" },
            ...resumedMcpQueryInput.options.mcpServers,
          },
        },
      } satisfies ClaudeAgentSdkQueryOpenInput;
      const registrationStarted = Promise.withResolvers<void>();
      const disposalStarted = Promise.withResolvers<void>();
      const finishDisposal = Promise.withResolvers<void>();
      const prompts: AsyncIterable<ClaudeSdk.SDKUserMessage>[] = [];
      const queryCalls: Array<Parameters<typeof ClaudeSdk.query>[0]> = [];
      let firstCloseCalls = 0;
      let secondCloseCalls = 0;
      const secondRegistrationCalls: Array<Record<string, ClaudeSdk.McpServerConfig>> = [];
      const firstRegistration = () => {
        registrationStarted.resolve();
        return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
      };
      const secondRegistration = async (servers: Record<string, ClaudeSdk.McpServerConfig>) => {
        secondRegistrationCalls.push(servers);
        return {
          added: ["tracker", "offline", "t3-code"],
          removed: [],
          errors: { offline: "connection timed out" },
        };
      };
      const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
        Effect.provide(
          makeTestQueryRunner({
            query: (input) => {
              queryCalls.push(input);
              const { prompt } = input;
              assert.notTypeOf(prompt, "string");
              if (typeof prompt === "string") throw new Error("Expected streaming input");
              prompts.push(prompt);
              return {
                initializationResult: async () => ({}),
                setMcpServers: prompts.length === 1 ? firstRegistration : secondRegistration,
                close: () => {
                  if (prompts.length === 1) firstCloseCalls += 1;
                  else secondCloseCalls += 1;
                },
                [Symbol.asyncDispose]: async () => {
                  firstCloseCalls += 1;
                  disposalStarted.resolve();
                  await finishDisposal.promise;
                },
              } as unknown as ClaudeSdk.Query;
            },
          }),
        ),
      );
      const opening = yield* runner.open(input).pipe(Effect.forkChild);
      yield* Effect.promise(() => registrationStarted.promise);
      yield* TestClock.adjust("90 seconds");
      yield* Effect.promise(() => disposalStarted.promise);
      assert.equal(queryCalls.length, 1);
      finishDisposal.resolve();
      const session = yield* Fiber.join(opening);
      yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));

      assert.equal(firstCloseCalls, 1);
      assert.equal(secondCloseCalls, 0);
      assert.equal(queryCalls.length, 2);
      for (const call of queryCalls) {
        assert.equal(call.options?.resume, FORK_SESSION_ID);
        assert.isUndefined(call.options?.mcpServers);
      }
      assert.deepEqual(secondRegistrationCalls, [input.options.mcpServers]);
      assert.isUndefined(session.unavailableMcpServers);
      const message = {
        type: "user",
        message: { role: "user", content: "Continue where you left off." },
        parent_tool_use_id: null,
        session_id: FORK_SESSION_ID,
      } satisfies ClaudeSdk.SDKUserMessage;
      yield* session.offer(message);
      assert.isTrue((yield* Effect.promise(() => prompts[0]![Symbol.asyncIterator]().next())).done);
      const delivered = yield* Effect.promise(() => prompts[1]![Symbol.asyncIterator]().next());
      assert.deepEqual(delivered.value, message);
      assert.isFalse(delivered.done);
    }),
);

it.effect("drops the user's MCP servers when registration stalls on the retry too", () =>
  Effect.gen(function* () {
    const input = {
      ...resumedMcpQueryInput,
      options: {
        ...resumedMcpQueryInput.options,
        mcpServers: {
          offline: { type: "http", url: "http://10.255.255.1:3900/mcp/" },
          ...resumedMcpQueryInput.options.mcpServers,
        },
      },
    } satisfies ClaudeAgentSdkQueryOpenInput;
    const stalled = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const registrations: Array<Record<string, ClaudeSdk.McpServerConfig>> = [];
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: () => {
            const attempt = registrations.length;
            return {
              initializationResult: async () => ({}),
              setMcpServers: (servers: Record<string, ClaudeSdk.McpServerConfig>) => {
                registrations.push(servers);
                if (attempt === 2) {
                  return Promise.resolve({ added: ["t3-code"], removed: [], errors: {} });
                }
                stalled[attempt]!.resolve();
                return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
              },
              close: () => {},
              [Symbol.asyncDispose]: async () => {},
            } as unknown as ClaudeSdk.Query;
          },
        }),
      ),
    );
    const opening = yield* runner.open(input).pipe(Effect.forkChild);
    for (const attempt of stalled) {
      yield* Effect.promise(() => attempt.promise);
      yield* TestClock.adjust("90 seconds");
    }
    const session = yield* Fiber.join(opening);
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));

    assert.deepEqual(registrations, [
      input.options.mcpServers,
      input.options.mcpServers,
      resumedMcpQueryInput.options.mcpServers,
    ]);
    assert.deepEqual(session.unavailableMcpServers, ["offline"]);
  }),
);

it.effect.each([
  { case: "a readable rule list", errors: undefined, readable: true },
  { case: "a settings file Claude skipped", errors: [{ file: "settings.json" }], readable: false },
])("reads Claude's permission rules only when no settings file was skipped: $case", (testCase) =>
  Effect.gen(function* () {
    const rules = [{ behavior: "deny" as const, rule: "mcp__probe__redeploy" }];
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: () =>
            ({
              close: () => {},
              request: async () => ({
                response:
                  "response" in testCase
                    ? testCase.response
                    : { state: { rules, errors: testCase.errors } },
              }),
            }) as unknown as ClaudeSdk.Query,
        }),
      ),
    );
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const session = yield* runner.open({ ...resumedMcpQueryInput, options });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    const exit = yield* Effect.exit(session.listPermissionRules);
    if (testCase.readable) assert.deepEqual(exit, Exit.succeed(rules));
    else assert.isTrue(Exit.isFailure(exit));
  }),
);

it.effect("starts the next CLI of a session once the closed one has exited", () =>
  Effect.gen(function* () {
    const clis: Array<NodeEvents.EventEmitter & { pid: number | undefined }> = [];
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: ({ options }) => {
            const { signal } = new AbortController();
            options!.spawnClaudeCodeProcess!({ command: "claude", args: [], env: {}, signal });
            const init = { type: "system", subtype: "init", session_id: "cleared" };
            const answer = Promise.withResolvers<void>();
            answer.promise.catch(() => {});
            if (clis.length === 1) answer.reject(new Error("The first CLI rejects a Stop."));
            return {
              next: async () => ({ done: false, value: init }),
              interrupt: () => answer.promise,
              // The SDK rejects the interrupts that wait, and every later one.
              close: () => answer.reject(new Error("Query closed before response received")),
            } as unknown as ClaudeSdk.Query;
          },
        }),
      ),
    );
    const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
    const spawnClaudeCodeProcess = () => {
      const pid: number | undefined = Number.MAX_SAFE_INTEGER;
      const cli = Object.assign(new NodeEvents.EventEmitter(), { exitCode: null, pid });
      clis.push(cli);
      return cli as unknown as ClaudeSdk.SpawnedProcess;
    };
    const open = (resume: string) =>
      runner.open({
        ...resumedMcpQueryInput,
        options: { ...options, resume, spawnClaudeCodeProcess },
      });

    const closed = yield* open(FORK_SESSION_ID);
    // After `/clear` it writes the transcript of another session.
    yield* closed.messages.pipe(Stream.take(1), Stream.runDrain);
    // It goes on after a Stop that it rejects, so that Stop does not count.
    yield* Effect.flip(closed.interrupt);
    yield* closed.close;
    const next = yield* Effect.forkChild(open("cleared"));
    clis[0]!.emit("error", new Error("An aborted CLI still runs."));
    yield* TestClock.adjust("9 seconds");
    assert.lengthOf(clis, 1);
    clis[0]!.emit("exit", 0, null);
    const stopped = yield* Fiber.join(next);

    // From here on no CLI answers or exits. After a forced Stop the next one starts at once,
    // both while the Stop still waits and after a second Stop.
    const stop = yield* Effect.forkChild(Effect.flip(stopped.interrupt), {
      startImmediately: true,
    });
    yield* stopped.close;
    yield* Fiber.join(stop);
    yield* stopped.close;
    const stoppedTwice = yield* open("cleared");
    const firstStop = yield* stoppedTwice.interrupt.pipe(
      Effect.timeoutOption("10 seconds"),
      Effect.forkChild,
    );
    yield* TestClock.adjust("10 seconds");
    yield* Fiber.join(firstStop);
    yield* stoppedTwice.close;
    yield* Effect.flip(stoppedTwice.interrupt);
    yield* stoppedTwice.close;
    const hanging = yield* open("cleared");

    yield* hanging.close;
    const late = yield* Effect.forkChild(open("cleared"));
    yield* TestClock.adjust("10 seconds");
    yield* Fiber.join(late);
    // One wait is enough, for example when the open is retried or it is closed again.
    yield* hanging.close;
    const failed = yield* open("cleared");

    clis[5]!.pid = undefined;
    clis[5]!.emit("error", new Error("A CLI that never started emits no exit."));
    yield* failed.close;
    yield* open("cleared");
    assert.lengthOf(clis, 7);
  }),
);

it.effect("times out a CLI that never boots", () =>
  Effect.gen(function* () {
    const bootWait = "5 minutes" as const;
    const attempts = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const booted = Promise.withResolvers<void>();
    let queryCallCount = 0;
    const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
      Effect.provide(
        makeTestQueryRunner({
          query: () => {
            queryCallCount += 1;
            const waiting = attempts[queryCallCount - 1]!;
            return {
              initializationResult: () => {
                waiting.resolve();
                return booted.promise;
              },
              // The CLI answers control requests only after it has booted.
              setMcpServers: async () => {
                waiting.resolve();
                await booted.promise;
                return { added: ["t3-code"], removed: [], errors: {} };
              },
              close: () => {},
              [Symbol.asyncDispose]: async () => {},
            } as unknown as ClaudeSdk.Query;
          },
        }),
      ),
    );
    const { resume, ...options } = resumedMcpQueryInput.options;
    const opening = yield* runner
      .open({ ...resumedMcpQueryInput, options: { ...options, sessionId: resume } })
      .pipe(Effect.result, Effect.forkChild);
    yield* Effect.promise(() => attempts[0]!.promise);
    yield* TestClock.adjust(bootWait);
    yield* Effect.promise(() => attempts[1]!.promise);
    yield* TestClock.adjust(bootWait);
    const result = yield* Fiber.join(opening);

    assert.equal(result._tag, "Failure");
    assert.equal(queryCallCount, 2);
    if (result._tag === "Failure")
      assert.equal(
        makeProviderFailure({
          cause: { _tag: "ProviderAdapterTurnStartError", cause: result.failure },
        }).message,
        "Claude timed out while starting up. Retry the turn; if it keeps failing, check Claude and the server logs.",
      );
  }),
);

function fakeClaudeCli(script: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-claude-cli-"));
  const cli = NodePath.join(dir, "claude");
  NodeFS.writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return cli;
}

const openFakeCli = (cli: string, options?: { readonly env?: NodeJS.ProcessEnv }) =>
  Effect.gen(function* () {
    const runner = yield* ClaudeAgentSdkQueryRunner;
    return yield* runner.open({
      threadId: ThreadId.make("thread-fake-cli"),
      providerSessionId: ProviderSessionId.make("session-fake-cli"),
      options: {
        sessionId: "native-session-fake-cli",
        model: "claude-sonnet-4-6",
        tools: [],
        permissionMode: "default",
        pathToClaudeCodeExecutable: cli,
        ...(options?.env === undefined ? {} : { env: options.env }),
      },
    });
  });

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Claude CLI process", () => {
  const scopes = HostProcess.Platform.defaultValue() === "linux" ? [false, true] : [false];
  it.effect.each(scopes)("stops detached MCP helpers (scope missing: %s)", (missingScope) =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli("cat >/dev/null");
      const dir = NodePath.dirname(cli);
      const fifo = NodePath.join(dir, "alive");
      NodeChildProcess.execFileSync("mkfifo", [fifo]);
      const alive = NodeFS.createReadStream(fifo);
      const started = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const stopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const threadId = ThreadId.make("thread-helper");
      const config = ServerConfig.layerTest(dir, dir);
      const gateway = yield* Gateway.McpGateway.pipe(
        Effect.provide(
          Gateway.layer.pipe(
            Layer.provide(McpClientOAuth.layer),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(config),
            Layer.provide(FetchHttpClient.layer),
          ),
        ),
      );
      const instance = ProviderInstanceId.make("claude");
      const endpoint = "http://localhost/mcp";
      const authorizationHeader = "Bearer test-token";
      yield* gateway.route({
        enabled: true,
        threadId,
        credentialId: "credential",
        providerInstanceId: instance,
        endpoint,
        authorizationHeader,
        tools: { servers: [], disabledSkills: [], fingerprint: "test" },
      });
      const routes = yield* gateway.stdio(threadId, "credential");
      assert.isDefined(routes);
      const env = { HOME: dir, PATH: (yield* HostProcess.Environment).PATH };
      const runner = yield* ClaudeAgentSdkQueryRunner.pipe(
        Effect.provide(
          makeTestQueryRunner({
            query: ({ options }) => {
              const child = options!.spawnClaudeCodeProcess!({
                command: cli,
                args: [],
                cwd: dir,
                env,
                signal: new AbortController().signal,
              });
              return {
                initializationResult: async () => ({}),
                setMcpServers: async () => ({ errors: {} }),
                close: () => child.stdin.end(),
              } as unknown as ClaudeSdk.Query;
            },
          }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(Gateway.McpGateway, gateway),
                // A login session can start Claude in a scope without being able to join it.
                Layer.succeed(AgentScope, {
                  ...AgentScope.defaultValue(),
                  wrap: ({ command, args }) =>
                    Effect.succeed({
                      command,
                      args,
                      unit: missingScope ? "t3code-missing.scope" : undefined,
                    }),
                }),
                ServerSettingsService.layerTest(),
                config,
              ),
            ),
          ),
        ),
      );
      const command = "/bin/sh";
      const args = [
        "-c",
        `read -r line
        perl -e 'setpgrp(0,0); exec @ARGV' sh -c 'sleep 600 > alive & echo $! > pid'
        echo '{"id":1,"result":{"capabilities":{}}}'
        cat >/dev/null`,
      ];
      const session = yield* runner.open({
        threadId,
        providerSessionId: ProviderSessionId.make("session-helper"),
        mcpSession: {
          threadId,
          environmentId: EnvironmentId.make("env"),
          providerInstanceId: instance,
          providerSessionId: "credential",
          endpoint,
          authorizationHeader,
          browserToolsAvailable: false,
          tools: {
            servers: [{ name: "files", transport: { type: "stdio", command, args, env: [] } }],
            disabledSkills: [],
            fingerprint: "test",
          },
        },
        options: {
          cwd: dir,
          pathToClaudeCodeExecutable: cli,
          env,
          sessionId: "test",
          model: "test",
          tools: [],
          permissionMode: "default",
          mcpServers: { files: { command, args } },
        },
      });
      const [route] = routes.values();
      assert.isDefined(route);
      yield* route.handle("POST", undefined, Buffer.from('{"method":"initialize","id":1}'));
      yield* Effect.promise(() => started);
      yield* session.close;
      assert.isDefined(session.exited);
      yield* session.exited;
      yield* TestClock.adjust("2 seconds");
      yield* Effect.promise(() => stopped);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // The leftover child holds a FIFO open; its death produces EOF without polling.
  it.effect("stops what the CLI left running when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          'sleep 600 > "$dir/alive" &',
          'echo $! > "$dir/leftover.pid"',
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const stopped = yield* Deferred.make<string>();
      const session = yield* openFakeCli(cli).pipe(
        Effect.provide(
          realQueryRunner.pipe(
            Layer.provide(
              Layer.succeed(AgentScope, {
                ...AgentScope.defaultValue(),
                wrap: ({ command, args }) =>
                  Effect.succeed({ command, args, unit: "t3code-claude-test.scope" }),
                stop: (unit) => Deferred.succeed(stopped, unit).pipe(Effect.asVoid),
              }),
            ),
          ),
        ),
      );
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
      assert.strictEqual(yield* Deferred.await(stopped), "t3code-claude-test.scope");
    }),
  );

  it.effect("reports a CLI's SIGKILL to its scope, but not the one that closes the session", () =>
    Effect.gen(function* () {
      const open = Effect.fnUntraced(function* (script: string) {
        const cli = fakeClaudeCli(script);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
        );
        const stopped = yield* Deferred.make<boolean | undefined>();
        const session = yield* openFakeCli(cli).pipe(
          Effect.provide(
            realQueryRunner.pipe(
              Layer.provide(
                Layer.succeed(AgentScope, {
                  ...AgentScope.defaultValue(),
                  wrap: ({ command, args }) =>
                    Effect.succeed({ command, args, unit: "t3code-claude.scope" }),
                  stop: (_unit, options) =>
                    Deferred.succeed(stopped, options?.sigkill).pipe(Effect.asVoid),
                }),
              ),
            ),
          ),
        );
        return { session, stopped: Deferred.await(stopped) };
      });

      const killed = yield* open("kill -KILL $$");
      assert.strictEqual(yield* killed.stopped, true);

      const closed = yield* open("trap 'kill -KILL $$' TERM\ncat > /dev/null");
      yield* closed.session.close;
      assert.strictEqual(yield* closed.stopped, false);
    }),
  );

  // The default AgentScope is what macOS gets: no systemd scope to catch a job outside the CLI's group.
  it.effect("stops a job the CLI started in its own process group when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `perl -e 'setpgrp(0, 0); exec @ARGV' sleep 600 > "$dir/alive" &`,
          'echo $! > "$dir/leftover.pid"',
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const session = yield* openFakeCli(cli).pipe(Effect.provide(realQueryRunner));
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
    }),
  );

  // A Bash call's shell leads its own group and exits at once, so its `nohup … &` job is
  // re-parented, in the dead shell's group, before a poll records it.
  it.effect("stops a job the CLI detached before a poll saw it when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `perl -e 'setpgrp(0, 0); exec @ARGV' sh -c 'sleep 600 > "$1/alive" & echo $! > "$1/leftover.pid"' sh "$dir"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const session = yield* openFakeCli(cli).pipe(Effect.provide(realQueryRunner));
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
    }),
  );

  // regression: #3394 the task list never holds a `nohup … &` job, so an idle release killed it.
  // The plain `sleep` stays in the CLI's group, as a stdio MCP server does, and must not count.
  it.effect("reports a job the CLI detached as ending with it until the job exits", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          "sleep 600 > /dev/null 2>&1 &",
          `perl -e 'setpgrp(0, 0); exec @ARGV' sh -c '"$1/job" "$1" &' sh "$dir"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      // Node, because macOS hides the launch environment of its own binaries, sh and sleep among
      // them. Node opens the FIFO itself, so the job is readable once the test sees it open.
      NodeFS.writeFileSync(
        NodePath.join(dir, "job.mjs"),
        [
          'import * as NodeFS from "node:fs";',
          "const dir = process.argv[2];",
          'NodeFS.writeFileSync(dir + "/leftover.pid", String(process.pid));',
          'NodeFS.openSync(dir + "/alive", "w");',
          "setInterval(() => {}, 600_000);",
        ].join("\n"),
      );
      NodeFS.writeFileSync(
        NodePath.join(dir, "job"),
        `#!/bin/sh\nexec "${process.execPath}" "$1/job.mjs" "$1"\n`,
        { mode: 0o755 },
      );
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      const leftoverPid = () =>
        Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(leftoverPid());
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const session = yield* openFakeCli(cli).pipe(Effect.provide(realQueryRunner));
      yield* Effect.promise(() => leftoverStarted);
      assert.isTrue(yield* session.hasJobsEndingWithProcess!);

      process.kill(leftoverPid(), "SIGKILL");
      yield* Effect.promise(() => leftoverStopped);
      assert.isFalse(yield* session.hasJobsEndingWithProcess!);
      yield* session.close;
    }),
  );

  const processRow = (pid: number, ppid: number, startedSecond: number) => ({
    pid,
    ppid,
    pgid: pid,
    startTimeSeconds: startedSecond,
  });

  describe("makeClaudeJobProbe", () => {
    const helper = processRow(1500, 1, 5);
    const candidates = {
      tracked: [] as ReadonlyArray<ReturnType<typeof processRow>>,
      startedSince: [helper],
    };

    it.effect("counts a failed read as a job and reads the same process again", () =>
      Effect.gen(function* () {
        let table: typeof candidates | undefined;
        let markerReadable = false;
        const asked: Array<ReadonlyArray<number>> = [];
        const probe = makeClaudeJobProbe({
          candidates: Effect.sync(() => table),
          selectMarked: (_rows, pids) => {
            asked.push(pids);
            return markerReadable ? Effect.succeed([]) : Effect.fail("ps timed out");
          },
          isAnyRunning: () => Effect.succeed(true),
        });
        assert.isTrue(yield* probe, "the process table could not be read");
        table = candidates;
        assert.isTrue(yield* probe, "the launch environments could not be read");
        markerReadable = true;
        assert.isFalse(yield* probe);
        assert.isFalse(yield* probe);
        assert.deepStrictEqual(asked, [[1500], [1500]], "a settled process is not read again");
      }),
    );

    it.effect(
      "remembers a job until it stops running, and not for a process that took its pid",
      () =>
        Effect.gen(function* () {
          let rows = [helper];
          let running = true;
          let marked: ReadonlyArray<typeof helper> = [helper];
          const probe = makeClaudeJobProbe({
            candidates: Effect.sync(() => ({ tracked: [], startedSince: rows })),
            selectMarked: () => Effect.succeed(marked),
            isAnyRunning: () => Effect.succeed(running),
          });
          assert.isTrue(yield* probe);
          marked = [];
          assert.isTrue(yield* probe, "its launch environment is read only once");
          running = false;
          assert.isFalse(yield* probe, "a zombie is no job");
          running = true;
          rows = [processRow(1500, 1, 9)];
          assert.isFalse(yield* probe);
        }),
    );

    it.effect("judges a process that joins an app the CLI opened by the whole tree", () =>
      Effect.gen(function* () {
        const app = processRow(1400, 1, 4);
        const appHelper = processRow(1401, 1400, 8);
        let rows = [app];
        const probe = makeClaudeJobProbe({
          candidates: Effect.sync(() => ({ tracked: [], startedSince: rows })),
          selectMarked: (all, pids) =>
            selectMarkedMacOsDescendants(
              all,
              pids.map((pid) => `${pid} /Applications/Some.app/x MARK=1`).join("\n"),
              "MARK=1",
              (roots) =>
                Effect.succeed(
                  roots
                    .map((pid) => `${pid} /Applications/Some.app/Contents/MacOS/Some`)
                    .join("\n"),
                ),
            ),
          isAnyRunning: () => Effect.succeed(true),
        });
        assert.isFalse(yield* probe);
        rows = [app, appHelper];
        assert.isFalse(yield* probe);
      }),
    );
  });

  it.effect(
    "stops at exit only what the CLI left running, never a process that took a job's pid",
    () => {
      const orphan = processRow(1300, 1, 1);
      // Unrelated processes take both finished jobs' pids, one in the second its job started.
      const unrelated = [processRow(1100, 1, 2), processRow(1200, 1, 1)];
      const tables = [
        [
          processRow(1000, 10, 0),
          processRow(1001, 1000, 0),
          processRow(1100, 1001, 1),
          processRow(1200, 1001, 1),
          processRow(1300, 1001, 1),
        ],
        [processRow(1000, 10, 0), orphan],
        [processRow(1000, 10, 0), ...unrelated, orphan],
        [...unrelated, orphan],
      ];
      const tracker = makeClaudeDescendantPoll(Effect.sync(() => tables.shift() ?? [])).track(1000);
      return Effect.gen(function* () {
        yield* tracker.refresh;
        yield* tracker.refresh;
        yield* tracker.refresh;
        assert.deepStrictEqual(
          (yield* tracker.leftovers).tracked.map((row) => row.pid),
          [1300],
        );
      });
    },
  );

  // regression: #3394 a stdio MCP server runs beside the CLI with its marker for as long as the CLI
  // does. Counting it as a job would keep every idle session open.
  it.effect("does not count the gateway's own commands or their children as jobs", () => {
    const tracker = makeClaudeDescendantPoll(
      Effect.succeed([
        processRow(1000, 10, 0),
        processRow(1100, 1000, 1),
        processRow(1200, 10, 1),
        processRow(1300, 1200, 2),
        processRow(1400, 1, 2),
      ]),
    ).track(1000);
    tracker.commands.add(1200);
    return Effect.gen(function* () {
      const jobs = yield* tracker.jobs;
      assert.deepStrictEqual(
        jobs?.tracked.map((row) => row.pid),
        [1100],
      );
      assert.deepStrictEqual(
        jobs?.startedSince.map((row) => row.pid),
        [1400],
      );
    });
  });

  it.effect("reads the process table once per poll for every working CLI", () => {
    let reads = 0;
    const descendantPoll = makeClaudeDescendantPoll(
      Effect.sync(() => {
        reads++;
        return [
          processRow(1000, 10, 0),
          processRow(1100, 1000, 1),
          processRow(1200, 10, 1),
          processRow(1300, 1200, 2),
          processRow(2000, 10, 0),
          processRow(2100, 2000, 1),
        ];
      }),
    );
    const first = descendantPoll.track(1000);
    first.commands.add(1200);
    const second = descendantPoll.track(2000);
    return Effect.gen(function* () {
      first.work();
      second.work();
      yield* descendantPoll.poll;
      assert.strictEqual(reads, 1);
      assert.deepStrictEqual(
        [...first.tracked.values()].map((row) => row.pid),
        [1300, 1100],
      );
      assert.deepStrictEqual(
        [...second.tracked.values()].map((row) => row.pid),
        [2100],
      );
      yield* first.leftovers;
      assert.isTrue(descendantPoll.hasLive());
      // A settled turn reads the table once more, then idles out of polls.
      yield* second.settle;
      assert.strictEqual(reads, 3);
      assert.isFalse(descendantPoll.hasLive());
      yield* descendantPoll.poll;
      assert.strictEqual(reads, 3);
    });
  });

  it.effect(
    "coalesces concurrent jobs probes across idle CLIs while staying linearizable for late detached jobs and newly spawned CLIs",
    () =>
      Effect.gen(function* () {
        let reads = 0;
        let tableGate: {
          readonly started: Deferred.Deferred<void>;
          readonly release: Deferred.Deferred<void>;
        } | null = null;
        let lateSpawned = false;
        const descendantPoll = makeClaudeDescendantPoll(
          Effect.gen(function* () {
            reads += 1;
            const gate = tableGate;
            const snapshot = lateSpawned
              ? [
                  processRow(1000, 10, 0),
                  processRow(1100, 1000, 1),
                  processRow(2000, 10, 0),
                  processRow(3000, 10, 2),
                  processRow(3500, 1, 3),
                  // PID 4000 is now the newly spawned CLI #4 (different startTimeSeconds from the
                  // old unrelated process that occupied PID 4000 during Read #1), plus its job 4500.
                  processRow(4000, 10, 10),
                  processRow(4500, 1, 11),
                ]
              : [
                  processRow(1000, 10, 0),
                  processRow(1100, 1000, 1),
                  processRow(2000, 10, 0),
                  processRow(3000, 10, 2),
                  processRow(3500, 1, 3),
                  // Unrelated older process reusing PID 4000 before CLI #4 was born.
                  processRow(4000, 10, 1),
                  processRow(4001, 4000, 1),
                ];
            if (gate !== null) {
              yield* Deferred.succeed(gate.started, undefined);
              yield* Deferred.await(gate.release);
            }
            return snapshot;
          }),
        );
        const first = descendantPoll.track(1000);
        const second = descendantPoll.track(2000);
        const third = descendantPoll.track(3000);

        // Part A: same-batch concurrent jobs() calls coalesce into 1 single process-table read.
        const [j1, j2, j3] = yield* Effect.all([first.jobs, second.jobs, third.jobs], {
          concurrency: "unbounded",
        });
        assert.strictEqual(reads, 1);
        assert.deepStrictEqual(
          j1?.tracked.map((row) => row.pid),
          [1100],
        );
        assert.deepStrictEqual(
          j2?.tracked.map((row) => row.pid),
          [],
        );
        assert.deepStrictEqual(
          j3?.startedSince.map((row) => row.pid),
          [3500],
        );

        // Part B: linearizability & pre-birth PID safety — while Read #2 is already in flight
        // with an older snapshot where PID 4000 belonged to an unrelated process, CLI #4 spawns on
        // PID 4000 with detached job 4500 and calls jobs() alongside CLI #2. Both late callers
        // coalesce into ONE post-arrival Read #3 and see job 4500 without pre-birth poisoning.
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        tableGate = { started, release };

        const inFlight = yield* first.jobs.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(started);

        lateSpawned = true;
        tableGate = null;
        const fourth = descendantPoll.track(4000);
        const lateFour = yield* fourth.jobs.pipe(Effect.forkChild({ startImmediately: true }));
        const lateTwo = yield* second.jobs.pipe(Effect.forkChild({ startImmediately: true }));

        yield* Deferred.succeed(release, undefined);

        yield* Fiber.join(inFlight);
        const j4 = yield* Fiber.join(lateFour);
        const j2Late = yield* Fiber.join(lateTwo);
        assert.strictEqual(reads, 3);
        assert.deepStrictEqual(
          j4?.tracked.map((row) => row.pid),
          [],
          "CLI #4 must not inherit descendants of the older process that previously held PID 4000",
        );
        assert.deepStrictEqual(
          j4?.startedSince.map((row) => row.pid),
          [4500],
        );
        assert.isDefined(j2Late);
      }),
  );

  describe("makeClaudeProcessMarkerReader", () => {
    const psRunOutput = (stdout: string, code: number) => ({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });

    it.effect(
      "caches exited macOS PIDs (including ps -A itself), validates startTimeMicros, and fails safe on unexpected ps exit codes",
      () =>
        Effect.gen(function* () {
          let psCalls = 0;
          let exitCode = 0;
          let psStdout =
            "  5001 /usr/local/bin/node job.js T3CODE_CLAUDE_CLI=cli-1\n  5002 /usr/bin/other PATH=/usr/bin\n";
          const reader = makeClaudeProcessMarkerReader({
            platform: "darwin",
            readProcEnviron: () => Effect.succeed(""),
            runMacPsEnv: () =>
              Effect.sync(() => {
                psCalls += 1;
                return psRunOutput(psStdout, exitCode);
              }),
          });
          const rows = [
            { pid: 5001, ppid: 1, pgid: 5001, startTimeSeconds: 100, startTimeMicros: 100_000_001 },
            { pid: 5002, ppid: 1, pgid: 5002, startTimeSeconds: 100, startTimeMicros: 100_000_002 },
            // Dead PID (e.g. `ps -A` itself) absent from `ps -E` stdout.
            { pid: 5003, ppid: 1, pgid: 5003, startTimeSeconds: 100, startTimeMicros: 100_000_003 },
          ];
          const pids = rows.map((row) => row.pid);
          const executables = () => Effect.succeed("5001 /usr/local/bin/node\n");

          // 3 concurrent CLIs probe the same batch including exited PID 5003 -> only ONE `ps -E`.
          const [m1, m2, m3] = yield* Effect.all(
            [
              reader.readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-1", executables),
              reader.readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-2", executables),
              reader.readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-3", executables),
            ],
            { concurrency: "unbounded" },
          );
          assert.strictEqual(psCalls, 1);
          assert.deepStrictEqual(
            m1.map((r) => r.pid),
            [5001],
          );
          assert.deepStrictEqual(m2, []);
          assert.deepStrictEqual(m3, []);

          // All-exited batch where BSD `ps -p` exits 1 with empty stdout is also cached once.
          const allDeadRows = [
            { pid: 5099, ppid: 1, pgid: 5099, startTimeSeconds: 101, startTimeMicros: 101_000_000 },
          ];
          exitCode = 1;
          psStdout = "";
          assert.deepStrictEqual(
            yield* reader.readMarked(allDeadRows, [5099], "T3CODE_CLAUDE_CLI=cli-1", executables),
            [],
          );
          assert.deepStrictEqual(
            yield* reader.readMarked(allDeadRows, [5099], "T3CODE_CLAUDE_CLI=cli-2", executables),
            [],
          );
          assert.strictEqual(psCalls, 2);

          // Unexpected exit status (neither 0 nor 1) fails without poisoning the cache.
          const reusedSameSecond = [
            { pid: 5001, ppid: 1, pgid: 5001, startTimeSeconds: 100, startTimeMicros: 100_000_999 },
          ];
          exitCode = 2;
          psStdout = "";
          const failed = yield* reader
            .readMarked(reusedSameSecond, [5001], "T3CODE_CLAUDE_CLI=cli-2", executables)
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failed));
          assert.strictEqual(psCalls, 3);

          // Next read with exit 0 succeeds and notices the new process (different startTimeMicros).
          exitCode = 0;
          psStdout = "  5001 /usr/local/bin/node new.js T3CODE_CLAUDE_CLI=cli-2\n";
          const matchedAfterRetry = yield* reader.readMarked(
            reusedSameSecond,
            [5001],
            "T3CODE_CLAUDE_CLI=cli-2",
            executables,
          );
          assert.strictEqual(psCalls, 4);
          assert.deepStrictEqual(
            matchedAfterRetry.map((r) => r.pid),
            [5001],
          );

          // prune() evicts dead PIDs not present in the latest process table.
          reader.prune(reusedSameSecond);
          assert.deepStrictEqual(
            yield* reader.readMarked(allDeadRows, [5099], "T3CODE_CLAUDE_CLI=cli-1", executables),
            [],
          );
          assert.strictEqual(psCalls, 5);
        }),
    );

    it.effect(
      "excludes T3CODE_DETACHED_JOB=1 processes and their subtrees in readMarked and filterNotDetached on macOS and Linux",
      () =>
        Effect.gen(function* () {
          const rows = [
            processRow(7100, 1, 10), // unmarked detached job
            processRow(7200, 1, 10), // opted-out T3CODE_DETACHED_JOB=1 job
            processRow(7201, 7200, 10), // descendant of opted-out job (cleared T3CODE_DETACHED_JOB)
          ];
          const pids = rows.map((r) => r.pid);
          const executables = () =>
            Effect.succeed(
              "7100 /usr/local/bin/node\n7200 /usr/local/bin/node\n7201 /usr/local/bin/node\n",
            );

          const macReader = makeClaudeProcessMarkerReader({
            platform: "darwin",
            readProcEnviron: () => Effect.succeed(""),
            runMacPsEnv: () =>
              Effect.succeed(
                psRunOutput(
                  [
                    "  7100 /usr/local/bin/node a.js T3CODE_CLAUDE_CLI=cli-1",
                    "  7200 /usr/local/bin/node b.js T3CODE_CLAUDE_CLI=cli-1 T3CODE_DETACHED_JOB=1",
                    "  7201 /usr/local/bin/node c.js T3CODE_CLAUDE_CLI=cli-1",
                  ].join("\n"),
                  0,
                ),
              ),
          });
          assert.deepStrictEqual(
            (yield* macReader.readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-1", executables)).map(
              (r) => r.pid,
            ),
            [7100],
          );
          assert.deepStrictEqual(
            (yield* macReader.filterNotDetached(rows)).map((r) => r.pid),
            [7100],
          );

          const linuxEnvs = new Map<number, string>([
            [7100, "PATH=/usr/bin\0T3CODE_CLAUDE_CLI=cli-1\0"],
            [7200, "PATH=/usr/bin\0T3CODE_CLAUDE_CLI=cli-1\0T3CODE_DETACHED_JOB=1\0"],
            [7201, "PATH=/usr/bin\0T3CODE_CLAUDE_CLI=cli-1\0"],
          ]);
          const linuxReader = makeClaudeProcessMarkerReader({
            platform: "linux",
            readProcEnviron: (pid) => Effect.succeed(linuxEnvs.get(pid) ?? ""),
            runMacPsEnv: () => Effect.succeed(psRunOutput("", 0)),
          });
          assert.deepStrictEqual(
            (yield* linuxReader.readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-1", executables)).map(
              (r) => r.pid,
            ),
            [7100],
          );
          assert.deepStrictEqual(
            (yield* linuxReader.filterNotDetached(rows)).map((r) => r.pid),
            [7100],
          );

          // makeClaudeJobProbe honors filterTracked so opted-out tracked jobs do not pin idle CLIs.
          const probe = makeClaudeJobProbe({
            candidates: Effect.succeed({ tracked: [rows[1]!, rows[2]!], startedSince: [] }),
            filterTracked: (tracked) => macReader.filterNotDetached(tracked),
            selectMarked: () => Effect.succeed([]),
            isAnyRunning: () => Effect.succeed(true),
          });
          assert.isFalse(yield* probe);
        }),
    );

    it.effect(
      "fails safe on macOS ps -E errors and Linux transient /proc errors while treating Linux ESRCH as permanent",
      () =>
        Effect.gen(function* () {
          // macOS: unexpected `ps -E` exit status fails filterNotDetached so callers fail safe.
          const failingMacReader = makeClaudeProcessMarkerReader({
            platform: "darwin",
            readProcEnviron: () => Effect.succeed(""),
            runMacPsEnv: () => Effect.succeed(psRunOutput("", 2)),
          });
          const macRows = [processRow(7300, 1, 10)];
          assert.isTrue(
            Exit.isFailure(
              yield* failingMacReader
                .filterNotDetached(macRows, { ignoreReadErrors: true })
                .pipe(Effect.exit),
            ),
          );

          // Linux: transient Busy error spares the unreadable PID and its descendant when
          // `ignoreReadErrors` is true, while ESRCH is cached as permanent empty markers.
          const esrchAttempts = { count: 0 };
          const linuxReader = makeClaudeProcessMarkerReader({
            platform: "linux",
            readProcEnviron: (pid) =>
              Effect.suspend(() => {
                if (pid === 7400) {
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "Busy",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: `/proc/${pid}/environ`,
                    }),
                  );
                }
                if (pid === 7402) {
                  esrchAttempts.count += 1;
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: `/proc/${pid}/environ`,
                      cause: Object.assign(new Error("no such process"), { code: "ESRCH" }),
                    }),
                  );
                }
                return Effect.succeed("PATH=/usr/bin\0T3CODE_CLAUDE_CLI=cli-1\0");
              }),
            runMacPsEnv: () => Effect.succeed(psRunOutput("", 0)),
          });
          const linuxRows = [
            processRow(7400, 1, 10), // transient Busy error -> spared
            processRow(7401, 7400, 10), // child of transiently unreadable parent -> spared
            processRow(7402, 1, 10), // exited mid-read (ESRCH) -> cached as empty, not spared
            processRow(7403, 1, 10), // readable unmarked process -> returned
          ];
          const safeToStop = yield* linuxReader.filterNotDetached(linuxRows, {
            ignoreReadErrors: true,
          });
          assert.deepStrictEqual(
            safeToStop.map((r) => r.pid),
            [7402, 7403],
          );
          // Second read reuses cached ESRCH outcome without re-reading /proc/7402/environ.
          yield* linuxReader.filterNotDetached([linuxRows[2]!]);
          assert.strictEqual(esrchAttempts.count, 1);
        }),
    );

    it.effect(
      "does not poison Linux marker cache on transient /proc errors while caching NotFound and PermissionDenied",
      () =>
        Effect.gen(function* () {
          const readAttempts = new Map<number, number>();
          let failTransient = true;
          const reader = makeClaudeProcessMarkerReader({
            platform: "linux",
            readProcEnviron: (pid) =>
              Effect.suspend(() => {
                readAttempts.set(pid, (readAttempts.get(pid) ?? 0) + 1);
                if (pid === 6001) {
                  return failTransient
                    ? Effect.fail(
                        PlatformError.systemError({
                          _tag: "Busy",
                          module: "FileSystem",
                          method: "readFileString",
                          pathOrDescriptor: `/proc/${pid}/environ`,
                        }),
                      )
                    : Effect.succeed("PATH=/usr/bin\0T3CODE_CLAUDE_CLI=cli-1\0");
                }
                if (pid === 6002) {
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "NotFound",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: `/proc/${pid}/environ`,
                    }),
                  );
                }
                if (pid === 6003) {
                  return Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: `/proc/${pid}/environ`,
                    }),
                  );
                }
                return Effect.succeed("T3CODE_CLAUDE_CLI=cli-1\0");
              }),
            runMacPsEnv: () => Effect.succeed(psRunOutput("", 0)),
          });
          const rows = [
            processRow(6001, 1, 10),
            processRow(6002, 1, 10),
            processRow(6003, 1, 10),
            processRow(6004, 1, 10),
          ];
          const pids = rows.map((r) => r.pid);
          const executables = () => Effect.succeed("");

          // First read fails due to transient error on 6001 (so hasJobs fails safe),
          // while permanently caching 6002 (NotFound), 6003 (PermissionDenied), and 6004.
          const firstExit = yield* reader
            .readMarked(rows, pids, "T3CODE_CLAUDE_CLI=cli-1", executables)
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(firstExit));

          // `ignoreReadErrors` (used by stop/orphan-reaping) still returns readable marked jobs
          // without poisoning 6001.
          const stopMatches = yield* reader.readMarked(
            rows,
            pids,
            "T3CODE_CLAUDE_CLI=cli-1",
            executables,
            { ignoreReadErrors: true },
          );
          assert.deepStrictEqual(
            stopMatches.map((r) => r.pid),
            [6004],
          );

          // Once the transient error clears, 6001 is re-read and detected, while 6002/6003/6004 are cached.
          failTransient = false;
          const recovered = yield* reader.readMarked(
            rows,
            pids,
            "T3CODE_CLAUDE_CLI=cli-1",
            executables,
          );
          assert.deepStrictEqual(
            recovered.map((r) => r.pid),
            [6001, 6004],
          );
          assert.strictEqual(readAttempts.get(6001), 3);
          assert.strictEqual(readAttempts.get(6002), 1);
          assert.strictEqual(readAttempts.get(6003), 1);
          assert.strictEqual(readAttempts.get(6004), 1);
        }),
    );

    // regression: #5249 Claude Code spawns an internal stdin-EOF `git fsmonitor--daemon` wrapper
    // in its own PGID; it must not pin idle sessions while genuine user detached jobs stay pinned.
    it.effect(
      "excludes Claude internal git fsmonitor--daemon wrapper PGIDs from idle job probes on macOS and Linux while preserving real user jobs and stop cleanup",
      () =>
        Effect.gen(function* () {
          const wrapperScript =
            'exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper';
          const gitArgs = [
            "/opt/homebrew/bin/git",
            "-c",
            "protocol.ext.allow=never",
            "-c",
            "core.alternateRefsCommand=f() { git --git-dir=\"$1\" for-each-ref --format='%(objectname)'; }; f",
            "-c",
            "submodule.recurse=false",
            "--literal-pathspecs",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=",
            "-c",
            "core.safecrlf=false",
            "fsmonitor--daemon",
            "run",
          ];
          const fsmonitorShCmd = `/bin/sh -c ${wrapperScript} sh ${gitArgs.join(" ")}`;
          const fsmonitorGitCmd = `${gitArgs.join(" ")} CLAUDECODE=1 T3CODE_CLAUDE_CLI=cli-1`;

          // Guard against false positives on normal git commands or shell scripts mentioning fsmonitor.
          assert.isTrue(
            isClaudeInternalFsmonitorArgv(fsmonitorShCmd.split(/\s+/), { stripPsEnvTail: true }),
          );
          assert.isTrue(
            isClaudeInternalFsmonitorArgv(fsmonitorGitCmd.split(/\s+/), { stripPsEnvTail: true }),
          );
          assert.isFalse(
            isClaudeInternalFsmonitorArgv(
              ["/opt/homebrew/bin/git", "-C", "/repo", "commit", "-m", "fix fsmonitor--daemon run"],
              { stripPsEnvTail: true },
            ),
          );
          assert.isFalse(
            isClaudeInternalFsmonitorArgv(
              ["/opt/homebrew/bin/git", "push", "origin", "main", "NOTE=fsmonitor--daemon", "run"],
              { stripPsEnvTail: true },
            ),
          );
          assert.isFalse(
            isClaudeInternalFsmonitorArgv(["/bin/sh", "-c", "sleep 600"], { stripPsEnvTail: true }),
          );

          // PGID 8100: Claude fsmonitor wrapper + git + stopper + child; 8200/8300: real user jobs;
          // 8400: T3CODE_DETACHED_JOB=1 opted-out daemon.
          const fsmonitorRows = [
            { pid: 8100, ppid: 9000, pgid: 8100, startTimeSeconds: 10 },
            { pid: 8101, ppid: 8100, pgid: 8100, startTimeSeconds: 10 },
            { pid: 8102, ppid: 8100, pgid: 8100, startTimeSeconds: 10 },
            { pid: 8103, ppid: 8101, pgid: 8100, startTimeSeconds: 11 },
          ];
          const userNodeRow = { pid: 8200, ppid: 9000, pgid: 8200, startTimeSeconds: 12 };
          const userGitRow = { pid: 8300, ppid: 9000, pgid: 8300, startTimeSeconds: 12 };
          const detachedOptOutRow = { pid: 8400, ppid: 9000, pgid: 8400, startTimeSeconds: 12 };
          const allRows = [...fsmonitorRows, userNodeRow, userGitRow, detachedOptOutRow];

          // macOS: single `ps -E` call caches markers, detached opt-out, AND internalHelper.
          let macPsCalls = 0;
          const macReader = makeClaudeProcessMarkerReader({
            platform: "darwin",
            readProcEnviron: () => Effect.succeed(""),
            runMacPsEnv: () =>
              Effect.sync(() => {
                macPsCalls += 1;
                return psRunOutput(
                  [
                    `  8100 ${fsmonitorShCmd}`,
                    `  8101 ${fsmonitorGitCmd}`,
                    `  8102 ${fsmonitorShCmd}`,
                    "  8103 /usr/bin/helper T3CODE_CLAUDE_CLI=cli-1",
                    "  8200 /usr/local/bin/node server.js T3CODE_CLAUDE_CLI=cli-1",
                    "  8300 /opt/homebrew/bin/git -C /repo commit -m fix fsmonitor--daemon run T3CODE_CLAUDE_CLI=cli-1",
                    "  8400 /usr/local/bin/node daemon.js T3CODE_CLAUDE_CLI=cli-1 T3CODE_DETACHED_JOB=1",
                  ].join("\n"),
                  0,
                );
              }),
          });

          // Idle probe (`excludeInternalHelpers: true`) ignores fsmonitor PGID + T3CODE_DETACHED_JOB=1,
          // keeping only real user jobs (8200, 8300).
          assert.deepStrictEqual(
            (yield* macReader.filterNotDetached(allRows, { excludeInternalHelpers: true })).map(
              (row) => row.pid,
            ),
            [8200, 8300],
          );
          assert.strictEqual(macPsCalls, 1);

          // `stop` cleanup (`excludeInternalHelpers` omitted) still includes fsmonitor leftovers
          // while sparing T3CODE_DETACHED_JOB=1 (8400), reusing the same cached `ps -E` read.
          assert.deepStrictEqual(
            (yield* macReader.filterNotDetached(allRows)).map((row) => row.pid),
            [8100, 8101, 8102, 8103, 8200, 8300],
          );
          assert.strictEqual(macPsCalls, 1);

          // makeClaudeJobProbe returns false when only fsmonitor + opted-out detached jobs exist,
          // and true as soon as a real user detached job is present.
          const fsmonitorOnlyProbe = makeClaudeJobProbe({
            candidates: Effect.succeed({
              tracked: [...fsmonitorRows, detachedOptOutRow],
              startedSince: [],
            }),
            filterTracked: (rows) =>
              macReader.filterNotDetached(rows, { excludeInternalHelpers: true }),
            selectMarked: (rows, pids) =>
              macReader.readMarked(
                rows,
                pids,
                "T3CODE_CLAUDE_CLI=cli-1",
                () => Effect.succeed(""),
                { excludeInternalHelpers: true },
              ),
            isAnyRunning: () => Effect.succeed(true),
          });
          assert.isFalse(yield* fsmonitorOnlyProbe);

          const withRealJobProbe = makeClaudeJobProbe({
            candidates: Effect.succeed({
              tracked: [...fsmonitorRows, userNodeRow],
              startedSince: [],
            }),
            filterTracked: (rows) =>
              macReader.filterNotDetached(rows, { excludeInternalHelpers: true }),
            selectMarked: () => Effect.succeed([]),
            isAnyRunning: () => Effect.succeed(true),
          });
          assert.isTrue(yield* withRealJobProbe);

          // Linux: NUL-delimited `/proc/<pid>/cmdline` excludes fsmonitor PGID in both
          // filterNotDetached and readMarked while preserving real user detached jobs.
          const linuxEnvs = new Map<number, string>([
            [8100, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8101, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8102, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8103, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8200, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8300, "T3CODE_CLAUDE_CLI=cli-1\0"],
            [8400, "T3CODE_CLAUDE_CLI=cli-1\0T3CODE_DETACHED_JOB=1\0"],
          ]);
          const linuxCmdlines = new Map<number, string>([
            [8100, ["/bin/sh", "-c", wrapperScript, "sh", ...gitArgs].join("\0") + "\0"],
            [8101, gitArgs.join("\0") + "\0"],
            [8102, ["/bin/sh", "-c", wrapperScript, "sh", ...gitArgs].join("\0") + "\0"],
            [8103, "/usr/bin/helper\0"],
            [8200, "/usr/bin/node\0server.js\0"],
            [
              8300,
              ["/usr/bin/git", "-C", "/repo", "commit", "-m", "fix fsmonitor--daemon run"].join(
                "\0",
              ) + "\0",
            ],
            [8400, "/usr/bin/node\0daemon.js\0"],
          ]);
          const linuxReader = makeClaudeProcessMarkerReader({
            platform: "linux",
            readProcEnviron: (pid) => Effect.succeed(linuxEnvs.get(pid) ?? ""),
            readProcCmdline: (pid) => Effect.succeed(linuxCmdlines.get(pid) ?? ""),
            runMacPsEnv: () => Effect.succeed(psRunOutput("", 0)),
          });
          assert.deepStrictEqual(
            (yield* linuxReader.filterNotDetached(allRows, { excludeInternalHelpers: true })).map(
              (row) => row.pid,
            ),
            [8200, 8300],
          );
          assert.deepStrictEqual(
            (yield* linuxReader.readMarked(
              allRows,
              allRows.map((row) => row.pid),
              "T3CODE_CLAUDE_CLI=cli-1",
              () => Effect.succeed(""),
              { excludeInternalHelpers: true },
            )).map((row) => row.pid),
            [8200, 8300],
          );
        }),
    );
  });

  it.effect(
    "spares LaunchServices .app bundles and T3CODE_DETACHED_JOB=1 subtrees while still stopping other marked macOS jobs",
    () =>
      Effect.gen(function* () {
        const marker = "T3CODE_CLAUDE_CLI=cli-test-id";
        const rows = [
          processRow(4728, 1, 10),
          processRow(4729, 4728, 11),
          processRow(5100, 1, 10),
          processRow(5200, 1, 10),
          processRow(5201, 5200, 11),
          processRow(6001, 6000, 10),
          processRow(7000, 1, 10),
        ];
        const psEnvOutput = [
          ` 4728 /Applications/My App.app/Contents/MacOS/My App PATH=/usr/bin ${marker}`,
          ` 4729 /Applications/My App.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper ${marker}`,
          ` 5100 /usr/local/bin/node server.js /Applications/My App.app/Contents/MacOS/My App ${marker}`,
          ` 5200 /usr/local/bin/node deploy.js ${marker} T3CODE_DETACHED_JOB=1`,
          ` 5201 /usr/local/bin/node child.js ${marker}`,
          ` 6001 /Applications/My App.app/Contents/MacOS/My App ${marker}`,
          " 7000 /usr/local/bin/node unrelated.js PATH=/usr/bin",
        ].join("\n");
        const select = (comm: string) =>
          selectMarkedMacOsDescendants(rows, psEnvOutput, marker, () => Effect.succeed(comm));

        const selected = yield* select(
          [
            " 4728 /Applications/My App.app/Contents/MacOS/My App",
            " 5100 /usr/local/bin/node",
          ].join("\n"),
        );
        assert.deepStrictEqual(
          selected.map((row) => row.pid),
          [5100, 6001],
        );
        // An unknown executable spares the launchd root, never a job under a live parent.
        const unknown = yield* select("");
        assert.deepStrictEqual(
          unknown.map((row) => row.pid),
          [6001],
        );
      }),
  );

  const rootRefusal =
    "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons";

  const startupFailure = (stderr: string, result?: object) =>
    Effect.gen(function* () {
      const output = result === undefined ? "" : `${JSON.stringify(result)}\n`;
      const cli = fakeClaudeCli(`printf '%s\\n' '${stderr}' >&2\nprintf '%s' '${output}'\nexit 1`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
      );
      const session = yield* openFakeCli(cli);
      const exit = yield* Stream.runDrain(session.messages).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      return makeProviderFailure({
        cause: Exit.isFailure(exit) ? exit.cause : undefined,
        class: "transport_error",
      });
    });
  const startupFailureMessage = (stderr: string, result?: object) =>
    startupFailure(stderr, result).pipe(Effect.map((failure) => failure.message));

  // Startup stderr can carry paths, tokens, or settings, so only the known
  // refusal reaches the failure the client shows.
  it.effect("keeps other startup stderr out of the turn failure", () =>
    Effect.gen(function* () {
      const surrounded = yield* startupFailureMessage(
        `token=sk-private-123\n${rootRefusal}\nat /home/private/settings.json`,
      );
      assert.include(surrounded, rootRefusal);
      assert.notInclude(surrounded, "sk-private-123");
      assert.notInclude(surrounded, "/home/private");

      const unknown = yield* startupFailureMessage("token=sk-private-123");
      assert.notInclude(unknown, "sk-private-123");
      // The exit status carries no private text and tells the user the CLI itself died.
      assert.include(unknown, "Claude Code process exited with code 1");

      const reported = yield* startupFailureMessage("token=sk-private-123", {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        // What Claude Code 2.1.326 writes.
        errors: [
          'Invalid proxy URL in HTTPS_PROXY: "user:pa ss-private-123@proxy" cannot be parsed',
        ],
        startup_failure_reason: "proxy_invalid",
      });
      assert.include(reported, "HTTPS_PROXY is not a valid proxy URL");
      assert.notInclude(reported, "private-123");

      const missingConversation = yield* startupFailureMessage(
        "No conversation found with session ID: sk-private-123",
      );
      assert.include(missingConversation, "could not find this conversation");
      assert.notInclude(missingConversation, "sk-private-123");
    }).pipe(Effect.provide(realQueryRunner)),
  );

  const quotaRefusal =
    "ccswap run: no account has room under the autoswitch threshold; refusing to launch (--fail-closed).";

  it.effect.each([
    {
      label: "the soonest reset still ahead, beside an account that needs a login",
      stderr: `1: 100%, resets 2026-12-26T09:00:00Z\n2: 100%, resets 2026-12-31T09:00:00Z\n3: 99%, resets 2026-12-28T05:30:00+02:00\n4: re-login needed\n${quotaRefusal}`,
      limited: true,
      resetAt: "2026-12-28T03:30:00.000Z",
    },
    {
      label: "an undated refusal that names the quota last",
      stderr: "claude-wrapper: refusing to start: weekly quota exhausted",
      limited: true,
    },
    {
      label: "accounts that all need a login",
      stderr: `1: re-login needed\n2: no credentials\n${quotaRefusal}`,
      limited: false,
    },
    {
      label: "a limit no launcher refused over",
      stderr: "SessionStart hook: GitHub rate limit exceeded",
      limited: false,
    },
  ])("classifies startup stderr: $label", ({ stderr, limited, resetAt }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-27T12:00:00.000Z"));
      const failure = yield* startupFailure(stderr);
      assert.equal(failure.class, limited ? "usage_limit" : "transport_error");
      assert.equal(failure.resetAt, resetAt);
      assert.notInclude(failure.message, "ccswap");
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // What Claude Code writes when the session store behind --resume is gone.
  it.effect("names a resumed conversation Claude Code cannot find", () =>
    Effect.gen(function* () {
      const missing = "No conversation found with session ID: native-session-fake-cli";
      const result = JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        num_turns: 0,
        duration_ms: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        usage: {},
        modelUsage: {},
        permission_denials: [],
        errors: [missing],
        session_id: "native-session-fake-cli",
        uuid: "00000000-0000-4000-8000-000000000000",
      });
      const cli = fakeClaudeCli(
        `printf '%s\\n' '${result}'\nprintf '%s\\n' '${missing}' >&2\nexit 1`,
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
      );
      const session = yield* openFakeCli(cli);
      const exit = yield* Stream.runDrain(session.messages).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        assert.include(
          makeProviderFailure({ cause: exit.cause, class: "transport_error" }).message,
          "could not find this conversation",
        );
      }
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // The CLI keeps running its turn after its pipes close, so a server that
  // crashed would leave it working next to the session it resumes. One that ignores
  // TERM needs the KILL, which a `sleep` on a hung PATH entry used to hold off forever.
  it.effect("stops the CLI when the server that started it goes away", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        ["trap '' TERM", 'exec /bin/sleep 600 > "$(dirname "$0")/alive"'].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      const shadowSleep = NodePath.join(dir, "bin", "sleep");
      NodeFS.mkdirSync(NodePath.dirname(shadowSleep));
      NodeFS.writeFileSync(shadowSleep, `#!/bin/sh\n: > '${dir}/shadow-slept'\n`, { mode: 0o755 });
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      const child = spawnClaudeProcessGroup({
        command: cli,
        args: [],
        cwd: dir,
        env: { ...process.env, PATH: `${NodePath.dirname(shadowSleep)}:/usr/bin:/bin` },
        // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- This crash fixture closes pipes itself; aborting on test teardown raises an unrelated process error.
        signal: new AbortController().signal,
      }) as NodeChildProcess.ChildProcess;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            signalProcessGroup(child.pid ?? 0, "SIGKILL");
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const turnStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const turnStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();
      yield* Effect.promise(() => turnStarted);

      // A dying server's descriptors close; the kernel would do this for it.
      for (const pipe of child.stdio) pipe?.destroy();
      yield* Effect.promise(() => turnStopped);
      assert.isFalse(NodeFS.existsSync(NodePath.join(dir, "shadow-slept")));
    }),
  );

  // A native cwd makes libuv wait for chdir, which a hung mount stalls with the whole server.
  it.effect("enters the cwd in the child, so a missing one fails the CLI and not the spawn", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli('pwd -P > "$(dirname "$0")/cwd"');
      const dir = NodePath.dirname(cli);
      const workspace = NodePath.join(dir, "work space");
      NodeFS.mkdirSync(workspace);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const exitCode = (cwd: string) =>
        Effect.promise(
          () =>
            new Promise<number | null>((resolve) =>
              spawnClaudeProcessGroup({
                command: cli,
                args: [],
                cwd,
                env: process.env,
                signal: new AbortController().signal,
              }).once("exit", resolve),
            ),
        );
      assert.equal(yield* exitCode(workspace), 0);
      assert.equal(
        NodeFS.readFileSync(NodePath.join(dir, "cwd"), "utf8"),
        `${NodeFS.realpathSync(workspace)}\n`,
      );
      assert.equal(yield* exitCode(NodePath.join(dir, "missing")), 125);
    }),
  );

  it.effect("marks the CLI's jobs with its thread and counts it as an agent until it exits", () => {
    let runningAgents = 0;
    let releaseAgent!: () => void;
    const agentReleased = new Promise<void>((resolve) => (releaseAgent = resolve));
    const runner = layerQueryRunner.pipe(
      Layer.provide(
        Layer.effect(
          PortScanner.PortDiscovery,
          Effect.gen(function* () {
            const base = yield* PortScanner.PortDiscovery;
            return {
              ...base,
              trackAgent: () => {
                runningAgents += 1;
                return () => {
                  runningAgents -= 1;
                  releaseAgent();
                };
              },
            };
          }),
        ).pipe(Layer.provide(PortScanner.layerTest)),
      ),
      Layer.provide(
        Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined }),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `printf '%s %s %s' "$${PortScanner.AGENT_THREAD_ENV}" "$CLAUDE_CODE_TASK_LIST_ID" "\${T3CODE_DETACHED_JOB:-unset}" > "$dir/thread"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "thread")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const threadRead = new Promise<string>((resolve) => {
        let thread = "";
        NodeFS.createReadStream(NodePath.join(dir, "thread"), "utf8")
          .on("data", (chunk) => (thread += chunk))
          .once("end", () => resolve(thread));
      });

      const session = yield* openFakeCli(cli, {
        env: { ...process.env, T3CODE_DETACHED_JOB: "1" },
      });
      assert.equal(
        yield* Effect.promise(() => threadRead),
        "thread-fake-cli thread-fake-cli unset",
      );
      assert.equal(runningAgents, 1);
      yield* session.close;
      yield* Effect.promise(() => agentReleased);
      assert.equal(runningAgents, 0);
    }).pipe(Effect.provide(runner));
  });
});
