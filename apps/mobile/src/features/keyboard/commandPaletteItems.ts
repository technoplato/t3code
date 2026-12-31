import { compareCaptainsForPalette } from "@t3tools/client-runtime/keybinding-rebind";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { insertLead } from "@t3tools/client-runtime/state/thread-search";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { CaptainKind } from "@t3tools/contracts/orchestrationV2";
import {
  foldSearchQuery,
  isMessagePhraseMatch,
  isNamePhraseMatch,
  PALETTE_SECONDARY_LIMIT,
  PALETTE_THREAD_LIMIT,
  rankSearchGroups,
  scoreSearchTerms,
  scoreThreadSearch,
  type SearchMatchHint,
  type SearchRange,
  type SearchTermsMatch,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

export interface CommandPaletteItem {
  readonly key: string;
  readonly kind: "action" | "submenu" | "project" | "thread";
  readonly project?: EnvironmentProject;
  readonly icon?: AppSymbolName;
  readonly title: string;
  /** Title shown when surfaced directly in root search outside its submenu. */
  readonly nestedTitle?: string;
  /** Extra search phrases used when surfaced directly in root search. */
  readonly nestedSearchTerms?: ReadonlyArray<string>;
  readonly detail?: string;
  readonly searchTerms: ReadonlyArray<string>;
  /** Thread rows rank by match quality and use instead of by `searchTerms`. */
  readonly threadSearch?: ThreadSearchSubject;
  readonly captainKind?: CaptainKind;
  readonly shortcutCommand?: KeybindingCommand;
  /** Listed last in its group, as the thread already open. */
  readonly secondary?: boolean;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  /** Children when `kind === "submenu"`. */
  readonly submenuItems?: ReadonlyArray<CommandPaletteItem>;
  readonly run: () => void;
}

export interface CommandPaletteResult extends CommandPaletteItem {
  /** Listed because its messages match; the row shows the message snippet. */
  readonly fromMessages?: boolean;
  /** The message match listed among the threads, so it takes no "In messages" heading. */
  readonly leads?: boolean;
  /** Matched only by its project or environment name; the leading message match goes above it. */
  readonly contextOnly?: boolean;
  /** Title ranges the query matched, for highlighting. */
  readonly titleRanges?: ReadonlyArray<SearchRange>;
  /** Shown in place of the detail when the match is not in the title. */
  readonly matchHint?: SearchMatchHint;
}

/** Flattens submenu choices into root-searchable rows when the query goes past the submenu stem. */
function buildMobileNestedSearchItems(
  items: ReadonlyArray<CommandPaletteItem>,
  foldedQuery: string,
): CommandPaletteItem[] {
  const topLevelTitles = new Set(items.map((item) => item.title));
  return items.flatMap((parent) => {
    if (parent.kind !== "submenu" || !parent.submenuItems?.length) return [];
    const stem = parent.title.replace(/(\.\.\.|…)$/u, "");
    if (foldSearchQuery(stem).startsWith(foldedQuery)) return [];
    const prefix = stem === parent.title ? `${stem}: ` : `${stem.trimEnd()} `;
    return parent.submenuItems.flatMap((child): CommandPaletteItem[] => {
      if (child.kind !== "action") return [];
      const title = child.nestedTitle ?? `${prefix}${child.title}`;
      if (topLevelTitles.has(title)) return [];
      return [
        {
          ...child,
          title,
          searchTerms: child.nestedSearchTerms ? [title, ...child.nestedSearchTerms] : [title],
        },
      ];
    });
  });
}

/** Ranks items inside an open submenu while preserving author order when query is empty. */
export function filterCommandPaletteSubmenuItems(
  items: ReadonlyArray<CommandPaletteItem>,
  query: string,
): CommandPaletteResult[] {
  const normalizedQuery = foldSearchQuery(query.startsWith(">") ? query.slice(1) : query);
  if (!normalizedQuery) return [...items];

  const groups = rankSearchGroups([{ group: "submenu", items }], (item, options) =>
    scoreSearchTerms(normalizedQuery, [item.title, ...item.searchTerms], options),
  );
  return groups.flatMap(({ ranked }) =>
    ranked.map(({ item, match }): CommandPaletteResult => ({ ...item, titleRanges: match.ranges })),
  );
}

/**
 * Names holding the whole query, then exact message phrases, precede weaker matches,
 * as in the web palette.
 */
export function filterCommandPaletteItems(
  items: ReadonlyArray<CommandPaletteItem>,
  query: string,
  messageMatchKeys: ReadonlyArray<string>,
  now = Date.now(),
  currentMessageMatches?: ReadonlyMap<string, { readonly quality?: number | undefined }>,
  /** The key of the message match that leads; see `leadFor`. */
  leadKey: string | null = null,
): CommandPaletteResult[] {
  const actionsOnly = query.startsWith(">");
  const normalizedQuery = foldSearchQuery(actionsOnly ? query.slice(1) : query);
  const isActionLike = (item: CommandPaletteItem) =>
    item.kind === "action" || item.kind === "submenu";
  const candidates = actionsOnly ? items.filter(isActionLike) : items;
  if (!normalizedQuery) {
    const visible = candidates.filter((item) => item.kind !== "project");
    if (actionsOnly) return visible;
    const captains = visible
      .filter((item) => item.captainKind !== undefined)
      .sort((left, right) => compareCaptainsForPalette(left, right));
    const others = visible.filter((item) => item.captainKind === undefined);
    return [...captains, ...others];
  }

  const nestedItems = buildMobileNestedSearchItems(candidates, normalizedQuery);
  const captainCandidates: CommandPaletteItem[] = [];
  const regularThreadCandidates: CommandPaletteItem[] = [];
  if (!actionsOnly) {
    for (const item of candidates) {
      if (item.kind !== "thread") continue;
      if (item.captainKind !== undefined) {
        captainCandidates.push(item);
      } else {
        regularThreadCandidates.push(item);
      }
    }
  }
  const groupDefs: Array<{
    readonly group: "captain" | "action" | "nested" | "thread" | "project";
    readonly items: ReadonlyArray<CommandPaletteItem>;
  }> = [
    ...(captainCandidates.length > 0
      ? [{ group: "captain" as const, items: captainCandidates }]
      : []),
    { group: "action", items: candidates.filter(isActionLike) },
    ...(nestedItems.length > 0 ? [{ group: "nested" as const, items: nestedItems }] : []),
    ...(!actionsOnly
      ? [
          { group: "thread" as const, items: regularThreadCandidates },
          {
            group: "project" as const,
            items: candidates.filter((item) => item.kind === "project"),
          },
        ]
      : []),
  ];

  const groups = rankSearchGroups(
    groupDefs,
    (
      item,
      options,
    ):
      | (SearchTermsMatch & {
          explain?: () => SearchMatchHint | undefined;
          contextOnly?: boolean;
        })
      | null => {
      const match = item.threadSearch
        ? scoreThreadSearch(normalizedQuery, item.threadSearch, now, options)
        : scoreSearchTerms(normalizedQuery, [item.title, ...item.searchTerms], options);
      // The open thread, listed last, does not decide where its group sits. Captains keep natural rank.
      return match && item.secondary && item.captainKind === undefined
        ? { ...match, groupQuality: 0 }
        : match;
    },
  );
  const threadsMatch = groups.some(({ group }) => group === "thread" || group === "captain");
  const phraseKeys = new Set(
    currentMessageMatches
      ? messageMatchKeys.filter((key) =>
          isMessagePhraseMatch(currentMessageMatches.get(key)?.quality),
        )
      : [],
  );
  const captainRanked: CommandPaletteResult[] = [];
  const namePhrases: CommandPaletteResult[] = [];
  const ranked: CommandPaletteResult[] = [];
  for (const { group, ranked: entries } of groups) {
    if (group === "captain") {
      let remaining = PALETTE_THREAD_LIMIT;
      for (const { item, match } of entries) {
        if (remaining === 0) break;
        const matchHint = match.explain?.();
        captainRanked.push({
          ...item,
          titleRanges: match.ranges,
          ...(matchHint ? { matchHint } : {}),
        });
        remaining -= 1;
      }
      continue;
    }
    const limit =
      group === "thread"
        ? PALETTE_THREAD_LIMIT
        : group === "nested" || (threadsMatch && !actionsOnly)
          ? PALETTE_SECONDARY_LIMIT
          : entries.length;
    let remaining = limit;
    for (const { item, match } of [...entries].sort(
      (left, right) => Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false),
    )) {
      if (remaining === 0) break;
      const namePhrase = !item.secondary && phraseKeys.size > 0 && isNamePhraseMatch(match.quality);
      if (!namePhrase && phraseKeys.has(item.key)) continue;
      const matchHint = match.explain?.();
      const result = {
        ...item,
        titleRanges: match.ranges,
        ...(matchHint ? { matchHint } : {}),
        ...(match.contextOnly ? { contextOnly: true } : {}),
      };
      (namePhrase ? namePhrases : ranked).push(result);
      remaining -= 1;
    }
  }
  if (actionsOnly || messageMatchKeys.length === 0) return [...captainRanked, ...ranked];

  const listed = new Set([...captainRanked, ...namePhrases, ...ranked].map((item) => item.key));
  const threadByKey = new Map(
    items.filter((item) => item.kind === "thread").map((item) => [item.key, item]),
  );
  // `messageMatchKeys` arrive cut to what the palette shows; see `nextShownOrder`.
  const phrases: CommandPaletteResult[] = [];
  const fromMessages: CommandPaletteResult[] = [];
  for (const key of messageMatchKeys) {
    const item = threadByKey.get(key);
    if (item && !listed.has(key)) {
      (phraseKeys.has(key) ? phrases : fromMessages).push({ ...item, fromMessages: true });
    }
  }
  const lead = ranked.some((item) => item.contextOnly)
    ? fromMessages.find((item) => item.key === leadKey)
    : undefined;
  if (lead === undefined) {
    return [...captainRanked, ...namePhrases, ...phrases, ...ranked, ...fromMessages];
  }
  return [
    ...captainRanked,
    ...namePhrases,
    ...phrases,
    ...insertLead(ranked, { ...lead, leads: true }, (item) => item.contextOnly === true),
    ...fromMessages.filter((item) => item !== lead),
  ];
}

export function nextPaletteIndex(index: number, direction: -1 | 1, count: number) {
  return count === 0 ? 0 : (index + direction + count) % count;
}
