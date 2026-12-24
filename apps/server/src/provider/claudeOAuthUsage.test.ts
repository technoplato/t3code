import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import * as ClaudeOAuthUsage from "./claudeOAuthUsage.ts";
import { claudeUsageResponseToLimits } from "./claudeUsageLimits.ts";

describe("claudeOAuthUsage pure helpers", () => {
  it("computes deterministic macOS Keychain service names for default and custom config dirs", () => {
    const customNames = ClaudeOAuthUsage.claudeMacKeychainServiceNames(
      "/Users/example/.claude-alt",
      false,
    );
    expect(customNames).toHaveLength(1);
    expect(customNames[0]).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);

    const defaultNames = ClaudeOAuthUsage.claudeMacKeychainServiceNames(
      "/Users/example/.claude",
      true,
    );
    expect(defaultNames).toEqual([
      "Claude Code-credentials",
      `Claude Code-credentials-${ClaudeOAuthUsage.claudeKeychainServiceSuffix("/Users/example/.claude")}`,
    ]);
  });

  it("maps rateLimitTier and subscriptionType to Claude subscription identifiers", () => {
    expect(
      ClaudeOAuthUsage.claudeOAuthSubscriptionType({
        subscriptionType: "max",
        rateLimitTier: "default_claude_max_20x",
      }),
    ).toBe("claudemax20xsubscription");
    expect(
      ClaudeOAuthUsage.claudeOAuthSubscriptionType({
        subscriptionType: "max",
        rateLimitTier: "default_claude_max_5x",
      }),
    ).toBe("claudemax5xsubscription");
    expect(
      ClaudeOAuthUsage.claudeOAuthSubscriptionType({
        subscriptionType: "pro",
        rateLimitTier: undefined,
      }),
    ).toBe("pro");
  });

  it("maps direct OAuth usage JSON including weekly_scoped model limits and cedar_ember reset credits", () => {
    const nowMs = Date.parse("2026-12-24T15:00:00.000Z");
    const mapped = ClaudeOAuthUsage.mapDirectOAuthUsageResponse(
      {
        five_hour: { utilization: 18, resets_at: "2026-12-24T19:00:00+00:00" },
        seven_day: { utilization: 42.5, resets_at: "2026-12-28T04:00:00+00:00" },
        limits: [
          {
            kind: "weekly_scoped",
            group: "weekly",
            percent: 61,
            percent_precise: 61.25,
            resets_at: "2026-12-28T04:00:00+00:00",
            scope: { model: { display_name: "Fable" } },
          },
          {
            kind: "session",
            percent: 18,
            resets_at: "2026-12-24T19:00:00+00:00",
          },
        ],
        extra_usage: {
          is_enabled: true,
          monthly_limit: 5000,
          used_credits: 1250,
          utilization: 25,
        },
        cedar_ember: {
          eligible: true,
          next_grant_id: "launch-2610-fable-6mo",
          grants: [
            {
              id: "launch-2610-fable-6mo",
              resets_left: 1,
              usable_now: true,
              gives_back_weekly: true,
              ends_at: "2027-03-01T00:00:00Z",
            },
          ],
        },
      },
      nowMs,
    );

    const { limits, names } = claudeUsageResponseToLimits({
      response: mapped.usage,
      checkedAt: "2026-12-24T15:00:00.000Z",
    });
    expect(names.overageIncluded).toBe("Fable");
    expect(limits.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 18,
        windowDurationMins: 300,
        resetsAt: "2026-12-24T19:00:00.000Z",
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 42.5,
        windowDurationMins: 10080,
        resetsAt: "2026-12-28T04:00:00.000Z",
      },
      {
        id: "seven_day_fable",
        kind: "weekly",
        label: "Fable",
        usedPercent: 61.25,
        windowDurationMins: 10080,
        resetsAt: "2026-12-28T04:00:00.000Z",
      },
      {
        id: "monthly_spend",
        kind: "monthly",
        label: "Monthly spend",
        usedPercent: 25,
      },
    ]);
    expect(mapped.resetCredits).toMatchObject({
      availableCount: 1,
      nextCreditId: "launch-2610-fable-6mo",
    });
  });
});

effectIt.layer(NodeServices.layer)("readClaudeDirectOAuthUsage", (it) => {
  it.effect("reads live usage directly from Anthropic OAuth API without spawning the CLI", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-24T15:00:00.000Z"));
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(configDir, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "sk-ant-oat-fresh-token",
            expiresAt: nowMs + 60 * 60 * 1000,
            subscriptionType: "max",
            rateLimitTier: "default_claude_max_20x",
          },
        }),
      );
      const accountConfigPath = path.join(configDir, ".claude.json");
      yield* fs.writeFileString(
        accountConfigPath,
        JSON.stringify({
          oauthAccount: {
            emailAddress: "user@example.com",
            organizationUuid: "org-123",
          },
        }),
      );

      const client = HttpClient.make((request) => {
        expect(request.method).toBe("GET");
        expect(request.url).toBe("https://api.anthropic.com/api/oauth/usage");
        expect(UrlParams.toString(request.urlParams)).toBe("cedar_ember=1");
        expect(request.headers.authorization).toBe("Bearer sk-ant-oat-fresh-token");
        expect(request.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
        expect(request.headers["user-agent"]).toBe("claude-cli/2.1.354 (external, cli)");
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              five_hour: { utilization: 11, resets_at: "2026-12-24T20:00:00Z" },
              seven_day: { utilization: 27, resets_at: "2026-12-29T00:00:00Z" },
            }),
          ),
        );
      });

      const reading = yield* ClaudeOAuthUsage.readClaudeDirectOAuthUsage({
        configDir,
        accountConfigPath,
        isDefaultHome: false,
        version: "2.1.354",
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(reading).toBeDefined();
      expect(reading?.email).toBe("user@example.com");
      expect(reading?.workspaceId).toBe("org-123");
      expect(reading?.subscriptionType).toBe("claudemax20xsubscription");
      expect(reading?.usage.rate_limits_available).toBe(true);
      expect(reading?.usage.rate_limits?.five_hour?.utilization).toBe(11);
      expect(reading?.usage.rate_limits?.seven_day?.utilization).toBe(27);
    }),
  );

  it.effect(
    "returns undefined when the OAuth token is expired so CLI fallback can refresh it",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-24T15:00:00.000Z"));
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const configDir = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(configDir, ".credentials.json"),
          JSON.stringify({
            claudeAiOauth: {
              accessToken: "sk-ant-oat-expired-token",
              expiresAt: nowMs - 1000,
            },
          }),
        );
        let called = false;
        const client = HttpClient.make((request) => {
          called = true;
          return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({})));
        });

        const reading = yield* ClaudeOAuthUsage.readClaudeDirectOAuthUsage({
          configDir,
          accountConfigPath: path.join(configDir, ".claude.json"),
          isDefaultHome: false,
          version: "2.1.354",
        }).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HttpClient.HttpClient, client),
        );

        expect(reading).toBeUndefined();
        expect(called).toBe(false);
      }),
  );

  it.effect("returns undefined cleanly on HTTP 401 so caller falls back to CLI", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-24T15:00:00.000Z"));
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(configDir, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "sk-ant-oat-revoked",
            expiresAt: nowMs + 3_600_000,
          },
        }),
      );
      const client = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))),
      );

      const reading = yield* ClaudeOAuthUsage.readClaudeDirectOAuthUsage({
        configDir,
        accountConfigPath: path.join(configDir, ".claude.json"),
        isDefaultHome: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(reading).toBeUndefined();
    }),
  );
});
