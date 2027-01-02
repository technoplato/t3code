import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  EMPTY_CLAUDE_LAZY_MCP_OVERRIDES,
  planClaudeLazyMcpOverrides,
  resolveClaudeAccountLazyMcpOverrides,
} from "./lazyMcp.ts";

describe("lazyMcp (Claude runtime lazy-mcp wrapping)", () => {
  const lazyMcpPath = "/opt/tools/lazy-mcp";

  it("wraps eligible stdio servers (xcode, cua-driver), skips already-wrapped/HTTP/disabled/unsafe/templated entries, and honors project overrides", () => {
    const rawAccountConfig = JSON.stringify({
      disabledMcpServers: ["top-disabled"],
      mcpServers: {
        xcode: {
          type: "stdio",
          command: "xcrun",
          args: ["mcpbridge"],
          timeout: 45_000,
          alwaysLoad: false,
        },
        "cua-driver": {
          type: "stdio",
          command: "/opt/bin/cua-driver",
          args: ["mcp"],
          env: { CUA_MODE: "headless" },
        },
        "top-disabled": { type: "stdio", command: "/opt/bin/cua-driver", args: ["mcp"] },
        "proj-disabled-shared": { type: "stdio", command: "xcrun", args: ["mcpbridge"] },
        executor: {
          type: "stdio",
          command: lazyMcpPath,
          args: ["executor", "--", "/opt/bin/executor", "mcp"],
        },
        iMCP: {
          type: "stdio",
          command: "/custom/lazy-mcp",
          args: [
            "iMCP",
            "--keep-hours",
            "4",
            "--",
            "/Applications/iMCP.app/Contents/MacOS/imcp-server",
          ],
        },
        "scribe-wiki": { type: "http", url: "https://wiki.example.com/mcp" },
        "disabled-tool": { type: "stdio", command: "/opt/bin/disabled", disabled: true },
        "templated-tool": {
          type: "stdio",
          command: "/opt/bin/tool",
          args: ["--token=${API_TOKEN}"],
        },
        "t3-code": { type: "stdio", command: "/opt/bin/t3-bridge" },
        "../bad": { type: "stdio", command: "/opt/bin/bad" },
        "--": { type: "stdio", command: "/opt/bin/dash" },
        "disabled-by-t3": { type: "stdio", command: "/opt/bin/off" },
        "owned-by-t3": { type: "stdio", command: "/opt/bin/owned" },
        "shared-cmd-with-t3": { type: "stdio", command: "/opt/bin/eager-t3", args: ["serve"] },
      },
      projects: {
        "/workspace/project-a": {
          disabledMcpServers: ["proj-disabled-shared"],
          mcpServers: {
            "project-stdio": { command: "/opt/bin/proj-mcp", args: ["--stdio"] },
            // Project override disables a top-level server -> must not be re-enabled.
            "cua-driver": {
              type: "stdio",
              command: "/opt/bin/cua-driver",
              args: ["mcp"],
              disabled: true,
            },
          },
        },
        "/workspace/project-disabled-only": {
          disabledMcpServers: ["xcode", "proj-disabled-shared"],
        },
      },
    });

    const plan = planClaudeLazyMcpOverrides({
      rawAccountConfig,
      lazyMcpPath,
      cwd: "/workspace/other",
      existingServerNames: new Set(["owned-by-t3"]),
      existingServerCommands: [["/opt/bin/eager-t3", "serve"]],
      disabledServerNames: new Set(["disabled-by-t3"]),
    });

    assert.deepEqual(plan, {
      mcpServers: {
        xcode: {
          type: "stdio",
          command: lazyMcpPath,
          args: ["xcode", "--", "xcrun", "mcpbridge"],
          timeout: 45_000,
          alwaysLoad: false,
        },
        "cua-driver": {
          type: "stdio",
          command: lazyMcpPath,
          args: ["cua-driver", "--", "/opt/bin/cua-driver", "mcp"],
          env: { CUA_MODE: "headless" },
        },
        "proj-disabled-shared": {
          type: "stdio",
          command: lazyMcpPath,
          args: ["proj-disabled-shared", "--", "xcrun", "mcpbridge"],
        },
      },
      deniedServerCommands: [
        ["xcrun", "mcpbridge"],
        ["/opt/bin/cua-driver", "mcp"],
      ],
    });

    // Project-scoped entry in `.claude.json` wraps new project servers and respects project disable.
    const projectPlan = planClaudeLazyMcpOverrides({
      rawAccountConfig,
      lazyMcpPath,
      cwd: "/workspace/project-a",
      existingServerNames: new Set(["owned-by-t3"]),
      existingServerCommands: [["/opt/bin/eager-t3", "serve"]],
      disabledServerNames: new Set(["disabled-by-t3"]),
    });

    assert.deepEqual(projectPlan, {
      mcpServers: {
        xcode: {
          type: "stdio",
          command: lazyMcpPath,
          args: ["xcode", "--", "xcrun", "mcpbridge"],
          timeout: 45_000,
          alwaysLoad: false,
        },
        "project-stdio": {
          type: "stdio",
          command: lazyMcpPath,
          args: ["project-stdio", "--", "/opt/bin/proj-mcp", "--stdio"],
        },
      },
      deniedServerCommands: [
        ["xcrun", "mcpbridge"],
        ["/opt/bin/proj-mcp", "--stdio"],
      ],
    });

    // Project with only `disabledMcpServers` (no `mcpServers` key) skips disabled entries cleanly.
    const disabledOnlyPlan = planClaudeLazyMcpOverrides({
      rawAccountConfig,
      lazyMcpPath,
      cwd: "/workspace/project-disabled-only",
      existingServerNames: new Set(["owned-by-t3"]),
      existingServerCommands: [["/opt/bin/eager-t3", "serve"]],
      disabledServerNames: new Set(["disabled-by-t3"]),
    });

    assert.deepEqual(disabledOnlyPlan, {
      mcpServers: {
        "cua-driver": {
          type: "stdio",
          command: lazyMcpPath,
          args: ["cua-driver", "--", "/opt/bin/cua-driver", "mcp"],
          env: { CUA_MODE: "headless" },
        },
      },
      deniedServerCommands: [["/opt/bin/cua-driver", "mcp"]],
    });

    // Idempotency: feeding already-wrapped entries back produces empty overrides.
    assert.deepEqual(
      planClaudeLazyMcpOverrides({
        rawAccountConfig: JSON.stringify({ mcpServers: plan.mcpServers }),
        lazyMcpPath,
        cwd: null,
      }),
      EMPTY_CLAUDE_LAZY_MCP_OVERRIDES,
    );
  });

  it.effect(
    "resolves lazy-mcp from ~/Scribe/tools/lazy-mcp or T3_LAZY_MCP_PATH without mutating .claude.json and no-ops when missing or non-executable",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const platform = yield* HostProcess.Platform;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-lazy-mcp-" });
          const userHome = path.join(dir, "home");
          const accountConfigPath = path.join(userHome, ".claude-pp", ".claude.json");
          const defaultLazyMcp = path.join(userHome, "Scribe", "tools", "lazy-mcp");
          const rawConfig = JSON.stringify({
            mcpServers: {
              xcode: { type: "stdio", command: "xcrun", args: ["mcpbridge"] },
              "cua-driver": { type: "stdio", command: "/opt/bin/cua-driver", args: ["mcp"] },
            },
          });
          yield* fs.makeDirectory(path.dirname(accountConfigPath), { recursive: true });
          yield* fs.writeFileString(accountConfigPath, rawConfig);

          // Missing lazy-mcp -> safe no-op.
          assert.deepEqual(
            yield* resolveClaudeAccountLazyMcpOverrides({
              accountConfigPath,
              userHome,
              baseEnv: {},
              platform,
              cwd: null,
            }),
            EMPTY_CLAUDE_LAZY_MCP_OVERRIDES,
          );

          // Install executable ~/Scribe/tools/lazy-mcp.
          yield* fs.makeDirectory(path.dirname(defaultLazyMcp), { recursive: true });
          yield* fs.writeFileString(defaultLazyMcp, "#!/bin/sh\nexit 0\n");
          if (platform !== "win32") yield* fs.chmod(defaultLazyMcp, 0o755);

          const resolved = yield* resolveClaudeAccountLazyMcpOverrides({
            accountConfigPath,
            userHome,
            baseEnv: {},
            platform,
            cwd: null,
          });
          assert.equal(resolved.mcpServers.xcode?.command, defaultLazyMcp);
          assert.deepEqual(resolved.mcpServers.xcode?.args, ["xcode", "--", "xcrun", "mcpbridge"]);
          assert.deepEqual(resolved.deniedServerCommands, [
            ["xcrun", "mcpbridge"],
            ["/opt/bin/cua-driver", "mcp"],
          ]);
          // Account config file is strictly read-only.
          assert.equal(yield* fs.readFileString(accountConfigPath), rawConfig);

          // Explicit empty T3_LAZY_MCP_PATH disables wrapping even when default binary exists.
          assert.deepEqual(
            yield* resolveClaudeAccountLazyMcpOverrides({
              accountConfigPath,
              userHome,
              baseEnv: { T3_LAZY_MCP_PATH: "" },
              platform,
              cwd: null,
            }),
            EMPTY_CLAUDE_LAZY_MCP_OVERRIDES,
          );

          // Non-executable file on POSIX is ignored safely.
          if (platform !== "win32") {
            yield* fs.chmod(defaultLazyMcp, 0o644);
            assert.deepEqual(
              yield* resolveClaudeAccountLazyMcpOverrides({
                accountConfigPath,
                userHome,
                baseEnv: {},
                platform,
                cwd: null,
              }),
              EMPTY_CLAUDE_LAZY_MCP_OVERRIDES,
            );
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
