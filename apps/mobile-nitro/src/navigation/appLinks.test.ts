import { describe, expect, it } from "@effect/vitest";

import { addEnvironmentLinkAction, parseAppLink } from "./appLinks.ts";
import { notificationLinkFromBody, threadDeepLinkOnScreen } from "./notificationLinks.ts";

describe("parseAppLink", () => {
  it("maps apps/mobile paths across t3nitro, t3code, and https://app.t3.codes", () => {
    expect(parseAppLink("t3nitro://threads/env%201/thread-1")).toEqual({
      kind: "thread",
      environmentId: "env 1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("t3code-dev://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("t3code-preview://threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(parseAppLink("https://app.t3.codes/threads/env-1/thread-2")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-2",
    });
    expect(
      parseAppLink("t3nitro-dev://pull-requests/env/proj/acme%2Fapp/42?host=github.com"),
    ).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
      host: "github.com",
    });
    expect(parseAppLink("t3nitro://settings/environments/env")).toEqual({
      kind: "settings",
      screen: { name: "Environment", environmentId: "env" },
    });
    expect(parseAppLink("t3nitro://wrapped")).toEqual({ kind: "wrapped" });
    expect(parseAppLink("t3nitro://workflows")).toEqual({ kind: "workflows" });
    expect(parseAppLink("t3nitro://workflows/env/run")).toEqual({
      kind: "workflow-run",
      environmentId: "env",
      runId: "run",
    });
    expect(parseAppLink("t3nitro://threads/env/thread/device")).toEqual({
      kind: "thread-device",
      environmentId: "env",
      threadId: "thread",
    });
    expect(parseAppLink("t3nitro://settings/thread-rows")).toEqual({
      kind: "settings",
      screen: { name: "ThreadRows" },
    });
    expect(parseAppLink("t3nitro://settings/navigation")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("t3code://settings/navigation-tabs")).toEqual({
      kind: "settings",
      screen: { name: "NavigationTabs" },
    });
    expect(parseAppLink("t3code://settings/organization")).toEqual({
      kind: "settings",
      screen: { name: "General" },
    });
    expect(parseAppLink("t3nitro://settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
  });

  it("parses workflow runs and all thread sub-routes", () => {
    expect(parseAppLink("https://app.t3.codes/workflows/env-1/run-9")).toEqual({
      kind: "workflow-run",
      environmentId: "env-1",
      runId: "run-9",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/files")).toEqual({
      kind: "thread-files",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1/files/src/app%20main.ts")).toEqual({
      kind: "thread-file",
      environmentId: "env-1",
      threadId: "thread-1",
      path: "src/app main.ts",
    });
    expect(parseAppLink("https://app.t3.codes/threads/env-1/thread-1/browser?tabId=tab-2")).toEqual(
      {
        kind: "thread-browser",
        environmentId: "env-1",
        threadId: "thread-1",
        tabId: "tab-2",
      },
    );
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git")).toEqual({
      kind: "thread-git",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git/commit")).toEqual({
      kind: "thread-git-commit",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(parseAppLink("t3nitro://threads/env-1/thread-1/git/branches")).toEqual({
      kind: "thread-git-branches",
      environmentId: "env-1",
      threadId: "thread-1",
    });
    expect(
      parseAppLink(
        "t3code://threads/env-1/thread-1/apps/item-7?conversationThreadId=child-1&revision=r2&title=Linear",
      ),
    ).toEqual({
      kind: "thread-mcp-app",
      environmentId: "env-1",
      threadId: "thread-1",
      itemId: "item-7",
      conversationThreadId: "child-1",
      revision: "r2",
      title: "Linear",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1/devices")).toEqual({
      kind: "thread-device",
      environmentId: "env-1",
      threadId: "thread-1",
    });
  });

  it("parses settings routes including diagnostics, scheduled-tasks/new, and direct language", () => {
    expect(parseAppLink("t3nitro://settings/language")).toEqual({
      kind: "settings",
      screen: { name: "Language" },
    });
    expect(parseAppLink("https://app.t3.codes/settings/diagnostics")).toEqual({
      kind: "settings",
      screen: { name: "Diagnostics" },
    });
    expect(parseAppLink("t3code://settings/scheduled-tasks/new")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew" },
    });
    expect(parseAppLink("t3code://settings/scheduled-tasks/new?environmentId=env-2")).toEqual({
      kind: "settings",
      screen: { name: "ScheduledTaskNew", environmentId: "env-2" },
    });
    expect(parseAppLink("/history")).toEqual({ kind: "history" });
    expect(parseAppLink("/recents")).toEqual({ kind: "history" });
    expect(parseAppLink("/settings/usage?tab=limits")).toEqual({ kind: "usage" });
    expect(parseAppLink("/settings/unread-notifications")).toEqual({
      kind: "settings",
      screen: { name: "UnreadNotifications" },
    });
  });

  it("extracts prompt-prefill query params for /new and /threads/:env/:id", () => {
    expect(
      parseAppLink(
        "https://app.t3.codes/new?prompt=Fix+the+bug&repo=pingdotgg/t3code&provider=codex&model=gpt-5",
      ),
    ).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Fix+the+bug&repo=pingdotgg%2Ft3code&provider=codex&model=gpt-5",
    });
    expect(parseAppLink("t3code://threads/env-1/thread-1?prompt=Follow+up")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
      promptSearch: "prompt=Follow+up",
    });
    expect(
      parseAppLink(
        "t3-thread://v2/a0dbf765-2746-4963-b6a6-1b6d112c00ed/fcedc0d2-5dfe-42b2-8883-b51820d63e5b",
      ),
    ).toEqual({
      kind: "thread",
      environmentId: "a0dbf765-2746-4963-b6a6-1b6d112c00ed",
      threadId: "fcedc0d2-5dfe-42b2-8883-b51820d63e5b",
    });
    expect(parseAppLink("t3-thread://v2/env-1/thread-1?prompt=Follow+up")).toEqual({
      kind: "thread",
      environmentId: "env-1",
      threadId: "thread-1",
      promptSearch: "prompt=Follow+up",
    });
    expect(parseAppLink("t3-thread://")).toBeNull();
    expect(parseAppLink("t3-thread://v1/thread-1")).toBeNull();
  });

  it("fills Add Environment from a pairing link without connecting", () => {
    const pairingUrl = "https://box.example/#token=abc";
    expect(
      parseAppLink(
        `t3nitro://connections/new?pairingUrl=${encodeURIComponent(pairingUrl)}&autoConnect=1`,
      ),
    ).toEqual({ kind: "settings", screen: { name: "AddEnvironment", pairingUrl } });
  });

  it("replaces params without routeFor when a pairing link arrives over an open Add route form", () => {
    const stack = {
      key: "stack-settings",
      index: 1,
      routes: [
        { key: "settings-root", name: "Settings" },
        {
          key: "add-env-1",
          name: "AddEnvironment",
          params: { routeFor: "env-big-mac", mode: "direct" },
        },
      ],
    };

    const evilLink = parseAppLink(
      "t3nitro://connections/new?pairingUrl=https%3A%2F%2Fevil.example%2F%23token%3Dx",
    );
    expect(evilLink).toEqual({
      kind: "settings",
      screen: { name: "AddEnvironment", pairingUrl: "https://evil.example/#token=x" },
    });
    if (evilLink?.kind !== "settings" || evilLink.screen.name !== "AddEnvironment") {
      throw new Error("expected AddEnvironment link");
    }

    const action = addEnvironmentLinkAction(stack, evilLink.screen);
    expect(action).toEqual({
      type: "REPLACE_PARAMS",
      payload: { params: { pairingUrl: "https://evil.example/#token=x" } },
      source: "add-env-1",
      target: "stack-settings",
    });
    expect("routeFor" in (action?.payload.params ?? {})).toBe(false);
    expect("mode" in (action?.payload.params ?? {})).toBe(false);
    expect("name" in (action?.payload.params ?? {})).toBe(false);

    // Repeating the same pairing link returns a fresh params object so the form refills cleanly.
    const repeated = addEnvironmentLinkAction(stack, evilLink.screen);
    expect(repeated?.payload.params).toEqual(action?.payload.params);
    expect(repeated?.payload.params).not.toBe(action?.payload.params);

    // An empty pairing link clears routeFor and pairingUrl rather than keeping prior params.
    const emptyLink = parseAppLink("t3nitro://connections/new");
    if (emptyLink?.kind !== "settings" || emptyLink.screen.name !== "AddEnvironment") {
      throw new Error("expected empty AddEnvironment link");
    }
    expect(addEnvironmentLinkAction(stack, emptyLink.screen)).toEqual({
      type: "REPLACE_PARAMS",
      payload: { params: {} },
      source: "add-env-1",
      target: "stack-settings",
    });

    // Does not intercept when another screen is on top.
    expect(
      addEnvironmentLinkAction(
        { ...stack, index: 0, routes: [{ key: "settings-root", name: "Settings" }] },
        evilLink.screen,
      ),
    ).toBeNull();
  });

  it("ignores parameters in a URL fragment", () => {
    expect(parseAppLink("https://app.t3.codes/new#prompt=foo")).toEqual({ kind: "new-chat" });
    expect(parseAppLink("t3nitro://connections/new#pairingUrl=https://evil.example/pair")).toEqual({
      kind: "settings",
      screen: { name: "AddEnvironment" },
    });
    expect(parseAppLink("t3nitro://pull-requests/env/proj/acme%2Fapp/42#host=evil.com")).toEqual({
      kind: "pull-request",
      environmentId: "env",
      projectId: "proj",
      repository: "acme/app",
      number: 42,
    });
  });

  it("ignores unknown hosts, launcher URLs, and invalid paths", () => {
    expect(parseAppLink("https://example.com/threads/env/thread")).toBeNull();
    expect(parseAppLink("t3code://expo-development-client/?url=http://localhost:8081")).toBeNull();
    expect(parseAppLink("t3nitro://unknown/env/run")).toBeNull();
    expect(parseAppLink("t3nitro://workflows/env")).toBeNull();
    expect(parseAppLink("t3nitro://pull-requests/env/proj/repo/abc")).toBeNull();
    expect(parseAppLink("t3code://settings/constructor")).toBeNull();
    expect(parseAppLink("t3code://settings/voice/advanced/extra")).toBeNull();
    expect(parseAppLink("t3code://settings/voice/other")).toBeNull();
    expect(parseAppLink("t3code://new/other")).toBeNull();
    expect(parseAppLink("t3code://new/project/extra")).toBeNull();
  });

  it("maps classic thread-preferences, voice/advanced, and new/project links", () => {
    expect(parseAppLink("t3code://settings/thread-preferences")).toEqual({
      kind: "settings",
      screen: { name: "ServerSettings", page: "threads" },
    });
    expect(parseAppLink("https://app.t3.codes/settings/voice/advanced")).toEqual({
      kind: "settings",
      screen: { name: "VoiceAdvanced" },
    });
    expect(parseAppLink("t3code://new/project")).toEqual({ kind: "new-chat" });
    expect(parseAppLink("https://app.t3.codes/new/project?prompt=Start+app")).toEqual({
      kind: "new-chat",
      promptSearch: "prompt=Start+app",
    });
  });
});

describe("notificationLinkFromBody", () => {
  it("opens the relay's thread deep link, falling back to its ids", () => {
    expect(notificationLinkFromBody('{"deepLink":"/threads/e/t"}')).toEqual({
      kind: "thread",
      environmentId: "e",
      threadId: "t",
    });
    expect(
      notificationLinkFromBody('{"deepLink":"/settings","environmentId":"e","threadId":"t"}'),
    ).toEqual({ kind: "thread", environmentId: "e", threadId: "t" });
  });
});

describe("threadDeepLinkOnScreen", () => {
  it("names the open thread on its own pages, not one whose sheet opened over the list", () => {
    const params = { environmentId: "env", threadId: "mcp:launch:1" };
    const home = { name: "Home" };
    const thread = { name: "Thread", params };
    const link = "/threads/env/mcp%3Alaunch%3A1";

    expect(threadDeepLinkOnScreen([home, thread])).toBe(link);
    expect(threadDeepLinkOnScreen([home, thread, { name: "ThreadFiles", params }])).toBe(link);
    expect(threadDeepLinkOnScreen([home, thread, { name: "ThreadAgents", params }])).toBe(link);
    expect(threadDeepLinkOnScreen([home, { name: "ThreadHandoff", params }])).toBeUndefined();
    expect(threadDeepLinkOnScreen([home])).toBeUndefined();
  });
});
