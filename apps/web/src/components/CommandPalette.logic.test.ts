import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { Thread } from "../types";
import { makeThreadFixture } from "../test-fixtures";
import {
  buildNestedSearchItems,
  buildProjectActionItems,
  buildRootGroups,
  buildThreadActionItems,
  enumerateCommandPaletteItems,
  filterCommandPaletteGroups,
  isRebindableCommandPaletteItem,
  reduceCommandPaletteUiState,
  resolveAddProjectEntry,
  createCommandPaletteSearchState,
  reduceCommandPaletteSearchState,
  type CommandPaletteUiState,
} from "./CommandPalette.logic";

describe("reduceCommandPaletteUiState", () => {
  it("starts a new session when a shortcut replaces the active mode", () => {
    let state: CommandPaletteUiState = {
      open: false,
      mode: "command",
      openIntent: null,
      session: 0,
    };
    state = reduceCommandPaletteUiState(state, { _tag: "OpenNewThreadIn" });
    expect(state).toMatchObject({ open: true, openIntent: { kind: "new-thread-in" }, session: 1 });
    state = reduceCommandPaletteUiState(state, { _tag: "ToggleMode", mode: "files" });
    expect(state).toMatchObject({ mode: "files", openIntent: null, session: 2 });
    state = reduceCommandPaletteUiState(state, { _tag: "OpenAddProject" });
    expect(state).toMatchObject({
      mode: "command",
      openIntent: { kind: "add-project" },
      session: 3,
    });
  });
});

describe("isRebindableCommandPaletteItem", () => {
  it("allows action shortcuts and rejects positional thread jump badges", () => {
    const [enumeratedThread] = enumerateCommandPaletteItems([
      {
        kind: "action",
        value: "thread:local:t1",
        threadRef: { environmentId: LOCAL_ENVIRONMENT_ID, threadId: ThreadId.make("t1") },
        title: "Recent thread",
        searchTerms: ["Recent thread"],
        icon: null,
        run: async () => undefined,
      },
    ]);
    expect(enumeratedThread?.shortcutCommand).toBe("thread.jump.1");
    expect(isRebindableCommandPaletteItem(enumeratedThread ?? null)).toBe(false);

    expect(
      isRebindableCommandPaletteItem({
        kind: "action",
        value: "action:new-window",
        title: "New window",
        searchTerms: ["new window"],
        icon: null,
        shortcutCommand: "window.new",
        run: async () => undefined,
      }),
    ).toBe(true);
  });
});

describe("resolveAddProjectEntry", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");

  it("asks for an environment when there is a choice or no connected default", () => {
    expect(
      resolveAddProjectEntry([{ environmentId: local }, { environmentId: remote }], local),
    ).toEqual({ kind: "choose-environment" });
    expect(resolveAddProjectEntry([{ environmentId: local }], null)).toEqual({
      kind: "choose-environment",
    });
  });
});

const LOCAL_ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const PROJECT_ID = ProjectId.make("project-1");

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: LOCAL_ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-01T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-01T00:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("buildNestedSearchItems", () => {
  // regression: "Hide thinking" lost its first letters to the submenu's prefix and read "ing"
  it("gives a prefix only to titles that start with it", () => {
    const child = (value: string, title: string, nestedTitle?: string) => ({
      kind: "action" as const,
      value,
      title,
      ...(nestedTitle === undefined ? {} : { nestedTitle }),
      searchTerms: [title],
      icon: null,
      run: async () => undefined,
    });
    const items = buildNestedSearchItems(
      [
        {
          kind: "submenu",
          value: "thinking",
          title: "Thinking",
          searchTerms: [],
          icon: null,
          addonIcon: null,
          groups: [
            {
              value: "thinking",
              label: "Thinking",
              items: [child("hidden", "Hidden", "Hide thinking"), child("other", "Other")],
            },
          ],
        },
      ],
      "hide",
    );
    expect(items.map(({ title, titlePrefix }) => ({ title, titlePrefix }))).toEqual([
      { title: "Hide thinking", titlePrefix: undefined },
      { title: "Thinking: Other", titlePrefix: "Thinking: " },
    ]);
  });

  it("omits items marked excludeFromNestedSearch and clears keepOpen on surfaced submenu actions", () => {
    const items = buildNestedSearchItems(
      [
        {
          kind: "submenu",
          value: "action:unread-notifications",
          title: "Show unread notifications",
          searchTerms: [],
          icon: null,
          addonIcon: null,
          groups: [
            {
              value: "unread-notifications:completed",
              label: "Completed & failed",
              items: [
                {
                  kind: "action",
                  value: "unread-notification:local:t1",
                  title: "Refactor auth",
                  searchTerms: ["Refactor auth"],
                  icon: null,
                  excludeFromNestedSearch: true,
                  run: async () => undefined,
                },
              ],
            },
            {
              value: "unread-notifications:actions",
              label: "Actions",
              items: [
                {
                  kind: "action",
                  value: "unread-notifications:mark-all-read",
                  title: "Mark all read",
                  nestedTitle: "Mark all notifications read",
                  searchTerms: ["mark all read"],
                  icon: null,
                  keepOpen: true,
                  run: async () => undefined,
                },
              ],
            },
          ],
        },
      ],
      "mark all",
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("Mark all notifications read");
    expect(items[0]?.keepOpen).toBeUndefined();
  });
});

describe("buildThreadActionItems", () => {
  it("keeps threads apart when two environments share a thread ID", async () => {
    const local = makeThread();
    const remote = makeThread({ environmentId: EnvironmentId.make("remote-copy") });
    const runThread = vi.fn(async () => {});
    const items = buildThreadActionItems({
      threads: [local, remote],
      activeThread: remote,
      projectByKey: new Map([
        [`${local.environmentId}:${local.projectId}`, { title: "Local project" }],
        [`${remote.environmentId}:${remote.projectId}`, { title: "Remote project" }],
      ]),
      icon: null,
      runThread,
    });
    expect(new Set(items.map((item) => item.value)).size).toBe(2);
    const remoteItem = items.find((item) => item.description === "Remote project · Current thread");
    await remoteItem?.run();
    expect(runThread).toHaveBeenCalledWith(remote);
  });

  it("opens a new window only where the caller can make one", () => {
    const thread = makeThread();
    const input = { threads: [thread], projectByKey: new Map(), icon: null };
    const runThread = vi.fn(async () => {});
    const runThreadInNewWindow = vi.fn();
    const onOpened = vi.fn();

    const [withoutWindows] = buildThreadActionItems({ ...input, runThread });
    expect(withoutWindows?.runInNewWindow).toBeUndefined();

    const [withWindows] = buildThreadActionItems({ ...input, runThread, runThreadInNewWindow });
    withWindows?.runInNewWindow?.(onOpened);
    expect(runThreadInNewWindow).toHaveBeenCalledWith(thread, onOpened);
    expect(runThread).not.toHaveBeenCalled();
  });

  it("ranks thread title matches ahead of contextual project-name matches", () => {
    const threadItems = buildThreadActionItems({
      threads: [
        makeThread({
          id: ThreadId.make("thread-context-match"),
          title: "Fix navbar spacing",
          updatedAt: "2026-03-20T00:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-title-match"),
          title: "Project kickoff notes",
          createdAt: "2026-03-02T00:00:00.000Z",
          updatedAt: "2026-03-19T00:00:00.000Z",
        }),
      ],
      projectByKey: new Map([[`${LOCAL_ENVIRONMENT_ID}:${PROJECT_ID}`, { title: "Project" }]]),
      icon: null,
      runThread: async (_thread) => undefined,
    });

    const groups = filterCommandPaletteGroups({
      activeGroups: [],
      query: "project",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: threadItems,
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.value).toBe("threads-search");
    expect(groups[0]?.items.map((item) => item.value)).toEqual([
      "thread:environment-local:thread-title-match",
      "thread:environment-local:thread-context-match",
    ]);
  });

  it("searches submenu options from the root and from a submenu with no match", () => {
    const action = (value: string, title: string) => ({
      kind: "action" as const,
      value,
      searchTerms: [title],
      title,
      icon: null,
      run: async () => undefined,
    });
    const projects = [action("new-thread-in:t3code", "t3code"), action("new-thread-in:web", "web")];
    const newThreadIn = {
      kind: "submenu" as const,
      value: "action:new-thread-in",
      searchTerms: ["new thread"],
      title: "New thread in...",
      icon: null,
      addonIcon: null,
      groups: [{ value: "projects", label: "Projects", items: projects }],
    };
    const thinkingSubmenu = {
      kind: "submenu" as const,
      value: "action:thread-thinking",
      searchTerms: ["thinking", "reasoning"],
      title: "Thinking",
      icon: null,
      addonIcon: null,
      groups: [
        {
          value: "this-thread",
          label: "This thread",
          items: [
            {
              kind: "action" as const,
              value: "thread-thinking:expanded",
              searchTerms: ["expand thinking", "expanded"],
              title: "Expanded",
              nestedTitle: "Expand thinking",
              icon: null,
              run: async () => undefined,
            },
          ],
        },
      ],
    };
    const addProject = action("action:add-project", "Add project");
    const rootGroups = [
      { value: "actions", label: "Actions", items: [newThreadIn, thinkingSubmenu, addProject] },
    ];
    const search = (query: string, isInSubmenu: boolean) =>
      filterCommandPaletteGroups({
        activeGroups: isInSubmenu ? newThreadIn.groups : rootGroups,
        query,
        isInSubmenu,
        allOptions: {
          rootGroups,
          nestedItems: buildNestedSearchItems([newThreadIn, thinkingSubmenu, addProject], query),
        },
        projectSearchItems: [],
        threadSearchItems: [
          ...buildThreadActionItems({
            threads: [makeThread({ title: "Thread about t3code" })],
            projectByKey: new Map(),
            icon: null,
            runThread: async () => undefined,
          }),
        ],
      }).map((group) => [group.label, group.items.map((item) => item.title)]);

    expect(search("new thread in t3code", false)[0]).toEqual([
      "Suggestions",
      ["New thread in t3code"],
    ]);
    expect(search("expand thinking", false)[0]).toEqual(["Suggestions", ["Expand thinking"]]);
    expect(search("new thread", false).map(([label]) => label)).not.toContain("Suggestions");
    expect(search("t3", true)).toEqual([["Projects", ["t3code"]]]);
    expect(search("add project", true)).toEqual([["Actions", ["Add project"]]]);
  });

  it("lists message matches last, once, without moving the title matches above them", () => {
    const threads = [
      makeThread({ id: ThreadId.make("title"), title: "Disable Convex schema validation" }),
      makeThread({ id: ThreadId.make("message"), title: "Fix schema validation" }),
    ];
    const items = buildThreadActionItems({
      threads,
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });
    const filter = (threadMessageItems: typeof items) =>
      filterCommandPaletteGroups({
        activeGroups: [],
        query: "convex",
        isInSubmenu: false,
        projectSearchItems: [],
        threadSearchItems: items,
        threadMessageItems,
      }).map((group) => [group.label, group.items.map((item) => item.value)]);

    const before = filter([]);
    // The server matched both; the title match stays where it was.
    const after = filter([items[0]!, items[1]!].toReversed());
    expect(before).toEqual([["Threads", ["thread:environment-local:title"]]]);
    expect(after).toEqual([
      ["Threads", ["thread:environment-local:title"]],
      ["In messages", ["thread:environment-local:message"]],
    ]);
  });

  it("keeps an active thread first while its title is typed, above settings and actions", () => {
    const now = Date.parse("2026-10-23T00:00:00.000Z");
    const action = (value: string, title: string, searchTerms: string[] = [title]) => ({
      kind: "action" as const,
      value,
      searchTerms,
      title,
      icon: null,
      run: async () => undefined,
    });
    const threadSearchItems = buildThreadActionItems({
      threads: [
        makeThread({
          title: "Compaction prompt timing and cache age",
          latestUserMessageAt: "2026-10-11T00:00:00.000Z",
        }),
      ],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });
    const firstGroup = (query: string) =>
      filterCommandPaletteGroups({
        activeGroups: [
          { value: "actions", label: "Actions", items: [action("action:copy", "Copy thread ID")] },
        ],
        query,
        isInSubmenu: false,
        projectSearchItems: [],
        settingsSearchItems: [
          action("setting:compact", "Compact idle threads"),
          action("setting:providers", "Providers", ["Providers", "compatibility"]),
        ],
        threadSearchItems,
        now,
      })[0]?.label;

    for (const query of ["comp", "compa", "compac", "compact", "compacti", "compaction"]) {
      expect(firstGroup(query), query).toBe("Threads");
    }
  });

  it("orders groups by their best match, so a strong thread is not under a weak action", () => {
    const action = (value: string, title: string) => ({
      kind: "action" as const,
      value,
      searchTerms: [title],
      title,
      icon: null,
      run: async () => undefined,
    });
    const threadSearchItems = buildThreadActionItems({
      threads: [makeThread({ title: "Upgrade to pnpm 12" })],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });
    const labels = (query: string) =>
      filterCommandPaletteGroups({
        activeGroups: [
          { value: "actions", label: "Actions", items: [action("action:upload", "Upload file")] },
        ],
        query,
        isInSubmenu: false,
        projectSearchItems: [],
        threadSearchItems,
      }).map((group) => group.label);

    expect(labels("upgrade")).toEqual(["Threads"]);
    expect(labels("upl")).toEqual(["Actions"]);
    // A short query still finds a command by a keyword it equals.
    const prGroups = filterCommandPaletteGroups({
      activeGroups: [
        {
          value: "actions",
          label: "Actions",
          items: [
            {
              kind: "action",
              value: "action:open-prs",
              searchTerms: ["Open pull requests", "pr", "prs", "review"],
              title: "Open pull requests",
              icon: null,
              run: async () => undefined,
            },
            action("action:project", "Project settings"),
          ],
        },
      ],
      query: "pr",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: [],
    });
    expect(prGroups.flatMap((group) => group.items.map((item) => item.value))).toEqual([
      "action:open-prs",
      "action:project",
    ]);
    expect(labels("up")).toEqual(["Actions", "Threads"]);
    expect(labels("pnpm up")).toEqual(["Threads"]);
  });

  it("labels a thread by its latest run, not only its last message", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-04T00:01:00.000Z"));
    try {
      const [item] = buildThreadActionItems({
        threads: [
          makeThread({
            latestUserMessageAt: "2026-03-01T00:00:00.000Z",
            latestRun: {
              runId: RunId.make("run-1"),
              status: "completed",
              requestedAt: "2026-03-01T00:00:00.000Z",
              startedAt: "2026-03-01T00:00:00.000Z",
              completedAt: "2026-03-04T00:00:00.000Z",
              assistantMessageId: null,
            },
          }),
        ],
        projectByKey: new Map(),
        icon: null,
        runThread: async () => undefined,
      });

      expect(item?.timestamp).toBe("1m ago");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reuses a thread's search subject across builds", () => {
    const threads = [makeThread({ title: "Upgrade to pnpm 12" })];
    const build = () =>
      buildThreadActionItems({
        threads,
        projectByKey: new Map(),
        icon: null,
        runThread: async () => undefined,
      })[0]?.threadSearch;

    const subject = build();
    expect(subject?.title).toBe(threads[0]!.title);
    expect(build()).toBe(subject);
  });

  it("hides subagent threads and delegated tasks but keeps forks", () => {
    const parentId = ThreadId.make("parent");
    const delegatedId = ThreadId.make("delegated");
    const items = buildThreadActionItems({
      threads: [
        makeThread({ id: parentId, title: "Parent" }),
        makeThread({
          id: delegatedId,
          title: "Delegated task",
          delegatedFrom: {
            environmentId: LOCAL_ENVIRONMENT_ID,
            threadId: parentId,
            title: "Parent",
          },
        }),
        makeThread({
          id: ThreadId.make("subagent"),
          title: "Subagent",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        }),
        makeThread({
          id: ThreadId.make("fork"),
          title: "Fork",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "fork",
          },
        }),
      ],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });

    expect(items.map((item) => item.value).toSorted()).toEqual([
      "thread:environment-local:fork",
      "thread:environment-local:parent",
    ]);
  });

  it("ranks word-start title matches above newer mid-word matches", () => {
    const items = buildThreadActionItems({
      threads: [
        makeThread({
          id: ThreadId.make("mid-word"),
          title: "Fix oauth redirect",
          updatedAt: "2026-03-20T00:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("word-start"),
          title: "Clean up auth tokens",
          updatedAt: "2026-03-02T00:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("branch-word-start"),
          title: "Refactor login",
          branch: "feature/auth-cleanup",
          updatedAt: "2026-03-01T00:00:00.000Z",
        }),
      ],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });

    const groups = filterCommandPaletteGroups({
      activeGroups: [],
      query: "auth",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: items,
    });

    expect(groups[0]?.items.map((item) => item.value)).toEqual([
      "thread:environment-local:word-start",
      "thread:environment-local:branch-word-start",
      "thread:environment-local:mid-word",
    ]);
  });

  it("excludes orphan remote delegates and departed handoff copies even outside delegatedUnderParent", () => {
    const items = buildThreadActionItems({
      threads: [
        makeThread({ id: ThreadId.make("listed"), title: "Deploy fix" }),
        makeThread({
          id: ThreadId.make("orphan-delegate"),
          title: "Deploy fix",
          delegatedFrom: {
            environmentId: EnvironmentId.make("env-remote"),
            threadId: ThreadId.make("archived-parent"),
            title: "Deploy fix",
          },
        }),
        makeThread({
          id: ThreadId.make("departed-copy"),
          title: "Deploy fix",
          handoff: {
            handoffId: "h-1",
            state: "departed",
            environmentId: EnvironmentId.make("env-remote"),
            label: "Remote",
            threadId: ThreadId.make("continued"),
          },
        }),
      ],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });

    expect(items.map((item) => item.value)).toEqual(["thread:environment-local:listed"]);
  });

  it("strips home-directory prefixes from project search terms while preserving description", () => {
    const project = {
      id: PROJECT_ID,
      environmentId: LOCAL_ENVIRONMENT_ID,
      title: "Web App",
      displayName: "Web App",
      workspaceRoot: "/Users/theo/code/web-app",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      scripts: [],
    };
    const [item] = buildProjectActionItems({
      projects: [project],
      valuePrefix: "project",
      icon: () => null,
      runProject: async () => undefined,
    });

    expect(item?.description).toBe("/Users/theo/code/web-app");
    expect(item?.searchTerms).toContain("code/web-app");
    expect(item?.searchTerms.join(" ").toLowerCase()).not.toContain("theo");
    expect(item?.searchTerms.join(" ").toLowerCase()).not.toContain("users");
  });

  it("does not match scratch threads on the 'No project' placeholder title", () => {
    const scratchProjectId = ProjectId.make("scratch");
    const items = buildThreadActionItems({
      threads: [
        makeThread({
          id: ThreadId.make("scratch-1"),
          projectId: scratchProjectId,
          title: "Quick investigation",
        }),
      ],
      projectByKey: new Map([
        [`${LOCAL_ENVIRONMENT_ID}:${scratchProjectId}`, { title: "No project", isScratch: true }],
      ]),
      icon: null,
      runThread: async () => undefined,
    });

    const groups = filterCommandPaletteGroups({
      activeGroups: [],
      query: "project",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: items,
    });

    expect(groups).toEqual([]);
  });
});

it.each(["#10839", "https://github.com/pingdotgg/t3code/pull/10839"])(
  "finds linked threads from PR query %s",
  (query) => {
    const items = buildThreadActionItems({
      threads: [
        makeThread({
          title: "Implementation",
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 10839,
              url: "https://github.com/pingdotgg/t3code/pull/10839",
              source: "manual",
              linkedAt: "2026-09-08T00:00:00Z",
              snapshot: null,
              stack: null,
            },
          ],
        }),
        makeThread({ id: ThreadId.make("unrelated"), title: "Other work" }),
      ],
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });
    const groups = filterCommandPaletteGroups({
      activeGroups: [],
      query,
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: items,
    });
    expect(groups.flatMap((group) => group.items.map((item) => item.title))).toEqual([
      "Implementation",
    ]);
  },
);

describe("command palette search return", () => {
  const picker = { addonIcon: null, groups: [] };

  it("restores each parent query when backing out of nested pickers", () => {
    let state = createCommandPaletteSearchState(">new thread");
    state = reduceCommandPaletteSearchState(state, { type: "push", view: picker });
    expect(state.query).toBe("");
    state = reduceCommandPaletteSearchState(state, { type: "query", query: "remote project" });
    state = reduceCommandPaletteSearchState(state, {
      type: "push",
      view: { ...picker, initialQuery: "~/" },
    });
    expect(state.query).toBe("~/");

    state = reduceCommandPaletteSearchState(state, { type: "query", query: "" });
    state = reduceCommandPaletteSearchState(state, { type: "back" });
    expect(state.query).toBe("remote project");
    expect(state.views).toHaveLength(1);
    state = reduceCommandPaletteSearchState(state, { type: "back" });
    expect(state.query).toBe(">new thread");
    expect(state.views).toHaveLength(0);
  });
});

describe("command palette captain ranking and rebindability", () => {
  it("places Captains at the top of empty-query and search results without duplicates and makes captains rebindable", () => {
    const captainId = ThreadId.make(
      "mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529",
    );
    const chiefId = ThreadId.make("d9805f8b-3d92-469b-9e84-44ebf89b8cb4");
    const regularId = ThreadId.make("regular-t3");

    const threadItems = buildThreadActionItems({
      threads: [
        makeThread({
          id: captainId,
          title: "Captain T3",
          captain: { promotedAt: "2026-12-30T00:00:00.000Z", kind: "project" },
        }),
        makeThread({
          id: chiefId,
          title: "Chief T3",
          captain: { promotedAt: "2026-12-29T00:00:00.000Z", kind: "chief" },
        }),
        makeThread({
          id: regularId,
          title: "t3",
        }),
      ],
      activeThread: { environmentId: LOCAL_ENVIRONMENT_ID, id: captainId },
      projectByKey: new Map(),
      icon: null,
      runThread: async () => undefined,
    });

    const captainItems = threadItems.filter((item) => item.captainKind !== undefined);
    const regularItems = threadItems.filter((item) => item.captainKind === undefined);
    expect(captainItems.every((item) => isRebindableCommandPaletteItem(item))).toBe(true);
    expect(regularItems.every((item) => !isRebindableCommandPaletteItem(item))).toBe(true);

    const actions = [
      {
        kind: "action" as const,
        value: "action:t3",
        searchTerms: ["t3"],
        title: "t3",
        icon: null,
        run: async () => undefined,
      },
    ];
    const rootGroups = buildRootGroups({
      captainItems,
      actionItems: actions,
      recentThreadItems: regularItems,
    });
    expect(rootGroups.map((group) => group.value)).toEqual([
      "captains",
      "actions",
      "recent-threads",
    ]);

    // Non-empty query puts matching captains strictly first above exact-name actions, threads, and message matches.
    const searched = filterCommandPaletteGroups({
      activeGroups: rootGroups,
      query: "t3",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: threadItems,
      threadMessageItems: [
        {
          ...captainItems[0]!,
          threadContentMatch: { source: "user", snippet: "t3", query: "t3", quality: 1.25 },
        },
      ],
    });
    expect(searched[0]?.value).toBe("captains-search");
    expect(searched[0]?.items.map((item) => item.title)).toEqual(["Chief T3", "Captain T3"]);
    const allValues = searched.flatMap((group) => group.items.map((item) => item.value));
    expect(new Set(allValues).size).toBe(allValues.length);

    // Actions-only mode (>) excludes captains.
    const actionsOnly = filterCommandPaletteGroups({
      activeGroups: rootGroups,
      query: ">t3",
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: threadItems,
    });
    expect(actionsOnly.map((group) => group.value)).toEqual(["actions"]);
  });
});
