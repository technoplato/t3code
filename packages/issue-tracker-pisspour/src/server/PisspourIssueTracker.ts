/**
 * Pisspour Issues as a CLI-backed standalone issue tracker. Uses the local `issues` CLI so T3 Code
 * stores zero Cloudflare or InstantDB secrets.
 */
import * as Cache from "effect/Cache";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type {
  IssueActor,
  IssueCapabilities,
  IssueComment,
  IssueLabel,
  IssueState,
  IssueTrackerScope,
  IssueViewerPermissions,
  LocalIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";

import { PISSPOUR_HOST, PISSPOUR_KIND, parsePisspourIssueUrl } from "../shared/issueUrl.ts";
import * as PisspourCli from "./PisspourCli.ts";

const DESCRIPTOR: LocalIssueTrackerDescriptor = {
  tracker: PISSPOUR_KIND,
  displayName: "Pisspour",
  host: PISSPOUR_HOST,
  scopeNoun: "product",
  credential: null,
};

/** Safe read/search/link surface; mutating operations remain disabled. */
const CAPABILITIES: IssueCapabilities = {
  create: false,
  edit: false,
  comment: false,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: true,
};

const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: false,
  comment: false,
  edit: false,
  labels: false,
  assignees: false,
};

const CLOSED_STATUSES = new Set(["verified", "closed", "resolved", "fixed"]);
const PROBE_SUCCESS_TTL = Duration.seconds(60);
const PROBE_FAILURE_TTL = Duration.seconds(15);
const DEFAULT_SCOPES: ReadonlyArray<IssueTrackerScope> = [{ key: "issues", name: "All issues" }];

const PRIORITY_COLORS: Readonly<Record<string, string>> = {
  P0: "dc2626",
  P1: "ea580c",
  P2: "ca8a04",
  P3: "2563eb",
  P4: "64748b",
};

const TYPE_COLORS: Readonly<Record<string, string>> = {
  defect: "dc2626",
  feature: "7c3aed",
  process: "0891b2",
};

function parseIssueKey(key: string): string | null {
  const normalized = key.trim().replace(/^#/, "");
  return /^[1-9][0-9]*$/.test(normalized) ? normalized : null;
}

const EPOCH_ISO = DateTime.formatIso(DateTime.makeUnsafe(0));

function toIso(ms: number): string {
  return Option.match(DateTime.make(ms), {
    onNone: () => EPOCH_ISO,
    onSome: DateTime.formatIso,
  });
}

export function toPisspourState(status: string): IssueState {
  const name = status.trim() || "Open";
  return CLOSED_STATUSES.has(name.toLowerCase())
    ? { category: "closed", name, closeReason: "completed" }
    : { category: "open", name };
}

function toActor(id: string | null | undefined): IssueActor | null {
  const trimmed = id?.trim();
  if (!trimmed) return null;
  return { login: trimmed, name: null, avatarUrl: null };
}

function toLabels(issue: PisspourCli.PisspourIssue): IssueLabel[] {
  const seen = new Set<string>();
  const labels: IssueLabel[] = [];
  const add = (raw: string | null | undefined, color: string | null) => {
    const name = raw?.trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    labels.push({ name, color });
  };
  if (issue.priority) {
    const priority = issue.priority.trim();
    add(priority, PRIORITY_COLORS[priority.toUpperCase()] ?? null);
  }
  if (issue.issueType) {
    const issueType = issue.issueType.trim();
    add(issueType, TYPE_COLORS[issueType.toLowerCase()] ?? null);
  }
  add(issue.product?.name, null);
  add(issue.area, null);
  return labels;
}

function toComment(entry: PisspourCli.PisspourWorkLogEntry): IssueComment {
  const tags: string[] = [];
  const state = entry.state?.trim();
  if (state) tags.push(`**[${state}]**`);
  const sha = entry.commitSha?.trim();
  if (sha) tags.push(`\`${sha}\``);
  const summary = entry.summary?.trim() ?? "";
  const body =
    tags.length > 0 && summary
      ? `${tags.join(" ")} ${summary}`
      : summary || tags.join(" ") || "Work log entry";
  return {
    id: entry.id,
    author: toActor(entry.agentId),
    body,
    createdAt: toIso(entry.occurredAtMs),
    url: null,
  };
}

function toSummary(issue: PisspourCli.PisspourIssue): TrackerIssueSummary {
  const state = toPisspourState(issue.status);
  const createdAt = toIso(issue.createdAtMs);
  const updatedAt = toIso(issue.updatedAtMs);
  const assignee = toActor(issue.claimantId);
  const filedEntry = issue.workLog?.find((entry) => entry.state?.toLowerCase() === "filed");
  const author = toActor(filedEntry?.agentId);
  return {
    key: issue.id,
    displayKey: `#${issue.id}`,
    title: issue.title.trim() || `#${issue.id}`,
    url: issue.viewerURL?.trim() || `https://${PISSPOUR_HOST}/issues/${issue.id}`,
    author,
    state,
    createdAt,
    updatedAt,
    closedAt: state.category === "closed" ? updatedAt : null,
    assignees: assignee === null ? [] : [assignee],
    labels: toLabels(issue),
    commentCount: issue.workLog?.length ?? 0,
  };
}

function parseVersionAccount(raw: string): string {
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? "";
  const version = /^([^\s:]+)/.exec(firstLine)?.[1];
  return version ? `issues CLI ${version}` : "issues CLI";
}

const notFound = (operation: string) =>
  new IssueTrackerError({
    tracker: PISSPOUR_KIND,
    operation,
    reason: "not-found",
    detail: "Pisspour has no issue by that number.",
  });

export const make: Effect.Effect<StandaloneIssueTrackerApi, never, PisspourCli.PisspourCli> =
  Effect.gen(function* () {
    const cli = yield* PisspourCli.PisspourCli;

    // Cache CLI version probes so Settings / connection list refreshes never spawn on every tick.
    const probeCache = yield* Cache.makeWith(
      (_key: "probe") =>
        cli.version().pipe(
          Effect.map((raw) => ({
            account: parseVersionAccount(raw),
            workspace: PISSPOUR_HOST,
            scopes: DEFAULT_SCOPES,
          })),
        ),
      {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? PROBE_SUCCESS_TTL : PROBE_FAILURE_TTL),
      },
    );

    const requireKey = (operation: string, key: string) => {
      const parsed = parseIssueKey(key);
      return parsed === null ? Effect.fail(notFound(operation)) : Effect.succeed(parsed);
    };

    const api: StandaloneIssueTrackerApi = {
      kind: PISSPOUR_KIND,
      capabilities: CAPABILITIES,
      standalone: DESCRIPTOR,
      parseIssueUrl: parsePisspourIssueUrl,

      probeCredential: () => Cache.get(probeCache, "probe"),

      getViewer: () => Cache.get(probeCache, "probe").pipe(Effect.map((probed) => probed.account)),

      listIssues: Effect.fn("PisspourIssueTracker.listIssues")(function* (input) {
        // Pisspour brief listings carry no per-user mention identities; avoid returning unfiltered rows.
        if (input.involvement === "mentioned") {
          return { items: [], nextCursor: null };
        }
        const hasClientFilters =
          input.state !== "all" ||
          input.involvement !== "all" ||
          (input.labels?.length ?? 0) > 0 ||
          input.assignee !== undefined;
        const fetchLimit = hasClientFilters
          ? Math.min(Math.max(input.limit * 4, 200), 500)
          : input.limit;
        const raw = yield* cli.listIssues({
          cwd: input.cwd,
          product: input.scope.trim() || undefined,
          query: input.query,
          limit: fetchLimit,
        });
        const wantedLabels = (input.labels ?? []).map((label) => label.trim().toLowerCase());
        const wantedAssignee = input.assignee?.trim().toLowerCase();
        const filtered = raw
          .map(toSummary)
          .filter((item) => {
            if (input.state === "open" && item.state.category !== "open") return false;
            if (input.state === "closed" && item.state.category !== "closed") return false;
            if (
              wantedAssignee !== undefined &&
              !item.assignees.some((actor) => actor.login.toLowerCase() === wantedAssignee)
            ) {
              return false;
            }
            if (
              wantedLabels.length > 0 &&
              !wantedLabels.every((wanted) =>
                item.labels.some((label) => label.name.toLowerCase() === wanted),
              )
            ) {
              return false;
            }
            if (input.involvement === "assigned") {
              const viewer = input.viewer.toLowerCase();
              if (!item.assignees.some((actor) => actor.login.toLowerCase() === viewer)) {
                return false;
              }
            } else if (input.involvement === "authored") {
              const viewer = input.viewer.toLowerCase();
              if (item.author?.login.toLowerCase() !== viewer) {
                return false;
              }
            }
            return true;
          })
          .toSorted((a, b) =>
            input.sort === "created"
              ? b.createdAt.localeCompare(a.createdAt)
              : b.updatedAt.localeCompare(a.updatedAt),
          )
          .slice(0, input.limit);
        return { items: filtered, nextCursor: null };
      }),

      getIssueLink: Effect.fn("PisspourIssueTracker.getIssueLink")(function* (input) {
        const id = yield* requireKey("getIssueLink", input.key);
        const issue = yield* cli.showIssue(id, input.cwd);
        const summary = toSummary(issue);
        return { title: summary.title, url: summary.url, displayKey: summary.displayKey };
      }),

      getIssue: Effect.fn("PisspourIssueTracker.getIssue")(function* (input) {
        const id = yield* requireKey("getIssue", input.key);
        const issue = yield* cli.showIssue(id, input.cwd);
        const summary = toSummary(issue);
        const comments = (issue.workLog ?? []).map(toComment);
        return {
          ...summary,
          commentCount: comments.length,
          body: issue.details ?? "",
          viewer: null,
          viewerPermissions: VIEWER_PERMISSIONS,
          states: [],
          comments,
          commentsCursor: null,
          events: [],
          linkedPullRequests: [],
        };
      }),

      getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    };

    return api;
  });
