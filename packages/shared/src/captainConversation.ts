import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { CAPTAIN_ROLE_ITEM_PREFIX, sentMessageFromToolItem } from "./toolOutput.ts";

type StreamedItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" | "reasoning" }
>;
/** A turn item, or the quiet thread's copy of one, which leaves the streamed text and its time off. */
type CaptainItem = OrchestrationV2TurnItem | Omit<StreamedItem, "text" | "updatedAt">;

/** Cards only the user can answer, failures, and the user's own Stop: T3 shows these, not the captain. */
export const CAPTAIN_SHOWN_ITEM_TYPES = [
  "error",
  "feedback_request",
  "handoff_request",
  "link_request",
  "run_interrupt_request",
  "secret_request",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

const SHOWN_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set(CAPTAIN_SHOWN_ITEM_TYPES);

/** An item without any time counts as the captain's. */
export function isFromBeforeCaptain(item: CaptainItem, promotedAtMs: number): boolean {
  const at = item.startedAt ?? ("updatedAt" in item ? item.updatedAt : null);
  return at !== null && DateTime.toEpochMillis(at) < promotedAtMs;
}

/**
 * Whether a captain's conversation shows this item: everything from before the promotion, then only
 * what the user wrote and what the captain sent with `message_user`. The server pages by this same
 * rule, so a page of history is never all hidden work.
 */
export function isShownByCaptain(item: CaptainItem, promotedAtMs: number): boolean {
  if (isFromBeforeCaptain(item, promotedAtMs)) return true;
  switch (item.type) {
    case "user_message":
      return item.createdBy === "user";
    case "dynamic_tool":
      return item.status === "completed" && sentMessageFromToolItem(item) !== undefined;
    case "system_notice":
      // A move that was undone before the captain heard of it leaves a cancelled marker.
      return item.id.startsWith(CAPTAIN_ROLE_ITEM_PREFIX) && item.status !== "cancelled";
    // A lost session is handed to the same model again, which changes nothing for the user.
    case "handoff":
      return (
        item.fromProviderInstanceIds.some((id) => id !== item.toProviderInstanceId) ||
        item.fromModelSelections?.some(({ model }) => model !== item.toModel) === true
      );
    default:
      return SHOWN_TYPES.has(item.type);
  }
}
