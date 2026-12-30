import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ openIssue: vi.fn() }));
const environmentId = EnvironmentId.make("env");

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
}));
vi.mock("../components/issue/issueListPreferences", () => ({
  readIssueListPreferences: () => ({}),
}));
vi.mock("../rightPanelStore", () => ({
  ISSUES_PANEL_REF: { environmentId: "issues", threadId: "issues" },
  PULL_REQUESTS_PANEL_REF: { environmentId: "pulls", threadId: "pulls" },
  useRightPanelStore: { getState: () => ({ openIssue: state.openIssue }) },
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => new Map([[environmentId, { environment: { capabilities: { issues: true } } }]]),
  },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: {},
}));
vi.mock("../state/entities", () => ({
  readProjects: () => [
    {
      id: ProjectId.make("project"),
      environmentId,
      repositoryIdentity: {
        canonicalKey: "github.com/owner/repo",
        provider: SourceControlProviderKind.make("github"),
        displayName: "owner/repo",
        owner: "owner",
        name: "repo",
      },
    },
    {
      id: ProjectId.make("preferred-project"),
      environmentId,
      repositoryIdentity: {
        canonicalKey: "github.com/owner/other",
        provider: SourceControlProviderKind.make("github"),
        displayName: "owner/other",
        owner: "owner",
        name: "other",
      },
    },
  ],
}));

const { useOpenIssueLink } = await import("./openIssueLink");

const url = "https://github.com/owner/repo/issues/1";
const threadRef = { environmentId, threadId: ThreadId.make("thread") };

function setup() {
  state.openIssue.mockReset();
}

function click(modifiers: { altKey?: boolean; shiftKey?: boolean } = {}) {
  return {
    metaKey: false,
    ctrlKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

describe("useOpenIssueLink", () => {
  it("opens a plain click on a bound repository's issue beside the thread", () => {
    setup();
    const event = click();
    expect(useOpenIssueLink(threadRef)(event, url)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(state.openIssue).toHaveBeenCalledWith(
      threadRef,
      expect.objectContaining({ tracker: "github", scope: "owner/repo", key: "1" }),
    );
  });

  it("opens an unbound Pisspour link using preferredProjectId", () => {
    setup();
    const event = click();
    const pisspourUrl = "https://issues.pisspoursoftware.xyz/issues/4771";
    const trackers = {
      trackers: [],
      localTrackers: [
        {
          tracker: IssueTrackerKind.make("pisspour"),
          displayName: "Pisspour",
          host: "issues.pisspoursoftware.xyz",
          scopeNoun: "product",
          credential: null,
          connected: true,
          account: "issues CLI 1.33.0",
          detail: null,
          workspace: "issues.pisspoursoftware.xyz",
          scopes: [{ key: "issues", name: "All issues" }],
        },
      ],
      bindings: {},
    };
    expect(
      useOpenIssueLink(threadRef)(
        event,
        pisspourUrl,
        environmentId,
        trackers,
        ProjectId.make("preferred-project"),
      ),
    ).toBe(true);
    expect(state.openIssue).toHaveBeenCalledWith(
      threadRef,
      expect.objectContaining({
        projectId: "preferred-project",
        tracker: "pisspour",
        scope: "issues",
        key: "4771",
      }),
    );
  });
});
