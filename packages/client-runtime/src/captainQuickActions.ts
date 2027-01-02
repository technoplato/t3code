import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MAX_CAPTAIN_QUICK_ACTION_TEXT_LENGTH } from "@t3tools/contracts/ipc";
import type { CaptainKind } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  MAX_APP_QUICK_ACTION_SLOTS,
  type AppQuickActionBuiltinId,
  type AppQuickActionSlot,
} from "@t3tools/contracts/settings";
import { hostedThreadLink, threadLinkHref } from "@t3tools/shared/threadLinks";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  AVAILABLE_CONNECTION_STATE,
  connectionProjectionPhase,
  type SupervisorConnectionState,
} from "./connection/model.ts";
import { compareCaptainsForPalette, type PaletteCaptainSortable } from "./keybindingRebind.ts";
import type { ListedCaptain } from "./state/captain.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./state/connections.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./state/environmentShells.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { appThreadOpens, type ThreadOpenLedger } from "./state/threadSearch.ts";

/** iOS SpringBoard and standard Android launchers cap Home Screen Quick Actions at 4 items. */
export const MAX_MOBILE_QUICK_ACTIONS = 4;

/** Default Android launcher drawable resource name for Expo quick actions. */
export const ANDROID_DEFAULT_QUICK_ACTION_ICON = "shortcut_icon";

/** Distinct verified iOS 16+ / macOS 13+ SF Symbols for built-in utility quick actions. */
export const BUILTIN_QUICK_ACTION_SF_SYMBOLS: Readonly<Record<AppQuickActionBuiltinId, string>> = {
  usage: "chart.bar.xaxis",
  "new-task": "square.and.pencil",
  recents: "clock.arrow.circlepath",
  "unread-notifications": "bell.badge",
};

/** Exact default 4-item order on mobile when zero active captains exist. */
export const BUILTIN_QUICK_ACTION_DEFAULT_ORDER: ReadonlyArray<AppQuickActionBuiltinId> = [
  "new-task",
  "usage",
  "recents",
  "unread-notifications",
];

/** Outer-slot fill order between active captains and the reserved Show quota slot. */
const BUILTIN_QUICK_ACTION_OUTER_FILL_ORDER: ReadonlyArray<AppQuickActionBuiltinId> = [
  "new-task",
  "recents",
  "unread-notifications",
];

/** Default SF Symbol for the Chief captain. */
export const CHIEF_QUICK_ACTION_SF_SYMBOL = "crown";

/** Curated iOS 16+ / macOS 13+ SF Symbols for project captains without a mapped projectIcon. */
export const CAPTAIN_FALLBACK_SF_SYMBOLS = [
  "terminal",
  "sparkles",
  "bolt.circle",
  "cube",
  "square.stack.3d.up",
  "bookmark.circle",
  "flag.circle",
  "flame.circle",
  "paperplane.circle",
  "folder.circle",
  "compass.drawing",
  "gearshape.circle",
] as const;

/** Overflow verified iOS 16+ / macOS 13+ SF Symbols when a desktop menu lists >12 captains. */
const CAPTAIN_OVERFLOW_SF_SYMBOLS = [
  "cpu",
  "globe",
  "lightbulb.circle",
  "hammer.circle",
  "leaf.circle",
  "doc.circle",
  "tray.circle",
  "link.circle",
  "paperclip.circle",
  "tag.circle",
  "shield",
  "scope",
] as const;

/** Maps T3 Lucide `projectIcon` preset names to verified iOS 16+ / macOS 13+ Apple SF Symbols. */
const LUCIDE_PROJECT_ICON_TO_SF_SYMBOL: Readonly<Record<string, string>> = {
  archive: "archivebox",
  bell: "bell",
  blocks: "square.stack.3d.up",
  "book-open": "doc.text",
  bookmark: "bookmark.circle",
  bot: "cpu",
  braces: "chevron.left.forwardslash.chevron.right",
  brain: "brain",
  briefcase: "briefcase",
  bug: "ant",
  calendar: "calendar",
  camera: "camera",
  "chart-line": "chart.line.uptrend.xyaxis",
  "chart-pie": "chart.pie",
  "circle-alert": "exclamationmark.circle",
  "circle-check": "checkmark.circle",
  "circle-dot": "smallcircle.filled.circle",
  "clipboard-list": "list.bullet.clipboard",
  clock: "clock",
  cloud: "cloud",
  "cloud-cog": "cloud",
  "code-2": "chevron.left.forwardslash.chevron.right",
  coffee: "cup.and.saucer",
  cog: "gearshape",
  compass: "compass.drawing",
  cpu: "cpu",
  database: "internaldrive",
  eye: "eye",
  file: "doc",
  "file-code": "doc.text",
  "file-text": "doc.text",
  files: "doc.on.doc",
  flag: "flag.circle",
  flame: "flame.circle",
  "flask-conical": "testtube.2",
  folder: "folder",
  "folder-code": "folder",
  "folder-git-2": "folder",
  "folder-open": "folder",
  "gamepad-2": "gamecontroller",
  gift: "gift",
  "git-branch": "arrow.triangle.branch",
  "git-commit-horizontal": "arrow.triangle.branch",
  "git-merge": "arrow.triangle.branch",
  "git-pull-request": "arrow.triangle.branch",
  "globe-2": "globe",
  hammer: "hammer",
  handshake: "person.2",
  heart: "heart",
  hourglass: "clock",
  house: "house",
  image: "photo",
  inbox: "archivebox",
  kanban: "list.bullet.clipboard",
  key: "key",
  "layers-3": "square.stack.3d.up",
  leaf: "leaf",
  lightbulb: "lightbulb",
  "list-todo": "list.bullet.clipboard",
  lock: "lock",
  mail: "envelope.badge",
  map: "map",
  megaphone: "megaphone",
  "message-square": "text.bubble",
  "message-square-dashed": "text.bubble",
  monitor: "desktopcomputer",
  moon: "moon",
  music: "headphones",
  "notebook-pen": "doc.text",
  package: "cube",
  palette: "paintbrush",
  paperclip: "paperclip",
  "pen-tool": "pencil.tip",
  pin: "pin",
  plane: "paperplane",
  presentation: "rectangle.on.rectangle",
  puzzle: "puzzlepiece",
  rocket: "paperplane",
  server: "server.rack",
  "shield-check": "checkmark.shield",
  "shopping-bag": "bag",
  smartphone: "iphone",
  sparkles: "sparkles",
  star: "star",
  sun: "sun.max",
  tag: "tag",
  target: "target",
  terminal: "terminal",
  timer: "timer",
  trophy: "trophy",
  users: "person.2",
  workflow: "arrow.triangle.branch",
  wrench: "wrench.and.screwdriver",
  zap: "bolt.circle",
};

/** Maps common emoji project icons (with VS-16 stripped) to verified iOS 16+ / macOS 13+ SF Symbols. */
const EMOJI_PROJECT_ICON_TO_SF_SYMBOL: Readonly<Record<string, string>> = {
  "🎙": "mic",
  "🎤": "mic",
  "📁": "folder",
  "📂": "folder",
  "🗂": "folder",
  "🗄": "folder",
  "📱": "iphone",
  "💻": "laptopcomputer",
  "🖥": "desktopcomputer",
  "⌨": "keyboard",
  "🌐": "globe",
  "🤖": "cpu",
  "🧠": "brain",
  "📚": "books.vertical",
  "📋": "list.bullet.clipboard",
  "🧾": "doc.text",
  "🏥": "cross.case",
  "🏦": "building.columns",
  "🚀": "paperplane",
  "✨": "sparkles",
  "⚡": "bolt.circle",
  "🔥": "flame.circle",
  "💡": "lightbulb",
  "🧩": "puzzlepiece",
  "📊": "chart.pie",
  "⚙": "gearshape",
  "🛠": "wrench.and.screwdriver",
  "🧪": "testtube.2",
  "☁": "cloud",
  "📦": "cube",
  "🔒": "lock",
  "🏠": "house",
  "🎮": "gamecontroller",
  "🎵": "headphones",
  "🎧": "headphones",
  "🎬": "film",
  "🖼": "photo",
  "🛍": "bag",
  "🚗": "car",
  "🌱": "leaf",
};

export interface CaptainQuickActionInput extends PaletteCaptainSortable {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly captainKind?: CaptainKind | undefined;
  readonly subtitle?: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}

export interface CaptainQuickAction {
  readonly id: `thread:${string}`;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId;
  readonly title: string;
  readonly subtitle?: string;
  readonly captainKind: CaptainKind;
  readonly href: string;
  readonly deepLinkUrl: string;
  /** Validated iOS 16+ / macOS 13+ SF Symbol name, collision-avoided within the rendered menu. */
  readonly sfSymbol: string;
  /** Android fallback icon name for launcher shortcuts. */
  readonly androidIcon: string;
}

export type ResolvedMobileQuickActionEntry =
  | {
      readonly kind: "builtin";
      readonly id: AppQuickActionBuiltinId;
      readonly sfSymbol: string;
      readonly androidIcon: string;
    }
  | {
      readonly kind: "captain";
      readonly captain: CaptainQuickAction;
    };

export type EditableQuickActionEntry =
  | ResolvedMobileQuickActionEntry
  | {
      readonly kind: "unresolved-captain";
      readonly threadId: ThreadId;
      readonly environmentId?: EnvironmentId;
    };

export interface SyncedAppQuickActionsState {
  readonly slots: ReadonlyArray<AppQuickActionSlot>;
  readonly updatedAt: number;
}

export interface BuildCaptainQuickActionsOptions {
  /** Maximum number of captain quick actions to return. Omit for all captains (e.g. desktop). */
  readonly maxCount?: number | undefined;
  /** Title fallback when a captain thread has a blank title; pass `""` to localize in the UI layer. */
  readonly fallbackTitle?: string | undefined;
  /** Optional custom subtitle builder; takes precedence over `captain.subtitle`. */
  readonly resolveSubtitle?: ((captain: CaptainQuickActionInput) => string | undefined) | undefined;
  /** SF Symbols already claimed by utility items in the same menu so captains never duplicate them. */
  readonly reservedSymbols?: ReadonlyArray<string> | undefined;
  /** Optional pinned quick-action slots; matching captains are prioritized first (preserving all remaining captains). */
  readonly configuredSlots?: ReadonlyArray<AppQuickActionSlot> | undefined;
}

const EMPTY_CAPTAIN_QUICK_ACTIONS: ReadonlyArray<CaptainQuickAction> = [];
const EMPTY_APP_QUICK_ACTION_SLOTS: ReadonlyArray<AppQuickActionSlot> = [];
const EMPTY_SYNCED_APP_QUICK_ACTIONS: SyncedAppQuickActionsState = {
  slots: EMPTY_APP_QUICK_ACTION_SLOTS,
  updatedAt: 0,
};

// `parseThreadLinkDeepLink` splits v2 URLs on `?` and `#`, strips trailing `/`, and passes raw
// path segments without percent-decoding. Fall back to a hosted link when either ID contains
// characters that alter v2 parsing or Windows argv quoting (including `'`).
const UNSAFE_V2_ENVIRONMENT_SEGMENT = /[/?#"'\s<>\\\p{Cc}]/u;
const UNSAFE_V2_THREAD_SEGMENT = /[?#"'\s<>\\\p{Cc}]|\/$/u;

/** Collapses line breaks/whitespace to single spaces and truncates cleanly within UTF-16 limit. */
export function sanitizeQuickActionText(
  value: string | undefined,
  maxLength = MAX_CAPTAIN_QUICK_ACTION_TEXT_LENGTH,
): string | undefined {
  if (value === undefined) return undefined;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= maxLength) return collapsed;
  let end = maxLength;
  const lastCode = collapsed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const truncated = collapsed.slice(0, end).trimEnd();
  return truncated.length > 0 ? truncated : undefined;
}

/** Deterministic FNV-1a 32-bit hash for stable captain SF Symbol selection. */
function hashQuickActionSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Maps a `project.projectIcon` override (Lucide preset or emoji) to a verified iOS 16+ SF Symbol. */
export function mapProjectIconToSfSymbol(
  projectIcon: ProjectIconOverride | null | undefined,
): string | undefined {
  if (!projectIcon) return undefined;
  if (projectIcon.kind === "lucide") {
    return LUCIDE_PROJECT_ICON_TO_SF_SYMBOL[projectIcon.name];
  }
  if (projectIcon.kind === "emoji") {
    const normalized = projectIcon.emoji.replace(/\uFE0F/g, "").trim();
    return EMOJI_PROJECT_ICON_TO_SF_SYMBOL[normalized];
  }
  return undefined;
}

function pickUnusedFallbackSfSymbol(seed: string, usedSymbols: Set<string>): string {
  const hash = hashQuickActionSeed(seed);
  const primaryCount = CAPTAIN_FALLBACK_SF_SYMBOLS.length;
  for (let offset = 0; offset < primaryCount; offset += 1) {
    const candidate = CAPTAIN_FALLBACK_SF_SYMBOLS[(hash + offset) % primaryCount]!;
    if (!usedSymbols.has(candidate)) {
      usedSymbols.add(candidate);
      return candidate;
    }
  }
  const overflowCount = CAPTAIN_OVERFLOW_SF_SYMBOLS.length;
  for (let offset = 0; offset < overflowCount; offset += 1) {
    const candidate = CAPTAIN_OVERFLOW_SF_SYMBOLS[(hash + offset) % overflowCount]!;
    if (!usedSymbols.has(candidate)) {
      usedSymbols.add(candidate);
      return candidate;
    }
  }
  const fallback = CAPTAIN_FALLBACK_SF_SYMBOLS[hash % primaryCount]!;
  usedSymbols.add(fallback);
  return fallback;
}

function resolveDistinctCaptainSfSymbol(
  input: {
    readonly captainKind: CaptainKind;
    readonly projectId?: ProjectId | undefined;
    readonly threadId: ThreadId;
    readonly projectIcon?: ProjectIconOverride | null | undefined;
  },
  usedSymbols: Set<string>,
): string {
  const preferred =
    input.captainKind === "chief"
      ? CHIEF_QUICK_ACTION_SF_SYMBOL
      : mapProjectIconToSfSymbol(input.projectIcon);
  if (preferred !== undefined && !usedSymbols.has(preferred)) {
    usedSymbols.add(preferred);
    return preferred;
  }
  return pickUnusedFallbackSfSymbol(input.projectId ?? input.threadId, usedSymbols);
}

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
      item.projectId === other.projectId &&
      item.title === other.title &&
      item.subtitle === other.subtitle &&
      item.captainKind === other.captainKind &&
      item.href === other.href &&
      item.deepLinkUrl === other.deepLinkUrl &&
      item.sfSymbol === other.sfSymbol &&
      item.androidIcon === other.androidIcon
    );
  });
}

export function appQuickActionSlotsEqual(
  left: ReadonlyArray<AppQuickActionSlot>,
  right: ReadonlyArray<AppQuickActionSlot>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((slot, index) => {
    const other = right[index]!;
    if (slot.kind !== other.kind) return false;
    if (slot.kind === "builtin" && other.kind === "builtin") {
      return slot.id === other.id;
    }
    if (slot.kind === "captain" && other.kind === "captain") {
      return slot.threadId === other.threadId && slot.environmentId === other.environmentId;
    }
    return false;
  });
}

function captainMatchesSlot(
  captain: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  slot: Extract<AppQuickActionSlot, { readonly kind: "captain" }>,
): boolean {
  if (captain.threadId !== slot.threadId) return false;
  return slot.environmentId === undefined || captain.environmentId === slot.environmentId;
}

/**
 * Ranks active captains using the shared Command Palette order (Chief first -> active before
 * settled -> recency -> title) and builds URI-safe quick action descriptors with collision-free
 * SF Symbols for mobile and desktop.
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

  // When custom quick-action slots pin specific captains, place them first so both desktop Dock
  // ordering and preferred SF Symbol assignment honor the user's explicit priority order.
  let ordered: ReadonlyArray<CaptainQuickActionInput> = unique;
  const configuredSlots = options?.configuredSlots;
  if (configuredSlots !== undefined && configuredSlots.length > 0) {
    const pinned: CaptainQuickActionInput[] = [];
    const pinnedKeys = new Set<string>();
    for (const slot of configuredSlots) {
      if (slot.kind !== "captain") continue;
      const match = unique.find(
        (candidate) =>
          !pinnedKeys.has(`${candidate.environmentId}\u0000${candidate.id}`) &&
          captainMatchesSlot(
            { environmentId: candidate.environmentId, threadId: candidate.id },
            slot,
          ),
      );
      if (match) {
        pinnedKeys.add(`${match.environmentId}\u0000${match.id}`);
        pinned.push(match);
      }
    }
    if (pinned.length > 0) {
      ordered = [
        ...pinned,
        ...unique.filter(
          (candidate) => !pinnedKeys.has(`${candidate.environmentId}\u0000${candidate.id}`),
        ),
      ];
    }
  }

  const fallbackTitle =
    options?.fallbackTitle === undefined
      ? "Captain"
      : (sanitizeQuickActionText(options.fallbackTitle) ?? "");
  const limited = Number.isFinite(limit) ? ordered.slice(0, limit) : ordered;

  const usedSymbols = new Set<string>(options?.reservedSymbols ?? []);
  return limited.map((captain) => {
    const href = captainThreadHref(captain.environmentId, captain.id);
    const title = sanitizeQuickActionText(captain.title) ?? fallbackTitle;
    const subtitle = sanitizeQuickActionText(
      options?.resolveSubtitle ? options.resolveSubtitle(captain) : captain.subtitle,
    );
    const captainKind = captain.captainKind ?? "project";
    const sfSymbol = resolveDistinctCaptainSfSymbol(
      {
        captainKind,
        projectId: captain.projectId,
        threadId: captain.id,
        projectIcon: captain.projectIcon,
      },
      usedSymbols,
    );
    return {
      id: `thread:${href}`,
      environmentId: captain.environmentId,
      threadId: captain.id,
      ...(captain.projectId !== undefined ? { projectId: captain.projectId } : {}),
      title,
      ...(subtitle !== undefined ? { subtitle } : {}),
      captainKind,
      href,
      deepLinkUrl: captainThreadDeepLinkUrl(captain.environmentId, captain.id),
      sfSymbol,
      androidIcon: ANDROID_DEFAULT_QUICK_ACTION_ICON,
    };
  });
}

function makeBuiltinEntry(id: AppQuickActionBuiltinId): ResolvedMobileQuickActionEntry {
  return {
    kind: "builtin",
    id,
    sfSymbol: BUILTIN_QUICK_ACTION_SF_SYMBOLS[id],
    androidIcon: ANDROID_DEFAULT_QUICK_ACTION_ICON,
  };
}

function defaultMobileQuickActionEntries(
  captains: ReadonlyArray<CaptainQuickAction>,
  limit: number,
): ReadonlyArray<ResolvedMobileQuickActionEntry> {
  if (limit <= 0) return [];
  if (captains.length === 0) {
    return BUILTIN_QUICK_ACTION_DEFAULT_ORDER.slice(0, limit).map(makeBuiltinEntry);
  }
  if (limit === 1) {
    return [{ kind: "captain", captain: captains[0]! }];
  }
  // Reserve the outer slot (index limit - 1) for Show quota so 4+ captains never push it out.
  const captainSlots = Math.min(captains.length, limit - 1);
  const selectedCaptains: ResolvedMobileQuickActionEntry[] = captains
    .slice(0, captainSlots)
    .map((captain) => ({ kind: "captain", captain }));
  const middleCount = limit - 1 - selectedCaptains.length;
  const middleBuiltins = BUILTIN_QUICK_ACTION_OUTER_FILL_ORDER.slice(0, middleCount).map(
    makeBuiltinEntry,
  );
  return [...selectedCaptains, ...middleBuiltins, makeBuiltinEntry("usage")];
}

function ensureDistinctEntrySymbols(
  entries: ReadonlyArray<ResolvedMobileQuickActionEntry>,
): ReadonlyArray<ResolvedMobileQuickActionEntry> {
  const usedSymbols = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "builtin") {
      usedSymbols.add(entry.sfSymbol);
    }
  }
  return entries.map((entry) => {
    if (entry.kind === "builtin") return entry;
    if (!usedSymbols.has(entry.captain.sfSymbol)) {
      usedSymbols.add(entry.captain.sfSymbol);
      return entry;
    }
    const sfSymbol = pickUnusedFallbackSfSymbol(
      entry.captain.projectId ?? entry.captain.threadId,
      usedSymbols,
    );
    return {
      kind: "captain",
      captain: { ...entry.captain, sfSymbol },
    };
  });
}

function ensureDistinctEditableSymbols(
  entries: ReadonlyArray<EditableQuickActionEntry>,
): ReadonlyArray<EditableQuickActionEntry> {
  const usedSymbols = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "builtin") {
      usedSymbols.add(entry.sfSymbol);
    }
  }
  return entries.map((entry) => {
    if (entry.kind !== "captain") return entry;
    if (!usedSymbols.has(entry.captain.sfSymbol)) {
      usedSymbols.add(entry.captain.sfSymbol);
      return entry;
    }
    const sfSymbol = pickUnusedFallbackSfSymbol(
      entry.captain.projectId ?? entry.captain.threadId,
      usedSymbols,
    );
    return {
      kind: "captain",
      captain: { ...entry.captain, sfSymbol },
    };
  });
}

/** True when any configured captain pin is absent from the currently hydrated captain list. */
export function hasUnresolvedConfiguredCaptain(
  captains: ReadonlyArray<Pick<CaptainQuickAction, "environmentId" | "threadId">>,
  configuredSlots: ReadonlyArray<AppQuickActionSlot>,
): boolean {
  return configuredSlots.some(
    (slot) =>
      slot.kind === "captain" && !captains.some((captain) => captainMatchesSlot(captain, slot)),
  );
}

/**
 * Resolves up to `limit` (`0..4`) mobile quick-action entries with zero duplicate SF Symbols.
 * Backfills only genuinely missing/stale captain slots; never pads user-shortened custom lists.
 */
export function resolveMobileQuickActionEntries(input: {
  readonly captains: ReadonlyArray<CaptainQuickAction>;
  readonly configuredSlots?: ReadonlyArray<AppQuickActionSlot> | undefined;
  readonly maxCount?: number | null | undefined;
}): ReadonlyArray<ResolvedMobileQuickActionEntry> {
  const limit = clampMobileQuickActionCount(input.maxCount);
  if (limit === 0) return [];

  const configured = input.configuredSlots;
  if (configured === undefined || configured.length === 0) {
    return ensureDistinctEntrySymbols(defaultMobileQuickActionEntries(input.captains, limit));
  }

  const entries: ResolvedMobileQuickActionEntry[] = [];
  const seenBuiltins = new Set<AppQuickActionBuiltinId>();
  const seenCaptains = new Set<string>();
  const seenConfiguredKeys = new Set<string>();
  let uniqueConfiguredCount = 0;

  const tryPushEntry = (entry: ResolvedMobileQuickActionEntry, maxEntries: number) => {
    if (entries.length >= maxEntries) return;
    if (entry.kind === "builtin") {
      if (seenBuiltins.has(entry.id)) return;
      seenBuiltins.add(entry.id);
      entries.push(entry);
      return;
    }
    const key = `${entry.captain.environmentId}\u0000${entry.captain.threadId}`;
    if (seenCaptains.has(key)) return;
    seenCaptains.add(key);
    entries.push(entry);
  };

  for (const slot of configured) {
    if (entries.length >= limit) break;
    if (slot.kind === "builtin") {
      const configuredKey = `builtin:${slot.id}`;
      if (!seenConfiguredKeys.has(configuredKey)) {
        seenConfiguredKeys.add(configuredKey);
        uniqueConfiguredCount += 1;
      }
      tryPushEntry(makeBuiltinEntry(slot.id), limit);
      continue;
    }
    const match = input.captains.find((candidate) => captainMatchesSlot(candidate, slot));
    const configuredKey =
      match !== undefined
        ? `captain:${match.environmentId}\u0000${match.threadId}`
        : `unresolved:${slot.environmentId ?? ""}\u0000${slot.threadId}`;
    if (!seenConfiguredKeys.has(configuredKey)) {
      seenConfiguredKeys.add(configuredKey);
      uniqueConfiguredCount += 1;
    }
    if (match !== undefined) {
      tryPushEntry({ kind: "captain", captain: match }, limit);
    }
  }

  // Backfill only slots whose pinned captain went missing/stale, never beyond configured count.
  const targetCount = Math.min(limit, uniqueConfiguredCount);
  if (entries.length < targetCount) {
    for (const candidate of defaultMobileQuickActionEntries(input.captains, limit)) {
      tryPushEntry(candidate, targetCount);
      if (entries.length >= targetCount) break;
    }
  }
  if (entries.length < targetCount) {
    for (const captain of input.captains) {
      tryPushEntry({ kind: "captain", captain }, targetCount);
      if (entries.length >= targetCount) break;
    }
  }
  if (entries.length < targetCount) {
    for (const id of BUILTIN_QUICK_ACTION_DEFAULT_ORDER) {
      tryPushEntry(makeBuiltinEntry(id), targetCount);
      if (entries.length >= targetCount) break;
    }
  }

  return ensureDistinctEntrySymbols(entries);
}

/** Converts a resolved entry into a persistable `AppQuickActionSlot`. */
export function quickActionSlotFromEntry(entry: EditableQuickActionEntry): AppQuickActionSlot {
  if (entry.kind === "builtin") {
    return { kind: "builtin", id: entry.id };
  }
  if (entry.kind === "unresolved-captain") {
    return {
      kind: "captain",
      threadId: entry.threadId,
      ...(entry.environmentId !== undefined ? { environmentId: entry.environmentId } : {}),
    };
  }
  return {
    kind: "captain",
    threadId: entry.captain.threadId,
    environmentId: entry.captain.environmentId,
  };
}

/** Stable string key for rendering lists of resolved or editable quick-action entries. */
export function quickActionEntryKey(entry: EditableQuickActionEntry): string {
  if (entry.kind === "builtin") return `builtin:${entry.id}`;
  if (entry.kind === "unresolved-captain") {
    return `unresolved-captain:${entry.environmentId ?? ""}:${entry.threadId}`;
  }
  return `captain:${entry.captain.environmentId}:${entry.captain.threadId}`;
}

function seedEditableSlots(
  captains: ReadonlyArray<CaptainQuickAction>,
  configuredSlots: ReadonlyArray<AppQuickActionSlot>,
): ReadonlyArray<AppQuickActionSlot> {
  if (configuredSlots.length > 0) {
    // Deduplicate while preserving unresolved/offline captain pins in exact configured order.
    const next: AppQuickActionSlot[] = [];
    const seenBuiltins = new Set<AppQuickActionBuiltinId>();
    const seenCaptains = new Set<string>();
    const seenUnresolved = new Set<string>();
    for (const slot of configuredSlots) {
      if (slot.kind === "builtin") {
        if (seenBuiltins.has(slot.id)) continue;
        seenBuiltins.add(slot.id);
        next.push(slot);
        continue;
      }
      const match = captains.find((captain) => captainMatchesSlot(captain, slot));
      if (match) {
        const key = `${match.environmentId}\u0000${match.threadId}`;
        if (seenCaptains.has(key)) continue;
        seenCaptains.add(key);
        next.push({
          kind: "captain",
          threadId: match.threadId,
          environmentId: match.environmentId,
        });
        continue;
      }
      const unresolvedKey = `${slot.environmentId ?? ""}\u0000${slot.threadId}`;
      if (seenUnresolved.has(unresolvedKey)) continue;
      seenUnresolved.add(unresolvedKey);
      next.push(slot);
    }
    if (next.length > 0) return next;
  }
  return defaultMobileQuickActionEntries(captains, MAX_MOBILE_QUICK_ACTIONS).map(
    quickActionSlotFromEntry,
  );
}

/** Resolves editable pinned/available lists for Settings UI across web, mobile, and Nitro. */
export function resolveEditableQuickActions(input: {
  readonly captains: ReadonlyArray<CaptainQuickAction>;
  readonly configuredSlots: ReadonlyArray<AppQuickActionSlot>;
}): {
  readonly isCustom: boolean;
  readonly activeEntries: ReadonlyArray<EditableQuickActionEntry>;
  readonly availableEntries: ReadonlyArray<ResolvedMobileQuickActionEntry>;
} {
  const isCustom = input.configuredSlots.length > 0;
  const activeSlots = seedEditableSlots(input.captains, input.configuredSlots);
  const activeEntries: EditableQuickActionEntry[] = [];
  const seenBuiltins = new Set<AppQuickActionBuiltinId>();
  const seenCaptains = new Set<string>();

  for (const slot of activeSlots) {
    if (slot.kind === "builtin") {
      if (seenBuiltins.has(slot.id)) continue;
      seenBuiltins.add(slot.id);
      activeEntries.push(makeBuiltinEntry(slot.id));
    } else {
      const match = input.captains.find((captain) => captainMatchesSlot(captain, slot));
      if (match) {
        const key = `${match.environmentId}\u0000${match.threadId}`;
        if (seenCaptains.has(key)) continue;
        seenCaptains.add(key);
        activeEntries.push({ kind: "captain", captain: match });
      } else {
        activeEntries.push({
          kind: "unresolved-captain",
          threadId: slot.threadId,
          ...(slot.environmentId !== undefined ? { environmentId: slot.environmentId } : {}),
        });
      }
    }
  }

  const availableEntries: ResolvedMobileQuickActionEntry[] = [];
  for (const captain of input.captains) {
    const key = `${captain.environmentId}\u0000${captain.threadId}`;
    if (!seenCaptains.has(key)) {
      availableEntries.push({ kind: "captain", captain });
    }
  }
  for (const id of BUILTIN_QUICK_ACTION_DEFAULT_ORDER) {
    if (!seenBuiltins.has(id)) {
      availableEntries.push(makeBuiltinEntry(id));
    }
  }

  return {
    isCustom,
    activeEntries: ensureDistinctEditableSymbols(activeEntries),
    availableEntries,
  };
}

/** Pins a quick-action entry into the ordered custom slot list (seeding from defaults if unset). */
export function addAppQuickActionSlot(
  configuredSlots: ReadonlyArray<AppQuickActionSlot>,
  captains: ReadonlyArray<CaptainQuickAction>,
  entry: ResolvedMobileQuickActionEntry,
): ReadonlyArray<AppQuickActionSlot> {
  const seeded = [...seedEditableSlots(captains, configuredSlots)];
  const slot = quickActionSlotFromEntry(entry);
  const alreadyPresent = seeded.some((existing) =>
    existing.kind === "builtin" && slot.kind === "builtin"
      ? existing.id === slot.id
      : existing.kind === "captain" && slot.kind === "captain"
        ? existing.threadId === slot.threadId &&
          (existing.environmentId === undefined ||
            slot.environmentId === undefined ||
            existing.environmentId === slot.environmentId)
        : false,
  );
  if (alreadyPresent || seeded.length >= MAX_APP_QUICK_ACTION_SLOTS) return seeded;
  return [...seeded, slot];
}

/** Removes the slot at `index` unless only 1 item remains (use Reset to return to automatic). */
export function removeAppQuickActionSlot(
  configuredSlots: ReadonlyArray<AppQuickActionSlot>,
  captains: ReadonlyArray<CaptainQuickAction>,
  index: number,
): ReadonlyArray<AppQuickActionSlot> {
  const seeded = [...seedEditableSlots(captains, configuredSlots)];
  if (seeded.length <= 1 || index < 0 || index >= seeded.length) return seeded;
  seeded.splice(index, 1);
  return seeded;
}

/** Moves the slot at `index` by `delta` (`-1` up / `+1` down) within the ordered custom list. */
export function moveAppQuickActionSlot(
  configuredSlots: ReadonlyArray<AppQuickActionSlot>,
  captains: ReadonlyArray<CaptainQuickAction>,
  index: number,
  delta: -1 | 1,
): ReadonlyArray<AppQuickActionSlot> {
  const seeded = [...seedEditableSlots(captains, configuredSlots)];
  const nextIndex = index + delta;
  if (index < 0 || index >= seeded.length || nextIndex < 0 || nextIndex >= seeded.length) {
    return seeded;
  }
  const [moved] = seeded.splice(index, 1);
  if (moved === undefined) return seeded;
  seeded.splice(nextIndex, 0, moved);
  return seeded;
}

function syncedAppQuickActionsStateEqual(
  left: SyncedAppQuickActionsState,
  right: SyncedAppQuickActionsState,
): boolean {
  return left.updatedAt === right.updatedAt && appQuickActionSlotsEqual(left.slots, right.slots);
}

/**
 * Picks the winning synced `appQuickActions` across environments by newest `updatedAt`
 * (including a newer Reset `[]`), falling back to the first non-empty unstamped copy.
 */
export function resolveSyncedAppQuickActions(
  copies: ReadonlyArray<SyncedAppQuickActionsState>,
): SyncedAppQuickActionsState {
  let latestStamped: SyncedAppQuickActionsState | null = null;
  let firstUnstampedNonEmpty: SyncedAppQuickActionsState | null = null;

  for (const copy of copies) {
    const updatedAt =
      typeof copy.updatedAt === "number" && Number.isFinite(copy.updatedAt) && copy.updatedAt > 0
        ? copy.updatedAt
        : 0;
    if (updatedAt > 0) {
      if (latestStamped === null || updatedAt > latestStamped.updatedAt) {
        latestStamped = { slots: copy.slots, updatedAt };
      }
      continue;
    }
    if (firstUnstampedNonEmpty === null && copy.slots.length > 0) {
      firstUnstampedNonEmpty = { slots: copy.slots, updatedAt: 0 };
    }
  }

  return latestStamped ?? firstUnstampedNonEmpty ?? EMPTY_SYNCED_APP_QUICK_ACTIONS;
}

/** Reactive LWW reader for `appQuickActions` + `appQuickActionsUpdatedAt` across environments. */
export function createConfiguredAppQuickActionsStateAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly label?: string | undefined;
}): Atom.Atom<SyncedAppQuickActionsState> {
  const atom = Atom.make((get): SyncedAppQuickActionsState => {
    const catalog = get(input.catalogValueAtom);
    const copies: SyncedAppQuickActionsState[] = [];
    for (const environmentId of enabledEnvironmentIds(catalog)) {
      const settings = get(input.serverConfigValueAtom(environmentId))?.settings;
      if (settings !== undefined) {
        copies.push({
          slots: settings.appQuickActions,
          updatedAt: settings.appQuickActionsUpdatedAt,
        });
      }
    }
    return resolveSyncedAppQuickActions(copies);
  }).pipe(Atom.withEquality(syncedAppQuickActionsStateEqual));

  return input.label ? atom.pipe(Atom.withLabel(input.label)) : atom;
}

/** Reactive reader for synced `ServerSettings.appQuickActions` winning by newest timestamp. */
export function createConfiguredAppQuickActionsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly label?: string | undefined;
}): Atom.Atom<ReadonlyArray<AppQuickActionSlot>> {
  const stateAtom = createConfiguredAppQuickActionsStateAtom({
    catalogValueAtom: input.catalogValueAtom,
    serverConfigValueAtom: input.serverConfigValueAtom,
  });
  const atom = Atom.make((get) => get(stateAtom).slots).pipe(
    Atom.withEquality(appQuickActionSlotsEqual),
  );

  return input.label ? atom.pipe(Atom.withLabel(input.label)) : atom;
}

/**
 * Shared reactive derivation of ranked captain quick actions built on `listedCaptainsAtom`.
 * Reuses `ThreadOpenLedger.subject` so local opens and manual-settle semantics match Command Palette.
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
  readonly configuredSlotsAtom?: Atom.Atom<ReadonlyArray<AppQuickActionSlot>> | undefined;
  readonly reservedSymbols?: ReadonlyArray<string> | undefined;
  readonly threadOpens?: ThreadOpenLedger | undefined;
  readonly fallbackTitle?: string | undefined;
  readonly maxCount?: number | undefined;
  readonly label?: string | undefined;
}): Atom.Atom<ReadonlyArray<CaptainQuickAction>> {
  const threadOpens = input.threadOpens ?? appThreadOpens;
  const atom = Atom.make((get): ReadonlyArray<CaptainQuickAction> => {
    // Re-rank whenever this client opens a thread so quick actions stay aligned with Command Palette.
    get(threadOpens.revisionAtom);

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

    let projectByKey: Map<string, EnvironmentProject> | undefined;
    if (input.projectsAtom !== undefined && shellByKey !== undefined) {
      projectByKey = new Map();
      for (const project of get(input.projectsAtom)) {
        projectByKey.set(`${project.environmentId}\u0000${project.id}`, project);
      }
    }

    const enriched: CaptainQuickActionInput[] = enabledCaptains.map((captain) => {
      const shell = shellByKey?.get(`${captain.environmentId}\u0000${captain.id}`);
      const project =
        shell && projectByKey
          ? projectByKey.get(`${shell.environmentId}\u0000${shell.projectId}`)
          : undefined;
      const projectTitle =
        project && !project.isScratch && project.title.trim().length > 0
          ? project.title
          : undefined;
      return {
        ...captain,
        ...(projectTitle !== undefined ? { subtitle: projectTitle } : {}),
        ...(shell !== undefined
          ? {
              projectId: shell.projectId,
              threadSearch: threadOpens.subject(shell, projectTitle ?? null),
            }
          : {}),
        ...(project?.projectIcon !== undefined ? { projectIcon: project.projectIcon } : {}),
      };
    });

    const configuredSlots = input.configuredSlotsAtom ? get(input.configuredSlotsAtom) : undefined;
    const options: {
      maxCount?: number;
      fallbackTitle?: string;
      reservedSymbols?: ReadonlyArray<string>;
      configuredSlots?: ReadonlyArray<AppQuickActionSlot>;
    } = {};
    if (input.maxCount !== undefined) options.maxCount = input.maxCount;
    if (input.fallbackTitle !== undefined) options.fallbackTitle = input.fallbackTitle;
    if (input.reservedSymbols !== undefined) options.reservedSymbols = input.reservedSymbols;
    if (configuredSlots !== undefined && configuredSlots.length > 0) {
      options.configuredSlots = configuredSlots;
    }
    return buildCaptainQuickActions(enriched, options);
  }).pipe(Atom.withEquality(captainQuickActionsEqual));

  return input.label ? atom.pipe(Atom.withLabel(input.label)) : atom;
}

function isEnvironmentDisconnectedForBootstrap(connection: SupervisorConnectionState): boolean {
  if (
    connection.phase === "available" ||
    connectionProjectionPhase(connection) !== "disconnected"
  ) {
    return false;
  }
  if (connection.phase === "backoff" && connection.desired && connection.attempt <= 2) {
    return false;
  }
  return true;
}

/**
 * True once enabled environments have hydrated their shells and ServerConfig (Captain Mode and
 * `appQuickActions`) so cold launches do not clobber OS quick actions with stale defaults.
 */
export function createCaptainQuickActionsReadyAtom<E = unknown>(input: {
  readonly baseReadyAtom?: Atom.Atom<boolean> | undefined;
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly connectionStateAtom?:
    | ((
        environmentId: EnvironmentId,
      ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>)
    | undefined;
  readonly serverConfigValueAtom?:
    | ((environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>)
    | undefined;
  readonly listedCaptainsAtom?: Atom.Atom<ReadonlyArray<ListedCaptain>> | undefined;
  readonly label?: string | undefined;
}): Atom.Atom<boolean> {
  const atom = Atom.make((get): boolean => {
    if (input.baseReadyAtom !== undefined && !get(input.baseReadyAtom)) {
      return false;
    }
    const catalog = get(input.catalogValueAtom);
    if (!catalog.isReady) {
      return false;
    }

    const isDisconnected = (environmentId: EnvironmentId): boolean => {
      if (input.connectionStateAtom === undefined) return false;
      const connection = AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      );
      return isEnvironmentDisconnectedForBootstrap(connection);
    };

    const enabledIds = enabledEnvironmentIds(catalog);
    for (const environmentId of enabledIds) {
      const shell = get(input.shellStateValueAtom(environmentId));
      if (Option.isNone(shell.snapshot)) {
        if (shell === EMPTY_SHELL_STATE && input.connectionStateAtom === undefined) {
          return false;
        }
        if (!isDisconnected(environmentId)) {
          return false;
        }
      }
      if (
        input.serverConfigValueAtom !== undefined &&
        get(input.serverConfigValueAtom(environmentId)) === null &&
        !isDisconnected(environmentId)
      ) {
        return false;
      }
    }

    if (input.serverConfigValueAtom !== undefined && input.listedCaptainsAtom !== undefined) {
      const checkedEnvironments = new Set<EnvironmentId>(enabledIds);
      for (const captain of get(input.listedCaptainsAtom)) {
        if (checkedEnvironments.has(captain.environmentId)) continue;
        checkedEnvironments.add(captain.environmentId);
        if (
          get(input.serverConfigValueAtom(captain.environmentId)) === null &&
          !isDisconnected(captain.environmentId)
        ) {
          return false;
        }
      }
    }

    return true;
  });

  return input.label ? atom.pipe(Atom.withLabel(input.label)) : atom;
}
