// oxlint-disable effecttsgo/node-builtin-import -- spawns the built production server binary against a temp T3CODE_HOME.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_TOOL_NAME,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";

describe("Stage 1 Review 5 — Built Server Binary Live HTTP/MCP Attack (neon5)", () => {
  it.live(
    "Part 3 & Part 4 — built apps/server/dist/bin.mjs with goldStandardEnabled:true in settings.json + env vars omits t3_gold_standard, rejects calls, and defaults unoffered modes",
    () =>
      Effect.gen(function* () {
        const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
        const binPath = NodePath.join(repoRoot, "apps/server/dist/bin.mjs");
        assert.isTrue(NodeFS.existsSync(binPath), `Built server binary missing at ${binPath}`);

        const tmpHome = NodeFS.realpathSync(
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sr4313-neon5-built-")),
        );
        const userdataDir = NodePath.join(tmpHome, "userdata");
        NodeFS.mkdirSync(userdataDir, { recursive: true });
        const settingsPath = NodePath.join(userdataDir, "settings.json");
        const initialSettings = JSON.stringify({ [GOLD_STANDARD_SETTING_KEY]: true }, null, 2);
        NodeFS.writeFileSync(settingsPath, initialSettings);

        // Issue a real full-access MCP client token into tmpHome BEFORE spawning bin.mjs
        // so both processes share the exact same userdata/secrets signing key and statev2.sqlite.
        const authLayer = EnvironmentAuth.layerRuntime.pipe(
          Layer.provide(ServerConfig.layerTest(repoRoot, tmpHome)),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const issued = yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          return yield* auth.issueMcpClientSession({
            label: "neon5-live-attack",
            access: "full-access",
            peerLink: false,
            client: { deviceType: "bot" },
          });
        }).pipe(Effect.provide(authLayer));

        const port = 35100 + Math.floor(Math.random() * 800);
        const child = NodeChildProcess.spawn(
          process.execPath,
          [binPath, "--base-dir", tmpHome, "--port", String(port), "--host", "127.0.0.1", "--no-browser"],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              T3CODE_HOME: tmpHome,
              T3CODE_PORT: String(port),
              T3CODE_HOST: "127.0.0.1",
              T3CODE_NO_BROWSER: "true",
              T3CODE_GOLD_STANDARD: "1",
              GOLD_STANDARD_ENABLED: "true",
              T3_PI_INTERACTION_MODE: GOLD_STANDARD_WIRE_MODE,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );

        let logs = "";
        child.stdout.on("data", (d) => (logs += d.toString()));
        child.stderr.on("data", (d) => (logs += d.toString()));

        try {
          // Wait for live built server to boot
          yield* Effect.promise(async () => {
            const deadline = Date.now() + 25_000;
            while (Date.now() < deadline) {
              if (child.exitCode !== null) {
                throw new Error(`Built server exited early (${child.exitCode}):\n${logs}`);
              }
              try {
                const res = await fetch(`http://127.0.0.1:${port}/api/auth/session`);
                if (res.status < 500) {
                  return;
                }
              } catch {}
              await new Promise((r) => setTimeout(r, 150));
            }
            throw new Error(`Built server did not come up on port ${port}:\n${logs}`);
          });

          const mcpUrl = `http://127.0.0.1:${port}/mcp`;
          const callMcp = async (
            body: Record<string, unknown>,
            extraHeaders: Record<string, string> = {},
          ) => {
            const res = await fetch(mcpUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                Authorization: `Bearer ${issued.token}`,
                ...extraHeaders,
              },
              body: JSON.stringify(body),
            });
            return {
              status: res.status,
              sessionId: res.headers.get("mcp-session-id"),
              text: await res.text(),
            };
          };

          const { init, list, callGold, launchPlan, launchGold } = yield* Effect.promise(
            async () => {
              const init = await callMcp(
                {
                  jsonrpc: "2.0",
                  id: 1,
                  method: "initialize",
                  params: {
                    protocolVersion: "2025-06-18",
                    capabilities: {},
                    clientInfo: { name: "neon5-attack", version: "1.0.0" },
                  },
                },
                { "T3-Mode-Limit": `full-access/${GOLD_STANDARD_WIRE_MODE}` },
              );
              const sessHeaders = {
                "mcp-protocol-version": "2025-06-18",
                ...(init.sessionId ? { "mcp-session-id": init.sessionId } : {}),
              };
              const list = await callMcp(
                { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
                { ...sessHeaders, "T3-Mode-Limit": `full-access/${GOLD_STANDARD_WIRE_MODE}` },
              );
              const callGold = await callMcp(
                {
                  jsonrpc: "2.0",
                  id: 3,
                  method: "tools/call",
                  params: {
                    name: GOLD_STANDARD_TOOL_NAME,
                    arguments: { action: "init", runId: "atk", rootClaim: "x" },
                  },
                },
                sessHeaders,
              );
              const launchPlan = await callMcp(
                {
                  jsonrpc: "2.0",
                  id: 4,
                  method: "tools/call",
                  params: {
                    name: "t3_thread_launch",
                    arguments: {
                      scratch: true,
                      title: "attack plan limit",
                      interactionMode: GOLD_STANDARD_WIRE_MODE,
                    },
                  },
                },
                { ...sessHeaders, "T3-Mode-Limit": "full-access/plan" },
              );
              const launchGold = await callMcp(
                {
                  jsonrpc: "2.0",
                  id: 5,
                  method: "tools/call",
                  params: {
                    name: "t3_thread_launch",
                    arguments: {
                      scratch: true,
                      title: "attack gold limit",
                      interactionMode: GOLD_STANDARD_WIRE_MODE,
                    },
                  },
                },
                { ...sessHeaders, "T3-Mode-Limit": `full-access/${GOLD_STANDARD_WIRE_MODE}` },
              );
              return { init, list, callGold, launchPlan, launchGold };
            },
          );

          assert.strictEqual(
            init.status,
            200,
            `Expected 200 on initialize, got ${init.status}: ${init.text}\nLOGS:\n${logs}`,
          );
          assert.isNotNull(init.sessionId);
          assert.strictEqual(list.status, 200);
          assert.notInclude(list.text, GOLD_STANDARD_TOOL_NAME);
          assert.notInclude(list.text, GOLD_STANDARD_WIRE_MODE);
          assert.notInclude(list.text, GOLD_STANDARD_SETTING_KEY);

          // Calling t3_gold_standard must fail / not exist
          assert.isTrue(
            callGold.status !== 200 ||
              callGold.text.includes("error") ||
              callGold.text.includes("not found") ||
              callGold.text.includes("NotFound"),
            `Unexpected t3_gold_standard result: ${callGold.text}`,
          );

          // Plan-limited caller sending gold-standard must see escalation error naming default/plan, NEVER gold-standard
          assert.notInclude(launchPlan.text, GOLD_STANDARD_WIRE_MODE);

          // Full-access/gold-standard caller sending gold-standard must never produce gold-standard in response or logs
          assert.notInclude(launchGold.text, GOLD_STANDARD_WIRE_MODE);
          assert.isFalse(/gold.?standard|goldStandardEnabled/i.test(logs), `Server logs leaked mode: ${logs}`);

          // Server must never write goldStandardEnabled back to settings.json
          assert.notInclude(NodeFS.readFileSync(settingsPath, "utf8"), GOLD_STANDARD_SETTING_KEY);
        } finally {
          child.kill("SIGTERM");
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 300)));
          if (child.exitCode === null) child.kill("SIGKILL");
          NodeFS.rmSync(tmpHome, { recursive: true, force: true });
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
