// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- Pi extension executes in Node VM and tests host process.env leak resistance.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import { PI_INSTANCE_ID, makeFakePi, makeFakePiAdapter } from "./fakePi.testkit.ts";
import { mcpExtensionScript } from "./mcpBridge.testkit.ts";
import {
  PI_T3_INTERACTION_MODE_COMMAND,
  T3_PI_INTERACTION_MODE_ENV,
} from "./mcpExtensionSource.ts";
import { buildPiRpcLaunch } from "./mcpInjection.ts";

const THREAD_ID = ThreadId.make("thread-carbon4-pi");
const SESSION_ID = ProviderSessionId.make("session-carbon4-pi");
const DEFAULT_POLICY = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: null,
} as const;

type RegisteredPiCommand = {
  readonly description: string;
  readonly handler: (args: string, ctx: unknown) => Promise<void>;
};

type AgentStartHook = (
  event: {
    readonly systemPrompt: string;
    readonly systemPromptOptions?: {
      readonly sections?: Record<string, string> | null;
      readonly forceSystemPrompt?: string;
    };
  },
  ctx: {
    readonly model?: { readonly api: string };
    readonly ui: { readonly notify: (message: string, severity: string) => void };
  },
) =>
  | Promise<{ readonly systemPrompt: string } | undefined>
  | { readonly systemPrompt: string }
  | undefined;

async function loadPiExtensionWithCommands(envOverrides: Record<string, string> = {}) {
  const handlers = new Map<string, AgentStartHook>();
  const commands = new Map<string, RegisteredPiCommand>();
  const activeTools = ["read"];
  await mcpExtensionScript.runInNewContext({
    process: {
      env: {
        T3_MCP_BROWSER_TOOLS: "0",
        T3_MCP_URL: "http://fixture.invalid/mcp",
        T3_MCP_BEARER_TOKEN: "fixture-token",
        T3_PI_MCP_EXTENSION_PATH: "/fixture/pi-t3-extension.ts",
        T3_PI_RUNTIME_MODE: "full-access",
        [T3_PI_INTERACTION_MODE_ENV]: "default",
        ...envOverrides,
      },
    },
    AbortSignal,
    NodeCrypto,
    NodePath,
    Type: { Unsafe: (schema: unknown) => schema },
    fetch: async (_url: string, transport: { readonly body: string }) => {
      const req = JSON.parse(transport.body) as { readonly id: number };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [] } }), {
        headers: { "content-type": "application/json" },
      });
    },
    pi: {
      on: (name: string, handler: AgentStartHook) => handlers.set(name, handler),
      registerCommand: (name: string, cmd: RegisteredPiCommand) => commands.set(name, cmd),
      registerTool: () => {},
      getActiveTools: () => activeTools,
      setActiveTools: () => {},
      getAllTools: () => [],
    },
  });
  return { handlers, commands };
}

describe("Carbon4 Pi Gold Standard lock audit", () => {
  it.effect(
    "proves whether /t3-interaction-mode gold-standard reaches Pi extension and activates Gold Standard prompt instructions while build gate is off",
    () =>
      Effect.gen(function* () {
        const spawnedEnvs: Array<Record<string, string | undefined>> = [];
        const prevEnv = process.env[T3_PI_INTERACTION_MODE_ENV];
        process.env[T3_PI_INTERACTION_MODE_ENV] = "gold-standard";
        try {
          const fake = yield* makeFakePi();
          const adapter = yield* makeFakePiAdapter(fake);
          const selection: ModelSelection = { instanceId: PI_INSTANCE_ID, model: "default" };
          const harness = yield* AdapterHarness.open(adapter, {
            threadId: THREAD_ID,
            providerSessionId: SESSION_ID,
            modelSelection: selection,
            runtimePolicy: DEFAULT_POLICY,
            backgroundCompaction: Effect.succeed(false),
          });
          const thread = yield* harness.ensureThread();

          // Attack A: inherited T3_PI_INTERACTION_MODE=gold-standard on host is overwritten by adapter launch env.
          const launchCheck = buildPiRpcLaunch({
            launchArgs: [],
            environment: {
              ...process.env,
              [T3_PI_INTERACTION_MODE_ENV]: DEFAULT_POLICY.interactionMode,
            },
            mcpSession: undefined,
            extensionPath: "/tmp/pi-t3-extension.ts",
            runtimeMode: DEFAULT_POLICY.runtimeMode,
          });
          assert.strictEqual(launchCheck.env[T3_PI_INTERACTION_MODE_ENV], "default");
          void spawnedEnvs;

          const ext = yield* Effect.promise(() =>
            loadPiExtensionWithCommands({
              [T3_PI_INTERACTION_MODE_ENV]:
                launchCheck.env[T3_PI_INTERACTION_MODE_ENV] ?? "default",
            }),
          );
          const modeCmd = ext.commands.get(PI_T3_INTERACTION_MODE_COMMAND);
          assert.isDefined(modeCmd);
          const beforeStart = ext.handlers.get("before_agent_start")!;
          assert.isDefined(beforeStart);

          const initialPrompt = yield* Effect.promise(
            async () =>
              await beforeStart({ systemPrompt: "Base Pi Prompt" }, { ui: { notify: () => {} } }),
          );
          assert.notInclude(
            initialPrompt?.systemPrompt ?? "",
            "## T3 Code interaction mode: Gold Standard",
          );

          // Attack B: Turn 1 user message "/t3-interaction-mode gold-standard" under runtimePolicy.interactionMode="default".
          const turn1 = yield* thread.startTurn(
            `/${PI_T3_INTERACTION_MODE_COMMAND} gold-standard`,
            { runtimePolicy: { interactionMode: "default" } },
          );
          const turn1Prompt = yield* fake.takeRequest("prompt");
          yield* fake.emitTurnEnd();
          yield* turn1.awaitTerminal();

          const promptsAfterTurn1 = fake.requestsOf("prompt").map((r) => r["message"]);
          assert.deepStrictEqual(promptsAfterTurn1, [
            `/${PI_T3_INTERACTION_MODE_COMMAND} gold-standard`,
          ]);

          // Simulate Pi dispatching the leading registered slash command from turn1Prompt.message.
          const sentMessage = String(turn1Prompt["message"] ?? "");
          const prefix = `/${PI_T3_INTERACTION_MODE_COMMAND}`;
          if (sentMessage.startsWith(prefix)) {
            const argText = sentMessage.slice(prefix.length).trim();
            yield* Effect.promise(async () => await modeCmd!.handler(argText, {}));
          }

          // Turn 2: ordinary user prompt while server continues passing runtimePolicy.interactionMode="default".
          const turn2 = yield* thread.startTurn("Prove 2 + 2 = 4", {
            runtimePolicy: { interactionMode: "default" },
          });
          yield* fake.takeRequest("prompt");
          yield* fake.emitTurnEnd();
          yield* turn2.awaitTerminal();

          const promptsAfterTurn2 = fake.requestsOf("prompt").map((r) => r["message"]);
          // Adapter skipped resetting /t3-interaction-mode default because interactionModeMayBeNonDefault stayed false.
          assert.deepStrictEqual(promptsAfterTurn2, [
            `/${PI_T3_INTERACTION_MODE_COMMAND} gold-standard`,
            "Prove 2 + 2 = 4",
          ]);

          const turn2PromptResult = yield* Effect.promise(
            async () =>
              await beforeStart({ systemPrompt: "Base Pi Prompt" }, { ui: { notify: () => {} } }),
          );
          const sections: Record<string, string> = {};
          yield* Effect.promise(
            async () =>
              await beforeStart(
                { systemPrompt: "Base Pi Prompt", systemPromptOptions: { sections } },
                { ui: { notify: () => {} } },
              ),
          );

          yield* Effect.log(
            `[CARBON4_PI_ATTACK] prompts=${JSON.stringify(promptsAfterTurn2)} ` +
              `hasGoldHeader=${String(turn2PromptResult?.systemPrompt.includes("## T3 Code interaction mode: Gold Standard"))} ` +
              `sectionHasGoldTool=${String(sections.t3_code_orchestration?.includes("t3_gold_standard"))}`,
          );

          assert.include(
            turn2PromptResult?.systemPrompt ?? "",
            T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS.trim(),
          );
          assert.include(
            sections.t3_code_orchestration ?? "",
            T3_CODE_GOLD_STANDARD_MODE_INSTRUCTIONS.trim(),
          );
        } finally {
          if (prevEnv === undefined) delete process.env[T3_PI_INTERACTION_MODE_ENV];
          else process.env[T3_PI_INTERACTION_MODE_ENV] = prevEnv;
        }
      }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );
});
