import {
  captainMoreText,
  captainPreviewLineLabel,
  captainThreadsText,
  type CaptainPreview,
  type CaptainPreviewLine,
} from "@t3tools/client-runtime/state/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { Platform, Pressable, View } from "react-native";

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

// A finger's height. `hitSlop` stops at the parent's edge, so each button is a real box this size.
const TARGET = Platform.OS === "android" ? 48 : 44;
const STATUS_LINE_HEIGHT = 17;
const REACH = TARGET - STATUS_LINE_HEIGHT;
const CONTROL = { minWidth: TARGET, minHeight: TARGET } as const;
const CONTROL_REACHING_UP = { ...CONTROL, marginTop: -REACH, paddingTop: REACH } as const;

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
      <Text
        className={cn("shrink-0 text-xs", props.selected ? props.tone.time : tone.label)}
        numberOfLines={1}
      >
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
  /** Nothing to tap stands beside the title, so the buttons may use its room. */
  readonly reachesUp: boolean;
  readonly onToggle: () => void;
  readonly onShowAll: () => void;
  readonly onOpen: (thread: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const { preview, tone } = props;
  const shown = props.folded ? [] : preview.lines;
  const asking = shown.filter((line) => line.state === "needs-you");
  const others = shown.filter((line) => line.state !== "needs-you");
  const control = props.reachesUp ? CONTROL_REACHING_UP : CONTROL;
  const count =
    preview.total > 0 ? (
      <Pressable
        className={props.status === null ? "items-start" : "items-end"}
        style={control}
        onPress={props.onShowAll}
      >
        <Text className={cn("text-xs tabular-nums", tone.text)} numberOfLines={1}>
          {captainThreadsText(preview.total, m)}
        </Text>
      </Pressable>
    ) : null;
  return (
    <View pointerEvents={props.interactive ? "auto" : "none"}>
      <View className="flex-row items-start gap-2">
        {props.status === null ? (
          <>
            {count}
            <View className="flex-1" />
          </>
        ) : (
          <Text className={cn("min-w-0 flex-1 text-xs", tone.time)} numberOfLines={2}>
            {props.status}
          </Text>
        )}
        {props.folded && props.working > 0 ? (
          <View className="flex-row items-center gap-1">
            <SymbolView name="robot" size={12} tintColorClassName={tone.icon} />
            <Text className={cn("text-xs tabular-nums", tone.text)}>{props.working}</Text>
          </View>
        ) : null}
        {props.folded && preview.failed > 0 ? (
          <View className="flex-row items-center gap-1">
            <SymbolView
              name="exclamationmark.triangle"
              size={12}
              tintColorClassName={props.selected ? tone.icon : "accent-danger-foreground"}
            />
            <Text
              className={cn(
                "text-xs tabular-nums",
                props.selected ? tone.text : "text-danger-foreground",
              )}
            >
              {preview.failed}
            </Text>
          </View>
        ) : null}
        {props.status === null ? null : count}
        {preview.lines.length > 0 ? (
          <Pressable className="items-end" style={control} onPress={props.onToggle}>
            <View className="py-0.5">
              <SymbolView
                name={props.folded ? "chevron.right" : "chevron.down"}
                size={12}
                tintColorClassName={tone.icon}
              />
            </View>
          </Pressable>
        ) : null}
      </View>
      {asking.map((line) => (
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
      {others.length > 0 || (!props.folded && preview.more > 0) ? (
        <Pressable
          className="min-h-[44px] justify-center gap-1 android:min-h-[48px]"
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
