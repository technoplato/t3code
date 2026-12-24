import { deriveReasoningThoughtMeta } from "@t3tools/client-runtime/work-log/reasoning-timeline";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { ThreadFeedActivity } from "@t3tools/client-runtime/work-log/thread-feed";

function activityReasoningTiming(row: ThreadFeedActivity) {
  const item = row.projectedItem.item;
  const startedAtMs = item.startedAt !== null ? DateTime.toEpochMillis(item.startedAt) : null;
  const completedAtMs = item.completedAt !== null ? DateTime.toEpochMillis(item.completedAt) : null;
  const fallbackAtMs = DateTime.toEpochMillis(item.updatedAt);
  const live =
    row.live === true || (item.completedAt === null && row.lifecycleStatus === "inProgress");
  return { startedAtMs, completedAtMs, fallbackAtMs, live };
}

function activityReasoningText(row: ThreadFeedActivity): string {
  const item = row.projectedItem.item;
  if (item.type === "reasoning") return item.text;
  return row.workEntry.detail ?? "";
}

/**
 * Minimal vertical "thought ledger" for one or more consecutive reasoning items:
 * a 1pt left rail, 5px nodes, quiet `time · duration` line with seconds, and a
 * dotted pacing break whenever >= 30s elapsed between consecutive thoughts.
 */
export function ThreadReasoningLedger(props: {
  readonly activities: ReadonlyArray<ThreadFeedActivity>;
  readonly formatClock: (timestampMs: number) => string;
  readonly renderReasoning: (text: string) => ReactNode;
  readonly renderRow?: (row: ThreadFeedActivity) => ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const thoughtsMeta = deriveReasoningThoughtMeta(props.activities.map(activityReasoningTiming));

  return (
    <View>
      {props.activities.map((row, index) => {
        const meta = thoughtsMeta[index]!;
        const nextMeta = thoughtsMeta[index + 1];
        const isFirst = index === 0;
        const isLast = index === props.activities.length - 1;
        const hasGapBefore = meta.gapBeforeMs !== null;
        const hasGapAfter = nextMeta !== undefined && nextMeta.gapBeforeMs !== null;
        const clockLabel = meta.clockAtMs !== null ? props.formatClock(meta.clockAtMs) : "";
        const durationLabel =
          meta.durationMs !== null ? formatDuration(meta.durationMs, messages) : "";
        const metaLine =
          clockLabel && durationLabel
            ? `${clockLabel} · ${durationLabel}`
            : clockLabel || durationLabel;
        const hasMetaLine = metaLine.length > 0;
        const dotTop = hasMetaLine ? 4.5 : 7.5;
        const railTop = isFirst || hasGapBefore ? dotTop + 2.5 : 0;

        return (
          <Fragment key={row.id}>
            {hasGapBefore && meta.gapBeforeMs !== null ? (
              <View
                className="relative"
                style={{ marginLeft: 2, paddingLeft: 13, paddingTop: 2, paddingBottom: 10 }}
              >
                <View
                  pointerEvents="none"
                  accessible={false}
                  style={{
                    position: "absolute",
                    left: -0.5,
                    top: 3,
                    gap: 3,
                  }}
                >
                  <View className="size-[2px] rounded-full bg-dot-separator" />
                  <View className="size-[2px] rounded-full bg-dot-separator" />
                  <View className="size-[2px] rounded-full bg-dot-separator" />
                </View>
                <Text
                  selectable={false}
                  className="text-3xs text-foreground-tertiary"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {gt({
                    context: "elapsed pause between consecutive model thoughts, e.g. 53s later",
                  })`${{ duration: formatDuration(meta.gapBeforeMs, messages) }} later`}
                </Text>
              </View>
            ) : null}
            <View
              className="relative"
              style={{
                marginLeft: 2,
                paddingLeft: 13,
                paddingBottom: isLast ? 0 : hasGapAfter ? 8 : 14,
              }}
            >
              <View
                pointerEvents="none"
                accessible={false}
                className="bg-dot-separator"
                style={{
                  position: "absolute",
                  left: 0,
                  top: railTop,
                  bottom: isLast ? 4 : hasGapAfter ? 2 : 0,
                  width: 1,
                }}
              />
              <View
                pointerEvents="none"
                accessible={false}
                className={cn(
                  "rounded-full",
                  meta.live ? "bg-foreground" : "bg-foreground-tertiary",
                )}
                style={{
                  position: "absolute",
                  left: -2,
                  top: dotTop,
                  width: 5,
                  height: 5,
                }}
              />
              {hasMetaLine ? (
                <Text
                  selectable={false}
                  className="text-3xs text-foreground-tertiary"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {metaLine}
                </Text>
              ) : null}
              <View className={hasMetaLine ? "mt-0.5" : undefined}>
                {props.renderRow
                  ? props.renderRow(row)
                  : props.renderReasoning(activityReasoningText(row))}
              </View>
            </View>
          </Fragment>
        );
      })}
    </View>
  );
}
