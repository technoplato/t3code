import { useMessages, useGT } from "gt-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
} from "lucide-react";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import type { ExpandedImageItem } from "~/components/chat/ExpandedImagePreview";
import { Spinner } from "~/components/ui/spinner";
import { isContextMenuOpen } from "~/contextMenuFallback";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { observeResize } from "~/lib/observeResize";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { useNativeMediaDrag } from "~/useNativeMediaDrag";
import { AttachmentImage } from "../media/AttachmentImage";
import { cancelDetachedImage } from "../media/cancelDetachedImage";
import { FileSurfaceAction, FileSurfaceFailure } from "./fileSurfaceChrome";
import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";
import { previewErrorText } from "./previewFailureMessages";

const MIN_ZOOM = 0.05;

export interface SiblingImageNavigation {
  readonly index: number;
  readonly count: number;
  readonly onNavigate: (index: number) => void;
  readonly expandedItems: readonly ExpandedImageItem[];
}

const BLOCKED_KEYBOARD_TARGET_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="searchbox"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="tree"]',
  '[role="treeitem"]',
  '[role="slider"]',
  '[role="radio"]',
  '[role="spinbutton"]',
  '[role="menuitem"]',
  '[role="option"]',
  "[data-file-browser-panel]",
  ".cm-editor",
  ".monaco-editor",
  ".xterm",
].join(", ");

const OPEN_FLOATING_LAYER_SELECTOR = `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]`;

function isBlockedKeyboardTarget(target: EventTarget | null): boolean {
  if (!isElementOfAnyWindow(target)) return false;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) {
    return true;
  }
  return Boolean(target.closest(BLOCKED_KEYBOARD_TARGET_SELECTOR));
}

function hasForeignOpenFloatingLayer(doc: Document, root: Element): boolean {
  for (const layer of doc.querySelectorAll(OPEN_FLOATING_LAYER_SELECTOR)) {
    if (layer.getClientRects().length === 0) continue;
    const role = layer.getAttribute("role");
    if (role === "menu" || role === "listbox") return true;
    if (!layer.contains(root)) return true;
  }
  return false;
}

function isFocusInOtherPane(target: EventTarget | null, root: Element, doc: Document): boolean {
  if (!isElementOfAnyWindow(target)) return false;
  if (target === doc.body || target === doc.documentElement) return false;
  if (root.contains(target)) return false;
  const rootArea = root.closest("[data-workspace-area]");
  const targetArea = target.closest("[data-workspace-area]");
  if (targetArea !== null && targetArea !== rootArea) return true;
  return target.closest('[data-slot="sidebar"], [data-side-chat-pane], nav, aside') !== null;
}

export default function PreviewImageContent(props: {
  readonly src: string | null;
  readonly name: string;
  readonly mimeType?: string;
  readonly loading?: boolean;
  readonly loadError?: string | null;
  readonly onError?: (message: string) => void;
  readonly isLocalFile?: boolean;
  readonly siblingNav?: SiblingImageNavigation | undefined;
}) {
  const m = useMessages();
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const sizeFormat = new Intl.NumberFormat(useFormattingLocale());
  const [trackedSrc, setTrackedSrc] = useState(props.src);
  const [error, setError] = useState<string | null>(null);
  const [downloadTooLarge, setDownloadTooLarge] = useState<PreviewFailure | null>(null);
  const [loadAnyway, setLoadAnyway] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [natural, setNatural] = useState({ width: 0, height: 0, src: props.src ?? "" });
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);

  if (trackedSrc !== props.src) {
    setTrackedSrc(props.src);
    setError(null);
    setDownloadTooLarge(null);
    setLoadAnyway(false);
    setZoom(null);
    setNatural({ width: 0, height: 0, src: props.src ?? "" });
  }

  const allowLargeFile =
    props.isLocalFile === true || loadAnyway || (props.src?.startsWith("blob:") ?? false);
  const rootRef = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const activeError = props.loadError ?? error;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the image viewport before paint and observe resizes to keep fit-to-view scaling accurate.
  useLayoutEffect(() => {
    if (activeError || props.src === null) return;
    const node = ref.current;
    if (!node) return;
    // clientWidth rounds a fractional pane size up, and an image fitted to it overflows the pane.
    // The computed size keeps the fraction; it reads "auto" while an ancestor is display:none.
    const update = () => {
      const size = getComputedStyle(node);
      setViewport({
        width: Math.floor(Number.parseFloat(size.width) || 0),
        height: Math.floor(Number.parseFloat(size.height) || 0),
      });
    };
    update();
    return observeResize(node, update);
  }, [activeError, props.src]);

  const fit =
    natural.width && viewport
      ? Math.min(
          1,
          Math.max(1, viewport.width - 32) / natural.width,
          Math.max(1, viewport.height - 32) / natural.height,
        )
      : 1;
  const scale = zoom ?? fit;
  // Several pinch events can land before a render, so each one scales the pending zoom.
  const changeZoom = (factor: number) =>
    setZoom((current) => {
      const from = current ?? fit;
      // Fit can be below the manual minimum. Zooming out must not enlarge the image or leave fit.
      if (factor === 1 || (factor < 1 && from <= MIN_ZOOM)) return current;
      return Math.max(MIN_ZOOM, Math.min(8, from * factor));
    });
  // A trackpad pinch arrives as a ctrl wheel (Chromium, Electron) or as gesture events with a
  // cumulative scale (Safari). Without these the browser zooms the whole app instead of the image.
  const gestureScale = useRef(1);
  const wheelZoom = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey || !natural.width) return;
    event.preventDefault();
    changeZoom(Math.exp(-Math.max(-25, Math.min(25, event.deltaY)) / 100));
  });
  const gestureZoom = useEffectEvent((event: Event) => {
    if (!natural.width) return;
    event.preventDefault();
    const next = (event as Event & { scale?: number }).scale;
    if (typeof next !== "number" || !Number.isFinite(next) || next <= 0) return;
    if (event.type === "gesturechange") changeZoom(next / gestureScale.current);
    gestureScale.current = next;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React wheel listeners are passive and React has no gesture events, so only native listeners can stop a pinch from zooming the page.
  useEffect(() => {
    if (activeError || props.src === null) return;
    const node = ref.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => wheelZoom(event);
    const onGesture = (event: Event) => gestureZoom(event);
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("gesturestart", onGesture, { passive: false });
    node.addEventListener("gesturechange", onGesture, { passive: false });
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("gesturestart", onGesture);
      node.removeEventListener("gesturechange", onGesture);
    };
  }, [activeError, props.src]);

  const siblingNav = props.siblingNav;
  const hasSiblings = siblingNav !== undefined && siblingNav.count > 1;

  const handleSiblingKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      !hasSiblings ||
      expanded ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      isContextMenuOpen()
    ) {
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const root = rootRef.current;
    if (!root || root.getClientRects().length === 0) return;
    if (root.closest("[inert]")) return;
    if (ownerWindow.getComputedStyle(root).visibility === "hidden") return;

    const doc = ownerWindow.document;
    const activeElement = doc.activeElement;
    if (isBlockedKeyboardTarget(event.target) || isBlockedKeyboardTarget(activeElement)) return;
    if (hasForeignOpenFloatingLayer(doc, root)) return;
    if (
      isFocusInOtherPane(event.target, root, doc) ||
      isFocusInOtherPane(activeElement, root, doc)
    ) {
      return;
    }

    // Preserve horizontal arrow scrolling whenever the image is zoomed wider than its viewport.
    const scroller = ref.current;
    if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) return;

    if (event.key === "ArrowLeft" && siblingNav.index > 0) {
      event.preventDefault();
      siblingNav.onNavigate(siblingNav.index - 1);
    } else if (event.key === "ArrowRight" && siblingNav.index < siblingNav.count - 1) {
      event.preventDefault();
      siblingNav.onNavigate(siblingNav.index + 1);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to ArrowLeft/ArrowRight on the preview window for sibling image paging
  useEffect(() => {
    if (!hasSiblings || expanded) return;
    const onKeyDown = (event: KeyboardEvent) => handleSiblingKeyDown(event);
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [expanded, hasSiblings, ownerWindow]);

  const dragProps = useNativeMediaDrag({
    url: props.src ?? "",
    filename: props.name,
    mimeType: props.mimeType,
    enabled: !activeError && props.src !== null,
  });

  const expandedItems: ExpandedImageItem[] =
    siblingNav && siblingNav.expandedItems.length > 0
      ? siblingNav.expandedItems.map((item, index) =>
          index === siblingNav.index && natural.src && item.actionsSource
            ? {
                ...item,
                actionsSource: {
                  ...item.actionsSource,
                  copyImageSrc: natural.src,
                },
              }
            : item,
        )
      : [
          {
            src: props.src,
            name: props.name,
            ...(props.mimeType ? { mimeType: props.mimeType } : {}),
            actionsSource: {
              kind: "image",
              name: props.name,
              src: props.src,
              ...(natural.src ? { copyImageSrc: natural.src } : {}),
            },
          },
        ];

  if (activeError && !hasSiblings) {
    return (
      <FileSurfaceFailure
        message={activeError}
        downloadSize={
          props.src !== null
            ? { src: props.src, sizeBytes: downloadTooLarge?.sizeBytes }
            : undefined
        }
        onLoadAnyway={
          downloadTooLarge && !allowLargeFile
            ? () => {
                setError(null);
                setDownloadTooLarge(null);
                setLoadAnyway(true);
              }
            : undefined
        }
      />
    );
  }

  return (
    <div ref={rootRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-1 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          {hasSiblings ? (
            <div className="flex items-center gap-1">
              <FileSurfaceAction
                label={gt`Previous image`}
                disabled={siblingNav.index <= 0}
                onPress={() => siblingNav.onNavigate(siblingNav.index - 1)}
              >
                <ChevronLeftIcon className="size-3.5" />
              </FileSurfaceAction>
              <span
                className="min-w-11 text-center tabular-nums"
                aria-live="polite"
                aria-atomic="true"
              >
                {`${siblingNav.index + 1} / ${siblingNav.count}`}
              </span>
              <FileSurfaceAction
                label={gt`Next image`}
                disabled={siblingNav.index >= siblingNav.count - 1}
                onPress={() => siblingNav.onNavigate(siblingNav.index + 1)}
              >
                <ChevronRightIcon className="size-3.5" />
              </FileSurfaceAction>
            </div>
          ) : null}
          <span className="tabular-nums">
            {activeError
              ? props.name
              : natural.width
                ? `${sizeFormat.format(natural.width)} × ${sizeFormat.format(natural.height)}`
                : gt`Loading image…`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <FileSurfaceAction
            label={gt`Zoom out`}
            disabled={!natural.width || scale <= MIN_ZOOM}
            onPress={() => changeZoom(1 / 1.25)}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <span className="min-w-10 text-center tabular-nums">{Math.round(scale * 100)}%</span>
          <FileSurfaceAction
            label={gt`Zoom in`}
            disabled={!natural.width || scale >= 8}
            onPress={() => changeZoom(1.25)}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt`Fit image`}
            pressed={zoom === null}
            onPress={() => setZoom(null)}
          >
            <ScanIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label={gt`Actual image size`}
            pressed={zoom === 1}
            onPress={() => setZoom(1)}
          >
            <MaximizeIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      </div>
      {activeError ? (
        <FileSurfaceFailure
          message={activeError}
          downloadSize={
            props.src !== null
              ? { src: props.src, sizeBytes: downloadTooLarge?.sizeBytes }
              : undefined
          }
          onLoadAnyway={
            downloadTooLarge && !allowLargeFile
              ? () => {
                  setError(null);
                  setDownloadTooLarge(null);
                  setLoadAnyway(true);
                }
              : undefined
          }
        />
      ) : props.loading || props.src === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
          <Spinner size="lg" />
        </div>
      ) : (
        <div ref={ref} className="min-h-0 flex-1 overflow-auto">
          <div
            className="flex min-h-full min-w-full items-center justify-center p-4"
            style={{
              width: natural.width ? natural.width * scale + 32 : undefined,
              height: natural.height ? natural.height * scale + 32 : undefined,
            }}
          >
            <button
              type="button"
              aria-label={gt`Zoom ${{ name: props.name }}`}
              className="shrink-0 cursor-zoom-in"
              onClick={() => setExpanded(true)}
            >
              <AttachmentImage
                key={props.src}
                ref={cancelDetachedImage}
                name={props.name}
                mimeType={props.mimeType}
                // A discarded render never mounts, so it cannot cancel a download it started.
                src={viewport ? props.src : undefined}
                allowLargeFile={allowLargeFile}
                alt={props.name}
                draggable={dragProps.draggable}
                onPointerDown={dragProps.onPointerDown}
                onDragStart={dragProps.onDragStart}
                className="block max-w-none"
                // A cached image has its natural size before onLoad runs, so it stays at 0x0 until the
                // fit scale is known instead of painting at full size for a frame.
                style={
                  natural.width
                    ? { width: natural.width * scale, height: natural.height * scale }
                    : { width: 0, height: 0 }
                }
                onLoad={(event) =>
                  setNatural({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                    src: event.currentTarget.currentSrc,
                  })
                }
                onError={() => {
                  const message = gt`Unable to load image.`;
                  setError(message);
                  props.onError?.(message);
                }}
                onDecodeError={(cause) => {
                  const tooLarge = previewDownloadFailure(cause);
                  const message = previewErrorText(cause, gt`Unable to load image.`, m);
                  setDownloadTooLarge(tooLarge);
                  setError(message);
                  if (!tooLarge) props.onError?.(message);
                }}
              />
            </button>
          </div>
        </div>
      )}
      {expanded ? (
        <ExpandedImageDialog
          preview={{
            images: expandedItems,
            index: siblingNav ? siblingNav.index : 0,
          }}
          onIndexChange={siblingNav?.onNavigate}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </div>
  );
}
