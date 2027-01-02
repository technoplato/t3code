import type { ThreadListShelfSpacerItem } from "./thread-list-shelf-anchor";
import type { ThreadListRowItem } from "./threadList";

/** What a list row may be recycled into. A captain's card changes height by several lines. */
export function threadListItemType(
  item: ThreadListRowItem | ThreadListShelfSpacerItem | { readonly type: "list-show-more" },
): string {
  if (item.type !== "list-thread") return item.type;
  const { thread, variant } = item.item;
  return variant === "card" && thread.captain ? "list-thread:captain" : `list-thread:${variant}`;
}
