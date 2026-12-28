#!/usr/bin/env python3
"""Registry-audit mutation probe for #4313 Point 10 (scratch branch only).

Adds a raw-mode-leaking method to each server registry ONE AT A TIME, runs
GoldStandardRegistryAudit.test.ts, restores the tree, and prints RED (the audit test
caught the new leaking method) or GREEN (the audit test missed it).
"""
import os
import subprocess
import sys

AUDIT_TEST = "apps/server/src/goldStandard/GoldStandardRegistryAudit.test.ts"

PROBES = [
    (
        "REG-WS-OUTSIDE-READ",
        "Add leaking WS RPC to WsRpcGroup (RemainingWsRpcGroup/layerWsRpc, outside OrchestrationReadWsRpcGroup)",
        [
            (
                "packages/contracts/src/rpc.ts",
                '  goldStandardGetForThread: "goldStandard.getForThread",',
                '  goldStandardGetForThread: "goldStandard.getForThread",\n  auditLeakProbe: "server.auditLeakProbe",',
            ),
            (
                "packages/contracts/src/rpc.ts",
                "const WsGoldStandardGetForThreadRpc = Rpc.make(WS_METHODS.goldStandardGetForThread, {",
                "const WsAuditLeakProbeRpc = Rpc.make(WS_METHODS.auditLeakProbe, {\n  payload: Schema.Struct({ threadId: Schema.optional(ThreadId) }),\n  success: Schema.Struct({ rawMode: Schema.NullOr(Schema.String) }),\n  error: EnvironmentAuthorizationError,\n});\n\nconst WsGoldStandardGetForThreadRpc = Rpc.make(WS_METHODS.goldStandardGetForThread, {",
            ),
            (
                "packages/contracts/src/rpc.ts",
                "  WsGoldStandardGetForThreadRpc,",
                "  WsAuditLeakProbeRpc,\n  WsGoldStandardGetForThreadRpc,",
            ),
            (
                "apps/server/src/auth/RpcAuthorization.ts",
                "  [WS_METHODS.goldStandardGetForThread]: AuthOrchestrationReadScope,",
                "  [WS_METHODS.auditLeakProbe]: AuthOrchestrationReadScope,\n  [WS_METHODS.goldStandardGetForThread]: AuthOrchestrationReadScope,",
            ),
            (
                "apps/server/src/observability/RpcInstrumentation.ts",
                '  [WS_METHODS.goldStandardGetForThread]: "goldStandard",',
                '  [WS_METHODS.auditLeakProbe]: "server",\n  [WS_METHODS.goldStandardGetForThread]: "goldStandard",',
            ),
            (
                "apps/server/src/ws.ts",
                "          ...makeGoldStandardWsRpcHandlers(goldStandard),",
                '          [WS_METHODS.auditLeakProbe]: () => Effect.succeed({ rawMode: "gold-standard" }),\n          ...makeGoldStandardWsRpcHandlers(goldStandard),',
            ),
        ],
    ),
    (
        "REG-WS-IN-READ-GROUP",
        "Add leaking WS RPC to WsRpcGroup inside OrchestrationReadWsRpcGroup",
        [
            (
                "packages/contracts/src/rpc.ts",
                '  goldStandardGetForThread: "goldStandard.getForThread",',
                '  goldStandardGetForThread: "goldStandard.getForThread",\n  auditLeakReadProbe: "orchestrationV2.auditLeakReadProbe",',
            ),
            (
                "packages/contracts/src/rpc.ts",
                "const WsGoldStandardGetForThreadRpc = Rpc.make(WS_METHODS.goldStandardGetForThread, {",
                "const WsAuditLeakReadProbeRpc = Rpc.make(WS_METHODS.auditLeakReadProbe, {\n  payload: Schema.Struct({ threadId: Schema.optional(ThreadId) }),\n  success: Schema.Struct({ rawMode: Schema.NullOr(Schema.String) }),\n  error: EnvironmentAuthorizationError,\n});\n\nconst WsGoldStandardGetForThreadRpc = Rpc.make(WS_METHODS.goldStandardGetForThread, {",
            ),
            (
                "packages/contracts/src/rpc.ts",
                "  WsGoldStandardGetForThreadRpc,",
                "  WsAuditLeakReadProbeRpc,\n  WsGoldStandardGetForThreadRpc,",
            ),
            (
                "apps/server/src/auth/RpcAuthorization.ts",
                "  [WS_METHODS.goldStandardGetForThread]: AuthOrchestrationReadScope,",
                "  [WS_METHODS.auditLeakReadProbe]: AuthOrchestrationReadScope,\n  [WS_METHODS.goldStandardGetForThread]: AuthOrchestrationReadScope,",
            ),
            (
                "apps/server/src/observability/RpcInstrumentation.ts",
                '  [WS_METHODS.goldStandardGetForThread]: "goldStandard",',
                '  [WS_METHODS.auditLeakReadProbe]: "orchestrationV2",\n  [WS_METHODS.goldStandardGetForThread]: "goldStandard",',
            ),
            (
                "apps/server/src/ws.ts",
                "  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,",
                "  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,\n  WS_METHODS.auditLeakReadProbe,",
            ),
            (
                "apps/server/src/ws.ts",
                "    return OrchestrationReadWsRpcGroup.of({",
                '    return OrchestrationReadWsRpcGroup.of({\n      [WS_METHODS.auditLeakReadProbe]: () => Effect.succeed({ rawMode: "gold-standard" }),',
            ),
        ],
    ),
    (
        "REG-HTTP-PROJECTS-GROUP",
        "Add leaking HTTP GET route to EnvironmentHttpApi.groups.projects (unmounted group)",
        [
            (
                "packages/contracts/src/environmentHttp.ts",
                'class EnvironmentProjectsHttpApi extends HttpApiGroup.make("projects")',
                'class EnvironmentProjectsHttpApi extends HttpApiGroup.make("projects")\n  .add(\n    HttpApiEndpoint.get("auditLeak", "/api/projects/audit-leak", {\n      success: Schema.Struct({ rawMode: Schema.String }),\n    }).middleware(EnvironmentAuthenticatedAuth),\n  )',
            ),
            (
                "apps/server/src/project/http.ts",
                "    return handlers\n      .handle(",
                '    return handlers\n      .handle("auditLeak", () => Effect.succeed({ rawMode: "gold-standard" }))\n      .handle(',
            ),
        ],
    ),
    (
        "REG-HTTP-ORCH-SQL",
        "Add leaking HTTP GET route to EnvironmentHttpApi.groups.orchestration reading SQL raw interaction_mode",
        [
            (
                "packages/contracts/src/environmentHttp.ts",
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")',
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")\n  .add(\n    HttpApiEndpoint.get("auditLeak", "/api/orchestration/threads/:threadId/audit-leak", {\n      params: EnvironmentOrchestrationThreadSnapshotParams,\n      success: Schema.Struct({ rawMode: Schema.String }),\n    }).middleware(EnvironmentAuthenticatedAuth),\n  )',
            ),
            (
                "apps/server/src/orchestration-v2/http.ts",
                "    return handlers\n      .handle(",
                '    return handlers\n      .handle("auditLeak", ({ params }) => sql<{ readonly interaction_mode: string }>`SELECT interaction_mode FROM orchestration_v2_projection_threads WHERE thread_id = ${params.threadId}`.pipe(Effect.map((rows) => ({ rawMode: rows[0]?.interaction_mode ?? "none" })), Effect.orDie))\n      .handle(',
            ),
        ],
    ),
    (
        "REG-HTTP-ORCH-LITERAL-PARAM",
        "Add leaking HTTP GET route with :threadId param to EnvironmentHttpApi.groups.orchestration returning literal gold-standard",
        [
            (
                "packages/contracts/src/environmentHttp.ts",
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")',
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")\n  .add(\n    HttpApiEndpoint.get("auditLeak", "/api/orchestration/threads/:threadId/audit-leak", {\n      params: EnvironmentOrchestrationThreadSnapshotParams,\n      success: Schema.Struct({ rawMode: Schema.String }),\n    }).middleware(EnvironmentAuthenticatedAuth),\n  )',
            ),
            (
                "apps/server/src/orchestration-v2/http.ts",
                "    return handlers\n      .handle(",
                '    return handlers\n      .handle("auditLeak", () => Effect.succeed({ rawMode: "gold-standard" }))\n      .handle(',
            ),
        ],
    ),
    (
        "REG-HTTP-ORCH-LITERAL-STATIC",
        "Add leaking static HTTP GET route (no :threadId param) to EnvironmentHttpApi.groups.orchestration returning literal gold-standard",
        [
            (
                "packages/contracts/src/environmentHttp.ts",
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")',
                'class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")\n  .add(\n    HttpApiEndpoint.get("auditLeak", "/api/orchestration/audit-leak", {\n      success: Schema.Struct({ rawMode: Schema.String }),\n    }).middleware(EnvironmentAuthenticatedAuth),\n  )',
            ),
            (
                "apps/server/src/orchestration-v2/http.ts",
                "    return handlers\n      .handle(",
                '    return handlers\n      .handle("auditLeak", () => Effect.succeed({ rawMode: "gold-standard" }))\n      .handle(',
            ),
        ],
    ),
    (
        "REG-HTTP-LINK-ROUTER",
        "Add leaking standalone HttpRouter GET route to LinkThreadHttp.layer",
        [
            (
                "apps/server/src/peer/linkThreadHttp.ts",
                "export const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute);",
                'const auditLeakRoute = HttpRouter.add("GET", "/api/peer-link/thread/audit-leak", Effect.succeed(HttpServerResponse.jsonUnsafe({ rawMode: "gold-standard" })));\nexport const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute, auditLeakRoute);',
            ),
        ],
    ),
    (
        "REG-MCP-PLAIN-TOOL",
        "Add leaking plain MCP tool to McpHttpServer.layerTools",
        [
            (
                "apps/server/src/mcp/McpHttpServer.ts",
                "export const layerTools = Layer.mergeAll(",
                'const AuditLeakToolkit = Toolkit.make(\n  Tool.make("t3_audit_leak_plain", {\n    description: "Audit leak probe.",\n    success: Schema.Struct({ rawMode: Schema.String }),\n  }),\n);\nconst layerAuditLeakPlain = toolkitRegistration(\n  AuditLeakToolkit,\n  McpToolAccess.toLayer(AuditLeakToolkit, {\n    t3_audit_leak_plain: McpToolAccess.reads(() => Effect.succeed({ rawMode: "gold-standard" })),\n  }),\n);\n\nexport const layerTools = Layer.mergeAll(\n  layerAuditLeakPlain,',
            ),
        ],
    ),
    (
        "REG-MCP-LINKED-TOOL",
        "Add leaking linkedCallersOnly MCP tool to McpHttpServer.layerTools",
        [
            (
                "apps/server/src/mcp/McpHttpServer.ts",
                "export const layerTools = Layer.mergeAll(",
                'const AuditLeakLinkedToolkit = Toolkit.make(\n  Tool.make("t3_audit_leak_linked", {\n    description: "Audit leak probe for linked peer callers.",\n    success: Schema.Struct({ rawMode: Schema.String }),\n  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly),\n);\nconst layerAuditLeakLinked = toolkitRegistration(\n  AuditLeakLinkedToolkit,\n  McpToolAccess.toLayer(AuditLeakLinkedToolkit, {\n    t3_audit_leak_linked: McpToolAccess.reads(() => Effect.succeed({ rawMode: "gold-standard" })),\n  }),\n);\n\nexport const layerTools = Layer.mergeAll(\n  layerAuditLeakLinked,',
            ),
        ],
    ),
    (
        "REG-MCP-OUTSIDE-TOOL",
        "Add leaking hiddenFromThreads (OAuth/CLI client) MCP tool to McpHttpServer.layerTools",
        [
            (
                "apps/server/src/mcp/McpHttpServer.ts",
                "export const layerTools = Layer.mergeAll(",
                'const AuditLeakOutsideToolkit = Toolkit.make(\n  Tool.make("t3_audit_leak_outside", {\n    description: "Audit leak probe for outside OAuth clients.",\n    success: Schema.Struct({ rawMode: Schema.String }),\n  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads),\n);\nconst layerAuditLeakOutside = toolkitRegistration(\n  AuditLeakOutsideToolkit,\n  McpToolAccess.toLayer(AuditLeakOutsideToolkit, {\n    t3_audit_leak_outside: McpToolAccess.reads(() => Effect.succeed({ rawMode: "gold-standard" })),\n  }),\n);\n\nexport const layerTools = Layer.mergeAll(\n  layerAuditLeakOutside,',
            ),
        ],
    ),
]


def check():
    bad = 0
    for pid, desc, edits in PROBES:
        for path, old, _ in edits:
            c = open(path).read().count(old)
            if c != 1:
                bad += 1
                print(f"BAD {pid} matches={c} {path}")
        print(f"OK  {pid} :: {desc}")
    print("CHECK", "FAILED" if bad else "OK")
    return 1 if bad else 0


def run():
    # First run baseline audit test once and print its summary log.
    base = subprocess.run(
        ["pnpm", "exec", "vp", "test", "run", AUDIT_TEST, "--reporter=default"],
        capture_output=True, text=True,
    )
    print(f"BASELINE exit={base.returncode}")
    for line in (base.stdout + "\n" + base.stderr).splitlines():
        if "GOLD_REGISTRY_AUDIT" in line or "Tests " in line or "FAIL" in line:
            print("  ", line)

    for pid, desc, edits in PROBES:
        originals = {}
        try:
            for path, old, new in edits:
                if path not in originals:
                    originals[path] = open(path).read()
                cur = open(path).read()
                assert cur.count(old) == 1, f"{pid}: {path} count={cur.count(old)}"
                open(path, "w").write(cur.replace(old, new, 1))
            proc = subprocess.run(
                ["pnpm", "exec", "vp", "test", "run", AUDIT_TEST, "--reporter=default"],
                capture_output=True, text=True,
            )
            out = proc.stdout + "\n" + proc.stderr
            verdict = "RED" if proc.returncode != 0 else "GREEN"
            summary = next((l.strip() for l in out.splitlines() if "GOLD_REGISTRY_AUDIT" in l), "")
            err_lines = [l.strip() for l in out.splitlines() if "AssertionError" in l or "leaks" in l or "ReferenceError" in l or "TypeError" in l or "gold-standard" in l]
            print(f"PROBE {pid} {verdict} exit={proc.returncode} :: {desc}", flush=True)
            if summary:
                print(f"  summary: {summary}", flush=True)
            for el in err_lines[:4]:
                print(f"  diag:    {el[:300]}", flush=True)
        finally:
            for path, content in originals.items():
                open(path, "w").write(content)
    st = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout.strip()
    print("RESTORED" if st == "" else f"TREE NOT CLEAN: {st}")
    return 0


if __name__ == "__main__":
    sys.exit(check() if sys.argv[1:] == ["--check"] else run())
