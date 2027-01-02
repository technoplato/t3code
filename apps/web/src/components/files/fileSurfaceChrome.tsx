import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { readFilePreviewSize } from "@t3tools/client-runtime/file-preview";
import {
  formatPdfDownloadProgress,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import { FileTextIcon } from "lucide-react";

import { T, useGT, useMessages } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { Spinner } from "~/components/ui/spinner";
import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";
import diffThemeCss from "~/lib/diffTheme.css?inline";
import fileLinkRevealCss from "./fileLinkReveal.css?inline";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn, isMacPlatform } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export const FILE_SURFACE_SUBHEADER_CLASS =
  "flex h-10 min-h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent";

export const FILE_LINK_REVEAL_ATTRIBUTE = "data-file-link-reveal";

export const FILE_LINK_REVEAL_UNSAFE_CSS = diffThemeCss + "\n" + fileLinkRevealCss;

export function FileSurfaceAction(props: {
  readonly label: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  /** Keeps a disabled button focusable, so pressing it does not drop keyboard focus. */
  readonly focusableWhenDisabled?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const pressed = props.pressed;
  const disabled = props.disabled ?? false;
  const focusable = disabled && props.focusableWhenDisabled === true;
  return (
    <SharedTooltipTrigger
      render={
        pressed === undefined ? (
          <Button
            type="button"
            className="shrink-0"
            disabled={disabled && !focusable}
            aria-disabled={focusable || undefined}
            onClick={focusable ? undefined : props.onPress}
            aria-label={props.label}
            variant="ghost"
            size="icon-sm"
          >
            {props.children}
          </Button>
        ) : (
          <Toggle
            className="shrink-0"
            pressed={pressed}
            disabled={props.disabled ?? false}
            onPressedChange={props.onPress}
            aria-label={props.label}
            variant="ghost"
            size="sm"
          >
            {props.children}
          </Toggle>
        )
      }
      label={props.label}
    />
  );
}

export function FileSurfaceNotice(props: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="shrink-0 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground"
    >
      {props.children}
    </div>
  );
}

export function FileSurfaceLoading(props: {
  readonly className?: string;
  readonly title?: string | undefined;
  readonly status?: string | undefined;
  readonly progress?: PdfDownloadProgress | null | undefined;
  readonly onCancel?: (() => void) | undefined;
}) {
  const gt = useGT();
  const hasRichState =
    props.title !== undefined ||
    props.status !== undefined ||
    props.progress !== undefined ||
    props.onCancel !== undefined;

  if (!hasRichState) {
    return (
      <div
        role="status"
        aria-label={gt`Loading file`}
        className={cn(
          "flex min-h-0 flex-1 items-center justify-center text-muted-foreground",
          props.className,
        )}
      >
        <Spinner size="lg" />
      </div>
    );
  }

  const progressText = props.progress ? formatPdfDownloadProgress(props.progress) : null;
  const fraction = props.progress?.fraction ?? null;
  const percent = fraction !== null ? Math.round(fraction * 100) : null;
  const statusLine = progressText ?? props.status ?? gt`Loading file…`;

  return (
    <div
      role="status"
      aria-label={props.title ? gt`Loading ${{ name: props.title }}` : gt`Loading file`}
      className={cn(
        "flex min-h-0 flex-1 items-center justify-center p-6 text-muted-foreground",
        props.className,
      )}
    >
      <div className="flex w-full max-w-xs flex-col gap-3 rounded-xl border border-border/70 bg-card p-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-foreground">
            {fraction === null ? (
              <Spinner size="sm" />
            ) : (
              <FileTextIcon aria-hidden="true" className="size-4" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            {props.title ? (
              <p dir="ltr" className="truncate text-xs font-medium text-foreground">
                {props.title}
              </p>
            ) : null}
            <p className="truncate text-2xs tabular-nums text-muted-foreground">{statusLine}</p>
          </div>
        </div>
        <div
          role="progressbar"
          aria-label={statusLine}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          {percent !== null ? (
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-100 ease-out"
              style={{ width: `${Math.max(2, percent)}%` }}
            />
          ) : (
            <div className="h-full w-1/3 rounded-full bg-primary/60 motion-safe:animate-pulse" />
          )}
        </div>
        {props.onCancel ? (
          <div className="flex justify-end">
            <Button type="button" size="xs" variant="ghost" onClick={props.onCancel}>
              <T>Cancel</T>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface FileDownloadSize {
  readonly src?: string | undefined;
  readonly sizeBytes?: number | undefined;
}

function FilePreviewDownloadSize({ src, sizeBytes }: FileDownloadSize) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const [headerSize, setHeaderSize] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read missing file metadata without downloading the body.
  useEffect(() => {
    if ((sizeBytes ?? 0) > 0 || !src) return;
    const controller = new AbortController();
    void readFilePreviewSize(src, controller.signal).then((size) => {
      if (!controller.signal.aborted) setHeaderSize(size);
    });
    return () => controller.abort();
  }, [src, sizeBytes]);
  const size = (sizeBytes || headerSize) ?? 0;
  return size > 0 ? (
    <p className="text-muted-foreground tabular-nums">
      {formatAttachmentSize(size, messages, locale)}
    </p>
  ) : null;
}

export function FileSurfaceFailure(props: {
  readonly message: string;
  readonly onRetry?: (() => void) | undefined;
  readonly onLoadAnyway?: (() => void) | undefined;
  readonly downloadSize?: FileDownloadSize | undefined;
  readonly actions?: ReactNode;
}) {
  const action = props.onLoadAnyway ?? props.onRetry;
  return (
    <div
      role="alert"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs leading-relaxed"
    >
      <div className="space-y-1">
        <p className="text-destructive">{props.message}</p>
        {props.onLoadAnyway && props.downloadSize ? (
          <FilePreviewDownloadSize key={props.downloadSize.src} {...props.downloadSize} />
        ) : null}
      </div>
      {action || props.actions ? (
        <div className="flex items-center gap-1">
          {action ? (
            <Button type="button" size="xs" variant="outline" onClick={action}>
              {props.onLoadAnyway ? <T>Load anyway</T> : <T>Try again</T>}
            </Button>
          ) : null}
          {props.actions}
        </div>
      ) : null}
    </div>
  );
}

export function isScopedSelectAllEvent(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return false;
  const mac = isMacPlatform(navigator.platform);
  // React bubbles keys from portaled children (the image dialog) through this surface.
  return (
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    resolveEventKeys(event).has("a") &&
    isElementOfAnyWindow(event.target) &&
    event.currentTarget.contains(event.target)
  );
}

/** Cmd/Ctrl+A inside a preview selects only that preview, not the whole app. */
export function selectRenderedContentOnSelectAll(event: ReactKeyboardEvent<HTMLElement>) {
  // composedPath()[0] sees inputs inside shadow roots, such as a code cell's Find bar.
  const origin = event.nativeEvent.composedPath()[0];
  if (
    !isScopedSelectAllEvent(event) ||
    (origin && isElementOfAnyWindow(origin) && origin.matches("input, textarea"))
  ) {
    return;
  }
  event.preventDefault();
  event.currentTarget.ownerDocument.getSelection()?.selectAllChildren(event.currentTarget);
}
