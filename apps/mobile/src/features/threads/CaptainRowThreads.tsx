import {
  captainMoreText,
  captainPreviewLineLabel,
  captainThreadsText,
  type CaptainPreview,
  type CaptainPreviewLine,
} from "@t3tools/client-runtime/state/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";

const LINE_TONE: Record<CaptainPreviewLine["state"], { dot: string; label: string }> = {
  "needs-you": { dot: "bg-warning-foreground", label: "text-warning-foreground" },
  working: { dot: "bg-adaptive-sky-600-400", label: "text-adaptive-sky-600-400" },
  waiting: { dot: "bg-foreground-muted", label: "text-foreground-muted" },
  failed: { dot: "bg-danger-foreground", label: "text-danger-foreground" },
};

interface RowTone {
  readonly text: string;
  readonly icon: string;
  readonly time: string;
}

// The status line is 17 pt high; the slop makes each of its two buttons a 44 pt target.
const COUNT_HIT_SLOP = { top: 14, bottom: 14, left: 12, right: 4 } as const;
const FOLD_HIT_SLOP = { top: 14, bottom: 14, left: 4, right: 20 } as const;
const PREVIEW_HIT_SLOP = { top: 4, bottom: 8 } as const;

function LineContent(props: {
  readonly line: CaptainPreviewLine;
  readonly tone: RowTone;
  readonly selected: boolean;
}) {
  const m = useMessages();
  const tone = LINE_TONE[props.line.state];
  return (
    <>
      <View className={cn("size-1.5 rounded-full", tone.dot)} />
      <Text className={cn("min-w-0 flex-1 text-xs", props.tone.time)} numberOfLines={1}>
        {props.line.title}
      </Text>
      <Text className={cn("text-xs", props.selected ? props.tone.time : tone.label)}>
        {captainPreviewLineLabel(props.line, m)}
      </Text>
    </>
  );
}

/**
 * What stands under a captain's title: its status, how many threads it has, and a line for each
 * that is live. The row speaks for all of it, so a screen reader acts through the row's actions.
 */
export function CaptainRowThreads(props: {
  readonly status: string | null;
  /** Threads at work, counted beside the captain's own words while their lines are folded. */
  readonly working: number;
  readonly preview: CaptainPreview;
  readonly folded: boolean;
  readonly tone: RowTone;
  readonly selected: boolean;
  /** Off while threads are being picked, so a tap anywhere picks the captain. */
  readonly interactive: boolean;
  readonly onToggle: () => void;
  readonly onShowAll: () => void;
  readonly onOpen: (thread: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const { preview, tone } = props;
  const asking = preview.lines.filter((line) => line.state === "needs-you");
  const others = preview.lines.filter((line) => line.state !== "needs-you");
  return (
    <View pointerEvents={props.interactive ? "auto" : "none"}>
      <View className="flex-row items-start gap-2">
        <Text className={cn("min-w-0 flex-1 text-xs", tone.time)} numberOfLines={2}>
          {props.status ?? ""}
        </Text>
        {props.folded && props.working > 0 ? (
          <View className="flex-row items-center gap-1">
            <SymbolView name="robot" size={12} tintColorClassName={tone.icon} />
            <Text className={cn("text-xs tabular-nums", tone.text)}>{props.working}</Text>
          </View>
        ) : null}
        {preview.total > 0 ? (
          <Pressable hitSlop={COUNT_HIT_SLOP} onPress={props.onShowAll}>
            <Text className={cn("text-xs tabular-nums", tone.text)}>
              {captainThreadsText(preview.total, m)}
            </Text>
          </Pressable>
        ) : null}
        {preview.lines.length > 0 ? (
          <Pressable className="py-0.5" hitSlop={FOLD_HIT_SLOP} onPress={props.onToggle}>
            <SymbolView
              name={props.folded ? "chevron.right" : "chevron.down"}
              size={12}
              tintColorClassName={tone.icon}
            />
          </Pressable>
        ) : null}
      </View>
      {props.folded
        ? null
        : asking.map((line) => (
            <Pressable
              key={scopedThreadKey(line.environmentId, line.threadId)}
              className="min-h-[44px] flex-row items-center gap-2 android:min-h-[48px]"
              onPress={() =>
                props.onOpen({ environmentId: line.environmentId, threadId: line.threadId })
              }
            >
              <LineContent line={line} tone={tone} selected={props.selected} />
            </Pressable>
          ))}
      {!props.folded && (others.length > 0 || preview.more > 0) ? (
        <Pressable
          className={cn("gap-1", asking.length === 0 && "mt-1")}
          hitSlop={PREVIEW_HIT_SLOP}
          onPress={props.onShowAll}
        >
          {others.map((line) => (
            <View
              key={scopedThreadKey(line.environmentId, line.threadId)}
              className="flex-row items-center gap-2"
            >
              <LineContent line={line} tone={tone} selected={props.selected} />
            </View>
          ))}
          {preview.more > 0 ? (
            <Text className={cn("pl-3.5 text-xs tabular-nums", tone.text)}>
              {captainMoreText(preview.more, m)}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}
