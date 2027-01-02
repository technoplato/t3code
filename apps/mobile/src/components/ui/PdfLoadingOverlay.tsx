import {
  formatPdfDownloadProgress,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "./AppSymbol";
import { AppText as Text } from "./AppText";
import { Button } from "./Button";
import { Progress } from "./Progress";

export interface PdfLoadingViewProps {
  readonly fileName: string;
  readonly phase: "resolving" | "downloading" | "error";
  readonly progress?: PdfDownloadProgress | null;
  readonly errorMessage?: string | null;
  readonly onCancel?: () => void;
  readonly onRetry?: () => void;
  readonly onShare?: () => void;
  readonly sharing?: boolean;
  /** Renders as a centered modal card over a dimmed backdrop when true, or full surface otherwise. */
  readonly variant?: "modal" | "surface";
}

/**
 * Immediate 0 ms PDF loading & error recovery surface shared across iOS/Android
 * full-screen preview modals and Files tab PDF views.
 */
export function PdfLoadingView(props: PdfLoadingViewProps) {
  const gt = useGT();
  const isError = props.phase === "error";
  const progressText =
    props.phase === "downloading" && props.progress
      ? formatPdfDownloadProgress(props.progress)
      : null;
  const statusLabel =
    props.phase === "resolving" ? gt`Preparing PDF…` : (progressText ?? gt`Downloading PDF…`);
  const fraction =
    props.phase === "downloading" && props.progress?.fraction !== null
      ? props.progress?.fraction
      : undefined;

  const card = (
    <View className="w-full max-w-sm gap-4 rounded-2xl border border-border bg-sheet-solid p-5">
      <View className="flex-row items-center gap-3">
        <View
          className={
            isError
              ? "h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger/15"
              : "h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-subtle"
          }
        >
          <SymbolView
            name={isError ? "exclamationmark.triangle" : "doc.richtext"}
            size={20}
            tintColorClassName={isError ? "accent-danger-foreground" : "accent-primary"}
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            className="text-sm font-t3-semibold text-foreground"
            numberOfLines={2}
            ellipsizeMode="middle"
          >
            {props.fileName}
          </Text>
          {!isError ? (
            <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {statusLabel}
            </Text>
          ) : null}
        </View>
      </View>

      {isError ? (
        <>
          <Text className="text-xs leading-relaxed text-foreground-muted">
            {props.errorMessage ||
              gt`The PDF could not be loaded. Check the connection and try again.`}
          </Text>
          <View className="flex-row flex-wrap items-center justify-end gap-2">
            {props.onCancel ? (
              <Button label={gt`Cancel`} tone="text" size="compact" onPress={props.onCancel} />
            ) : null}
            {props.onShare ? (
              <Button
                label={gt`Save or share`}
                tone="secondary"
                size="compact"
                loading={props.sharing}
                disabled={props.sharing}
                onPress={props.onShare}
              />
            ) : null}
            {props.onRetry ? (
              <Button label={gt`Try again`} tone="primary" size="compact" onPress={props.onRetry} />
            ) : null}
          </View>
        </>
      ) : (
        <>
          <Progress value={fraction} label={statusLabel} className="w-full" />
          {props.onCancel ? (
            <View className="items-end">
              <Button label={gt`Cancel`} tone="text" size="compact" onPress={props.onCancel} />
            </View>
          ) : null}
        </>
      )}
    </View>
  );

  if (props.variant === "modal") {
    return <View className="flex-1 items-center justify-center bg-backdrop p-6">{card}</View>;
  }

  return <View className="flex-1 items-center justify-center bg-card p-6">{card}</View>;
}
