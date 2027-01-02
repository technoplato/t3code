// oxlint-disable effecttsgo/node-builtin-import -- The log is a file on this machine.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it as vitestIt } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as RemoteOpenService from "../remoteOpen/RemoteOpenService.ts";
import {
  appendRemoteControlLog,
  checkHidIdleGate,
  clampTimeoutMs,
  isCuaToolMutatingForeground,
  layer as remoteControlLayer,
  resolveDesktopControlSocketPath,
} from "./RemoteControlHttp.ts";

describe("RemoteControlHttp", () => {
  vitestIt("allows read-only and virtual-display CUA tools even when HID is active", () => {
    expect(isCuaToolMutatingForeground("check_permissions")).toBe(false);
    expect(isCuaToolMutatingForeground("get_screen_size")).toBe(false);
    expect(isCuaToolMutatingForeground("agent_display")).toBe(false);
    expect(isCuaToolMutatingForeground("click")).toBe(true);

    expect(checkHidIdleGate({ tool: "get_screen_size", idleSeconds: 12 })).toEqual({
      allowed: true,
    });
    expect(checkHidIdleGate({ tool: "agent_display", idleSeconds: 5 })).toEqual({ allowed: true });
  });

  vitestIt(
    "enforces the 15-minute HID idle gate on mutating CUA tools unless explicitly requested",
    () => {
      const blocked = checkHidIdleGate({ tool: "click", idleSeconds: 120 });
      expect(blocked.allowed).toBe(false);

      expect(
        checkHidIdleGate({ tool: "click", idleSeconds: 120, explicitUserRequest: true }),
      ).toEqual({ allowed: true });
      expect(checkHidIdleGate({ tool: "click", idleSeconds: 950 })).toEqual({ allowed: true });
      expect(checkHidIdleGate({ tool: "click", idleSeconds: null }).allowed).toBe(false);
    },
  );

  vitestIt("keeps a week of callers", () => {
    const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-remote-log-"));
    try {
      const entry = {
        route: "cua" as const,
        command: "click",
        allowed: false,
        idleSeconds: 12,
        explicitUserRequest: false,
        callerAddress: "127.0.0.1",
        callerAgent: "node",
        sessionId: "session",
      };
      const days = ["2026-12-01", "2026-12-07", "2026-12-08", "2026-12-14"];
      for (const day of days) {
        appendRemoteControlLog(stateDir, { ...entry, at: `${day}T12:00:00.000Z` });
      }
      const log = NodeFS.readFileSync(NodePath.join(stateDir, "remote-control-log.jsonl"), "utf8");
      const kept = log
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as typeof entry);
      expect(kept).toEqual(
        ["2026-12-07", "2026-12-08", "2026-12-14"].map((day) => ({
          ...entry,
          at: `${day}T12:00:00.000Z`,
        })),
      );
    } finally {
      NodeFS.rmSync(stateDir, { recursive: true, force: true });
    }
  });

  vitestIt("clamps timeouts and resolves deterministic desktop control socket paths", () => {
    expect(clampTimeoutMs(undefined, 15_000)).toBe(15_000);
    expect(clampTimeoutMs(100, 15_000)).toBe(1_000);
    expect(clampTimeoutMs(999_999, 15_000)).toBe(120_000);

    const sockA = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    const sockB = resolveDesktopControlSocketPath("/tmp/example-t3-state");
    expect(sockA).toBe(sockB);
    expect(sockA).toMatch(/\.sock$/);
  });

  effectIt.effect(
    "serves GET /api/remote-control/dictation-status on direct loopback and rejects rebound, proxied and cf-ray requests",
    () =>
      Effect.gen(function* () {
        const snapshot = {
          version: 1 as const,
          updatedAtMs: 1_800_000_000_000,
          serverPid: 4242,
          activeSpeechStreams: 1,
          devices: {
            iphone: {
              active: true,
              phase: "recording" as const,
              clientId: "mobile-iphone-1",
              startedAtMs: 1_799_999_990_000,
              leaseExpiresAtMs: 1_800_000_045_000,
            },
          },
        };
        let authAttempts = 0;
        const fakeRemoteOpen = {
          ...RemoteOpenService.RemoteOpenService.defaultValue(),
          getDictationStatus: Effect.succeed(snapshot),
        };
        const requestContext = Context.make(ServerConfig.ServerConfig, {
          stateDir: NodeOS.tmpdir(),
        } as ServerConfig.ServerConfig["Service"]).pipe(
          Context.add(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: () => {
              authAttempts += 1;
              return Effect.fail(new Error("auth-required") as never);
            },
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
        );

        const makeReq = (remoteAddress: string, headers: Record<string, string> = {}) => {
          const webReq = new Request("http://127.0.0.1:3773/api/remote-control/dictation-status", {
            method: "GET",
            headers: { host: "127.0.0.1:3773", ...headers },
          });
          Object.defineProperty(webReq, "remoteAddress", { value: remoteAddress });
          return webReq;
        };

        yield* Effect.acquireUseRelease(
          // Provided to the layer and not to the request, as server.ts does.
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              remoteControlLayer.pipe(
                Layer.provide(Layer.succeed(RemoteOpenService.RemoteOpenService, fakeRemoteOpen)),
              ),
              { disableLogger: true },
            ),
          ),
          ({ handler }) =>
            Effect.promise(async () => {
              // Direct loopback without Origin/Sec-Fetch-Site succeeds without interactive auth.
              const loopbackResponse = await handler(makeReq("127.0.0.1"), requestContext);
              expect(loopbackResponse.status).toBe(200);
              expect(await loopbackResponse.json()).toMatchObject({ ok: true, ...snapshot });
              expect(authAttempts).toBe(0);

              // Browser-originated request even on loopback requires operate auth (CSRF protection).
              const originResponse = await handler(
                makeReq("127.0.0.1", { origin: "https://evil.example" }),
                requestContext,
              );
              expect(originResponse.status).not.toBe(200);
              expect(authAttempts).toBe(1);

              // A rebound DNS name reaches the loopback socket but still names itself in Host.
              for (const [index, host] of [
                "evil.example:3773",
                "localhost.evil.example",
                "127.0.0.1@evil.example",
                "",
              ].entries()) {
                const reboundResponse = await handler(
                  makeReq("127.0.0.1", { host }),
                  requestContext,
                );
                expect(reboundResponse.status, host).not.toBe(200);
                expect(authAttempts, host).toBe(2 + index);
              }
              for (const host of ["localhost:3773", "[::1]:3773", "LOCALHOST"]) {
                const localResponse = await handler(makeReq("127.0.0.1", { host }), requestContext);
                expect(localResponse.status, host).toBe(200);
              }

              // Cloudflare Tunnel / non-direct requests are always forbidden (403).
              const cfResponse = await handler(
                makeReq("127.0.0.1", { "cf-ray": "abc123" }),
                requestContext,
              );
              expect(cfResponse.status).toBe(403);

              // Non-private internet IP is forbidden (403).
              const publicResponse = await handler(makeReq("203.0.113.10"), requestContext);
              expect(publicResponse.status).toBe(403);
            }),
          ({ dispose }) => Effect.promise(() => dispose()),
        );
      }),
  );
});
