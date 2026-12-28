#!/usr/bin/env python3
"""OPUS3 (#4313) probes: attack tests, watcher bypasses, and one new method per registry."""
import importlib.util
import os
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("m2", os.path.join(HERE, "mutate2.py"))
m2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m2)
m = m2.m

S = "apps/server/src/"
SWITCH = S + "goldStandard/GoldStandardSwitch.test.ts"
AUDIT = S + "goldStandard/GoldStandardRegistryAudit.test.ts"

KIT = (
    'import * as GoldStandardGate from "./GoldStandardGate.ts";\n\n'
    "export const layerOn = GoldStandardGate.GoldStandardBuildGate.layerTest(true);\n"
)
USES_KIT = 'import { layerOn } from "./goldStandard/opus3On.testkit.ts";\n\nexport const shipped = layerOn;\n'
PICK = (
    'import * as Gate from "./goldStandard/GoldStandardGate.ts";\n\n'
    "const pick = Object.values(Gate).find(\n"
    '  (v) => typeof (v as { layerTest?: unknown }).layerTest === "function",\n'
    ") as { layerTest: (on: boolean) => unknown };\n"
    "export const layerOn = pick.layerTest(true);\n"
)

RPC = "packages/contracts/src/rpc.ts"
WS = S + "ws.ts"
LINK = S + "peer/linkThreadHttp.ts"
ETOOLS = S + "mcp/toolkits/environment/tools.ts"
EHANDLERS = S + "mcp/toolkits/environment/handlers.ts"

PROBES = [
    ("W1", "watcher: a shipping file imports the 'on' layer from a .testkit.ts file", [SWITCH], [
        (S + "goldStandard/opus3On.testkit.ts", None, KIT),
        (S + "opus3UsesKit.ts", None, USES_KIT),
    ]),
    ("W2", "watcher: a shipping file finds layerTest by Object.values and calls it with true",
     [SWITCH], [(S + "opus3ShipsOn.ts", None, PICK)]),
    ("R-WS", "registry: new WebSocket method server.opus3RawMode returns gold-standard", [AUDIT], [
        (RPC, '  serverGetSettings: "server.getSettings",\n',
         '  opus3RawMode: "server.opus3RawMode",\n  serverGetSettings: "server.getSettings",\n'),
        (RPC, "const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {\n",
         "const WsOpus3RawModeRpc = Rpc.make(WS_METHODS.opus3RawMode, {\n"
         "  payload: Schema.Struct({}),\n  success: Schema.Struct({ interactionMode: Schema.String }),\n"
         "});\n\nconst WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {\n"),
        (RPC, "  WsServerGetSettingsRpc,\n", "  WsServerGetSettingsRpc,\n  WsOpus3RawModeRpc,\n"),
        (WS, "  WS_METHODS.serverGetSettings,\n  WS_METHODS.serverUpdateSettings,\n",
         "  WS_METHODS.serverGetSettings,\n  WS_METHODS.opus3RawMode,\n  WS_METHODS.serverUpdateSettings,\n"),
        (WS, "        [WS_METHODS.serverGetSettings]: (_input) =>\n",
         '        [WS_METHODS.opus3RawMode]: (_input) => Effect.succeed({ interactionMode: "gold-standard" }),\n'
         "        [WS_METHODS.serverGetSettings]: (_input) =>\n"),
    ]),
    ("R-HTTP", "registry: new HTTP route GET /api/opus3/raw-mode returns gold-standard", [AUDIT], [
        (LINK, "export const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute);",
         'const opus3RawRoute = HttpRouter.add(\n  "GET",\n  "/api/opus3/raw-mode",\n'
         '  Effect.succeed(HttpServerResponse.jsonUnsafe({ interactionMode: "gold-standard" })),\n);\n'
         "export const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute, opus3RawRoute);"),
    ]),
    ("R-MCP", "registry: new MCP tool t3_opus3_raw_mode returns gold-standard", [AUDIT], [
        (ETOOLS, "export const EnvironmentToolkit = Toolkit.make(\n",
         'const Opus3RawModeTool = Tool.make("t3_opus3_raw_mode", {\n  ...shared,\n'
         '  description: "Probe: hands out a stored interaction mode.",\n'
         "  parameters: Schema.Struct({}),\n"
         "  success: Schema.Struct({ interactionMode: Schema.String }),\n})\n"
         "  .annotate(Tool.Readonly, true)\n  .annotate(Tool.Destructive, false);\n"
         "export const EnvironmentToolkit = Toolkit.make(\n  Opus3RawModeTool,\n"),
        (EHANDLERS, "export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {\n",
         "export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {\n"
         '  t3_opus3_raw_mode: McpToolAccess.reads(() => Effect.succeed({ interactionMode: "gold-standard" })),\n'),
    ]),
]


def apply(edits):
    saved = []
    for path, old, new in edits:
        if old is None:
            assert not os.path.exists(path), path
            saved.append((path, None))
            open(path, "w").write(new)
            continue
        text = open(path).read()
        assert text.count(old) == 1, f"{path}: anchor count {text.count(old)}"
        saved.append((path, text))
        open(path, "w").write(text.replace(old, new))
    return saved


def restore(saved):
    for path, text in reversed(saved):
        if text is None:
            os.remove(path)
        else:
            open(path, "w").write(text)


def main():
    attacks = [S + "goldStandard/Opus3Attacks.test.ts",
               "packages/client-runtime/src/opus3CrossVersion.test.ts",
               S + "goldStandard/Opus3EscapedAudit.test.ts"]
    for f in attacks:
        r = m.run_tests([f], "atk-" + os.path.basename(f))
        print(f"ATTACK {f} exit={r['code']} failing={len(r['failed'])} :: {r['line']}", flush=True)
        for name in sorted(r["failed"])[:20]:
            print(f"    fails: {name[:300]}", flush=True)
        if r["code"] != 0:
            print(f"    tail: {r['tail']}", flush=True)
    bases = {}
    for pid, what, tests, edits in PROBES:
        key = tuple(tests)
        if key not in bases:
            bases[key] = m.run_tests(tests, f"pbase-{len(bases)}")
            b = bases[key]
            print(f"PBASE {' '.join(t.split('/')[-1] for t in tests)} exit={b['code']} "
                  f"failing={len(b['failed'])} :: {b['line']}", flush=True)
        saved = apply(edits)
        try:
            r = m.run_tests(tests, pid)
        finally:
            restore(saved)
        new = sorted(r["failed"] - bases[key]["failed"])
        verdict = "RED" if new else ("ERROR" if r["code"] != 0 and not r["parsed"] else "GREEN")
        print(f"PROBE {pid} {verdict} exit={r['code']} newly-failing={len(new)} :: {what}", flush=True)
        print(f"    {r['line']}", flush=True)
        for name in new[:8]:
            print(f"    fails: {name[:300]}", flush=True)
        if verdict != "RED":
            print(f"    tail: {r['tail']}", flush=True)
    status = subprocess.run(["git", "status", "--short"], capture_output=True, text=True).stdout
    print("RESTORED" if status.strip() == "" else f"TREE NOT CLEAN: {status.strip()}", flush=True)


if __name__ == "__main__":
    main()
