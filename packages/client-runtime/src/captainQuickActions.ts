import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CaptainKind } from "@t3tools/contracts/orchestrationV2";
import type { ThreadSearchSubject } from "@t3tools/shared/paletteSearch";
import { hostedThreadLink, threadLinkHref } from "@t3tools/shared/threadLinks";
import * as Atom from "effect/reactivity/Atom";

import { compareCaptainsForPalette, type PaletteCaptainSortable } from "./keybindingRebind.ts";
import type { ListedCaptain } from "./state/captain.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { threadSearchRecency } from "./state/threadSearch.ts";

/** iOS SpringBoard and standard Android launchers cap Home Screen Quick Actions at 4 items. */
export const MAX_MOBILE_QUICK_ACTIONS = 4;

export interface CaptainQuickActionInput extends PaletteCaptainSortable {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly captainKind?: CaptainKind | undefined;
  readonly subtitle?: string | undefined;
}

export interface CaptainQuickAction {
  readonly id: `thread:${string}`;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly subtitle?: string;
  readonly captainKind: CaptainKind;
  readonly href: string;
  readonly deepLinkUrl: string;
}

export interface BuildCaptainQuickActionsOptions {
  /** Maximum number of captain quick actions to return. Omit for all captains (e.g. desktop). */
  readonly maxCount?: number | undefined;
  /** Title fallback when a captain thread has an empty or whitespace-only title. */
  readonly fallbackTitle?: string | undefined;
  /** Optional custom subtitle builder; takes precedence over `captain.subtitle`. */
  readonly resolveSubtitle?: ((captain: CaptainQuickActionInput) => string | undefined) | undefined;
}

const EMPTY_CAPTAIN_QUICK_ACTIONS: ReadonlyArray<CaptainQuickAction> = [];

// `parseThreadLinkDeepLink` splits v2 URLs on `?` and `#`, strips trailing `/`, and passes raw
// path segments without percent-decoding. Fall back to a hosted link when either ID contains
// characters that would change how a v2 URL splits or parses (or break Windows argv quoting).
const UNSAFE_V2_ENVIRONMENT_SEGMENT = /[/?#"\s<>\\\p{Cc}]/u;
const UNSAFE_V2_THREAD_SEGMENT = /[?#"\s<>\\\p{Cc}]|\/$/u;

/** Builds the canonical in-app shortcut path `/threads/<encodedEnv>/<encodedThread>`. */
export function captainThreadHref(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

/**
 * Builds the canonical deep link for opening a captain thread via `DesktopWebLinks.receive` /
 * `DesktopClerk` / `promptLinkAppPath` without double-encoding `mcp:launch:*` colons.
 */
export function captainThreadDeepLinkUrl(environmentId: EnvironmentId, threadId: ThreadId): string {
  if (
    UNSAFE_V2_ENVIRONMENT_SEGMENT.test(environmentId) ||
    UNSAFE_V2_THREAD_SEGMENT.test(threadId)
  ) {
    return hostedThreadLink({ environmentId, threadId });
  }
  return threadLinkHref({ environmentId, threadId });
}

/**
 * Clamps a platform-reported Quick Action ceiling to `0..4`. Preserves an explicit `0` (launcher
 * does not support shortcuts) and defaults an omitted or non-finite value to 4.
 */
export function clampMobileQuickActionCount(rawMaxCount?: number | null): number {
  if (typeof rawMaxCount !== "number" || !Number.isFinite(rawMaxCount)) {
    return MAX_MOBILE_QUICK_ACTIONS;
  }
  return Math.max(0, Math.min(Math.floor(rawMaxCount), MAX_MOBILE_QUICK_ACTIONS));
}

export function captainQuickActionsEqual(
  left: ReadonlyArray<CaptainQuickAction>,
  right: ReadonlyArray<CaptainQuickAction>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const other = right[index]!;
    return (
      item.id === other.id &&
      item.environmentId === other.environmentId &&
      item.threadId === other.threadId &&
      item.title === other.title &&
      item.subtitle === other.subtitle &&
      item.captainKind === other.captainKind &&
      item.href === other.href &&
      item.deepLinkUrl === other.deepLinkUrl
    );
  });
}

function normalizeSubtitle(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Ranks active captains using the shared Command Palette order (Chief first -> active before
 * settled -> recency -> title) and builds URI-safe quick action descriptors for mobile and desktop.
 */
export function buildCaptainQuickActions(
  captains: ReadonlyArray<CaptainQuickActionInput>,
  options?: BuildCaptainQuickActionsOptions,
): ReadonlyArray<CaptainQuickAction> {
  if (captains.length === 0) return EMPTY_CAPTAIN_QUICK_ACTIONS;

  const limit =
    options?.maxCount === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.floor(options.maxCount));
  if (limit === 0) return EMPTY_CAPTAIN_QUICK_ACTIONS;

  const seen = new Set<string>();
  const unique: CaptainQuickActionInput[] = [];
  for (const captain of captains) {
    const key = `${captain.environmentId}\u0000${captain.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(captain);
  }

  unique.sort(
    (left, right) =>
      compareCaptainsForPalette(left, right) ||
      left.environmentId.localeCompare(right.environmentId) ||
      left.id.localeCompare(right.id),
  );

  const fallbackTitle = options?.fallbackTitle?.trim() || "Captain";
  const limited = Number.isFinite(limit) ? unique.slice(0, limit) : unique;

  return limited.map((captain) => {
    const href = captainThreadHref(captain.environmentId, captain.id);
    const subtitle = normalizeSubtitle(
      options?.resolveSubtitle ? options.resolveSubtitle(captain) : captain.subtitle,
    );
    return {
      id: `thread:${href}`,
      environmentId: captain.environmentId,
      threadId: captain.id,
      title: captain.title.trim() || fallbackTitle,
      ...(subtitle !== undefined ? { subtitle } : {}),
      captainKind: captain.captainKind ?? "project",
      href,
      deepLinkUrl: captainThreadDeepLinkUrl(captain.environmentId, captain.id),
    };
  });
}

function threadSearchForCaptainShell(
  shell: EnvironmentThreadShell,
): Pick<ThreadSearchSubject, "activityAt" | "opens" | "settled"> {
  const { activityAt, opens } = threadSearchRecency(shell);
  const settled =
    shell.settledOverride === "settled" ||
    (shell.settledOverride !== "active" && shell.settledAt !== null);
  return {
    activityAt,
    opens,
    ...(settled ? { settled: true } : {}),
  };
}

/**
 * Shared reactive derivation of ranked captain quick actions built on `listedCaptainsAtom`.
 * Optionally enriches captains with recency (`navigationThreadShellsAtom`), project subtitle
 * (`projectsAtom`), and per-environment Captain Mode gating, with deep-equality dedupe.
 */
export function createCaptainQuickActionsAtom(input: {
  readonly listedCaptainsAtom: Atom.Atom<ReadonlyArray<ListedCaptain>>;
  readonly navigationThreadShellsAtom?:
    | Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>
    | undefined;
  readonly projectsAtom?: Atom.Atom<ReadonlyArray<EnvironmentProject>> | undefined;
  readonly captainModeEnabledForEnvironment?:
    | ((get: Atom.AtomContext, environmentId: EnvironmentId) => boolean)
    | undefined;
  readonly maxCount?: number | undefined;
  readonly label?: string | undefined;
}): Atom.Atom<ReadonlyArray<CaptainQuickAction>> {
  const atom = Atom.make((get): ReadonlyArray<CaptainQuickAction> => {
    const listed = get(input.listedCaptainsAtom);
    if (listed.length === 0) return EMPTY_CAPTAIN_QUICK_ACTIONS;

    const enabledCaptains = input.captainModeEnabledForEnvironment
      ? listed.filter((captain) =>
          input.captainModeEnabledForEnvironment!(get, captain.environmentId),
        )
      : listed;
    if (enabledCaptains.length === 0) return EMPTY_CAPTAIN_QUICK_ACTIONS;

    let shellByKey: Map<string, EnvironmentThreadShell> | undefined;
    if (input.navigationThreadShellsAtom !== undefined) {
      shellByKey = new Map();
      for (const shell of get(input.navigationThreadShellsAtom)) {
        shellByKey.set(`${shell.environmentId}\u0000${shell.id}`, shell);
      }
    }

    let projectTitleByKey: Map<string, string> | undefined;
    if (input.projectsAtom !== undefined && shellByKey !== undefined) {
      projectTitleByKey = new Map();
      for (const project of get(input.projectsAtom)) {
        if (!project.isScratch && project.title.trim().length > 0) {
          projectTitleByKey.set(`${project.environmentId}\u0000${project.id}`, project.title);
        }
      }
    }

    const enriched: CaptainQuickActionInput[] = enabledCaptains.map((captain) => {
      const shell = shellByKey?.get(`${captain.environmentId}\u0000${captain.id}`);
      const projectTitle =
        shell && projectTitleByKey
          ? projectTitleByKey.get(`${shell.environmentId}\u0000${shell.projectId}`)
          : undefined;
      return {
        ...captain,
        ...(projectTitle !== undefined ? { subtitle: projectTitle } : {}),
        ...(shell !== undefined ? { threadSearch: threadSearchForCaptainShell(shell) } : {}),
      };
    });

    return buildCaptainQuickActions(
      enriched,
      input.maxCount !== undefined ? { maxCount: input.maxCount } : undefined,
    );
  }).pipe(Atom.withEquality(captainQuickActionsEqual));

  return input.label ? atom.pipe(Atom.withLabel(input.label)) : atom;
}
