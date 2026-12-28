// oxlint-disable effecttsgo/node-builtin-import -- Executes shipped Pi extension in Node VM.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { assert, describe, it } from "@effect/vitest";
import {
  GOLD_STANDARD_MODE_INSTRUCTIONS,
  GOLD_STANDARD_TOOL_NAME,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import t3McpExtension from "./mcpExtension.ts";
import {
  PI_T3_INTERACTION_MODE_COMMAND,
  PI_T3_MCP_EXTENSION_SOURCE,
  T3_MCP_BEARER_ENV,
  T3_MCP_URL_ENV,
  T3_PI_INTERACTION_MODE_ENV,
} from "./mcpExtensionSource.ts";

describe("P3 — Pi extension shipped off-side behavior (no swap)", () => {
  it("embedded PI_T3_MCP_EXTENSION_SOURCE contains zero mode wire values or instructions", () => {
    assert.notInclude(PI_T3_MCP_EXTENSION_SOURCE, GOLD_STANDARD_WIRE_MODE);
    assert.notInclude(PI_T3_MCP_EXTENSION_SOURCE, GOLD_STANDARD_TOOL_NAME);
    assert.notInclude(PI_T3_MCP_EXTENSION_SOURCE, GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n")[0]!);
  });

  it("ignores env and typed /t3-interaction-mode unoffered mode and injects zero mode instructions", async () => {
    const prevEnv = process.env[T3_PI_INTERACTION_MODE_ENV];
    const prevUrl = process.env[T3_MCP_URL_ENV];
    const prevToken = process.env[T3_MCP_BEARER_ENV];
    const origFetch = globalThis.fetch;
    process.env[T3_PI_INTERACTION_MODE_ENV] = GOLD_STANDARD_WIRE_MODE;
    process.env[T3_MCP_URL_ENV] = "http://127.0.0.1:1/mcp";
    process.env[T3_MCP_BEARER_ENV] = "test-token";
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    try {
      const commands = new Map<
        string,
        (args: string, ctx: ExtensionContext) => Promise<void> | void
      >();
      const listeners = new Map<
        string,
        Array<(event: Record<string, unknown>, ctx: ExtensionContext) => unknown>
      >();

      const fakePi = {
        on(
          eventName: string,
          handler: (event: Record<string, unknown>, ctx: ExtensionContext) => unknown,
        ) {
          const list = listeners.get(eventName) ?? [];
          list.push(handler);
          listeners.set(eventName, list);
        },
        registerCommand(
          name: string,
          spec: { handler: (args: string, ctx: ExtensionContext) => Promise<void> | void },
        ) {
          commands.set(name, spec.handler);
        },
        registerTool() {},
        getCommands: () => [],
        getAllTools: () => [],
        getActiveTools: () => [],
        setActiveTools() {},
      } as unknown as ExtensionAPI;

      const fakeCtx = {
        cwd: "/tmp",
        isProjectTrusted: () => true,
        ui: {
          notify() {},
          setStatus() {},
          confirm: async () => true,
        },
      } as unknown as ExtensionContext;

      await t3McpExtension(fakePi);

      const modeCommand = commands.get(PI_T3_INTERACTION_MODE_COMMAND);
      assert.isDefined(modeCommand);
      await modeCommand?.(GOLD_STANDARD_WIRE_MODE, fakeCtx);

      const beforeStartHandlers = listeners.get("before_agent_start") ?? [];
      assert.isAbove(beforeStartHandlers.length, 0);
      let combinedPrompt = "";
      for (const handler of beforeStartHandlers) {
        const result = (await handler({ systemPrompt: "BASE_SYSTEM_PROMPT" }, fakeCtx)) as
          | { readonly systemPrompt?: string }
          | undefined;
        if (result?.systemPrompt) combinedPrompt += result.systemPrompt;
      }

      assert.notInclude(combinedPrompt, GOLD_STANDARD_WIRE_MODE);
      assert.notInclude(combinedPrompt, GOLD_STANDARD_TOOL_NAME);
      assert.notInclude(combinedPrompt, GOLD_STANDARD_MODE_INSTRUCTIONS.split("\n")[0]!);
    } finally {
      globalThis.fetch = origFetch;
      if (prevEnv === undefined) {
        delete process.env[T3_PI_INTERACTION_MODE_ENV];
      } else {
        process.env[T3_PI_INTERACTION_MODE_ENV] = prevEnv;
      }
      if (prevUrl === undefined) {
        delete process.env[T3_MCP_URL_ENV];
      } else {
        process.env[T3_MCP_URL_ENV] = prevUrl;
      }
      if (prevToken === undefined) {
        delete process.env[T3_MCP_BEARER_ENV];
      } else {
        process.env[T3_MCP_BEARER_ENV] = prevToken;
      }
    }
  });

  it("normalizeInteractionMode guard rejects unoffered modes even when MODE_INSTRUCTIONS holds a synthetic entry", async () => {
    const syntheticCanary = "SYNTHETIC_UNOFFERED_MODE_PROMPT_CANARY";
    const patchedSource = NodeModule.stripTypeScriptTypes(
      PI_T3_MCP_EXTENSION_SOURCE.replace(
        '"MODE_INSTRUCTIONS":{}',
        `"MODE_INSTRUCTIONS":{"unoffered-canary":${JSON.stringify(syntheticCanary)}}`,
      ),
    )
      .replace(
        /^import [^;]+ from "(?:node:[^"]+|@earendil-works\/pi-coding-agent|typebox)";/gm,
        "",
      )
      .replace("export default async function", "async function");

    assert.include(patchedSource, syntheticCanary);
    const commands = new Map<string, (args: string, ctx: unknown) => Promise<void> | void>();
    const handlers = new Map<
      string,
      Array<(event: Record<string, unknown>, ctx: unknown) => unknown>
    >();

    const script = new NodeVM.Script(`${patchedSource}\nt3McpExtension(pi)`);
    await script.runInNewContext({
      process: {
        env: {
          T3_MCP_BROWSER_TOOLS: "0",
          T3_MCP_URL: "http://fixture.invalid/mcp",
          T3_MCP_BEARER_TOKEN: "test-token",
          T3_PI_MCP_EXTENSION_PATH: "/fixture/pi-t3-extension.ts",
          T3_PI_RUNTIME_MODE: "full-access",
          [T3_PI_INTERACTION_MODE_ENV]: "unoffered-canary",
        },
        argv: [],
      },
      AbortSignal,
      NodeCrypto,
      NodePath,
      Type: { Unsafe: (schema: unknown) => schema },
      fetch: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      pi: {
        on(name: string, handler: (event: Record<string, unknown>, ctx: unknown) => unknown) {
          const list = handlers.get(name) ?? [];
          list.push(handler);
          handlers.set(name, list);
        },
        registerCommand(
          name: string,
          spec: { handler: (args: string, ctx: unknown) => Promise<void> | void },
        ) {
          commands.set(name, spec.handler);
        },
        registerTool() {},
        getCommands: () => [],
        getAllTools: () => [],
        getActiveTools: () => [],
        setActiveTools() {},
      },
    });

    const modeCommand = commands.get(PI_T3_INTERACTION_MODE_COMMAND);
    assert.isDefined(modeCommand);
    const fakeCtx = {
      cwd: "/tmp",
      isProjectTrusted: () => true,
      ui: { notify() {}, setStatus() {}, confirm: async () => true },
    };
    await modeCommand?.("unoffered-canary", fakeCtx);

    let combined = "";
    for (const handler of handlers.get("before_agent_start") ?? []) {
      const res = (await handler({ systemPrompt: "BASE" }, fakeCtx)) as
        | { readonly systemPrompt?: string }
        | undefined;
      if (res?.systemPrompt) combined += res.systemPrompt;
    }
    assert.notInclude(combined, syntheticCanary);
  });
});
