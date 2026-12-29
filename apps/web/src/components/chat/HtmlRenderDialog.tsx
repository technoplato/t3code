import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HTML_RENDER_COLUMN_WIDTH,
  type HtmlRenderArtifactCapabilities,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { DownloadIcon, GripVerticalIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";

import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { observeResize } from "~/lib/observeResize";
import { readLocalApi } from "~/localApi";
import { textDirection } from "~/textDirection";
import { useNativeMediaDrag } from "~/useNativeMediaDrag";

import { HtmlRenderDocument, type HtmlRenderDocumentHandle } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

export function HtmlRenderDialog(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?:
    | ((text: string, sourceAnchor?: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly src: string;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onComplete?: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { title } = props.htmlRender;
  const [zoom, setZoom] = useState(1);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const exportHandleRef = useRef<HtmlRenderDocumentHandle>(null);
  const [capabilities, setCapabilities] = useState<HtmlRenderArtifactCapabilities>({
    svgCount: 0,
    svgs: [],
  });
  const [svgDragAsset, setSvgDragAsset] = useState<{
    readonly url: string;
    readonly fileName: string;
  } | null>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  // A callback ref, since the popup can mount after this component's first commit.
  const measureBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      // Rounded like clientWidth, so the two writes agree at fractional widths.
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  // Zoom divides the page's layout width, so the page reflows to fill the card
  // at every level, and the frame is as tall as the page so only the card scrolls.
  const height = htmlRenderFitHeight(props.htmlRender, width / zoom, contentHeight);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- materializes a blob URL for primary SVG drag-out and revokes it on cleanup
  useEffect(() => {
    if (capabilities.svgCount === 0) return;
    const primary = capabilities.svgs[0];
    if (!primary) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    void exportHandleRef.current?.requestSvgExport(primary.index, "svg").then((response) => {
      if (cancelled || !response?.svg) return;
      createdUrl = URL.createObjectURL(
        new Blob([response.svg.markup], { type: "image/svg+xml;charset=utf-8" }),
      );
      setSvgDragAsset({ url: createdUrl, fileName: response.svg.fileName });
    });
    return () => {
      cancelled = true;
      if (createdUrl !== null) URL.revokeObjectURL(createdUrl);
    };
  }, [capabilities]);

  const hasSvg = capabilities.svgCount > 0;
  const dragProps = useNativeMediaDrag({
    url: svgDragAsset?.url ?? props.src,
    filename: svgDragAsset?.fileName ?? htmlRenderFileName(title),
    mimeType: svgDragAsset ? "image/svg+xml" : "text/html",
    enabled: Boolean(svgDragAsset?.url ?? props.src),
  });

  const handleDownloadClick = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    const handle = exportHandleRef.current;
    if (!handle) return;
    if (capabilities.svgCount === 0) {
      await handle.downloadHtml();
      return;
    }
    const api = readLocalApi();
    if (!api) {
      await handle.downloadSvg(capabilities.svgs[0]?.index ?? 0);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const position = { x: Math.round(rect.left), y: Math.round(rect.top - 4) };
    const items =
      capabilities.svgCount === 1
        ? ([
            { id: "svg:0", label: gt`Download SVG` },
            { id: "copy-svg:0", label: gt`Copy SVG` },
            { id: "png:0", label: gt`Download PNG` },
            { id: "html", label: gt`Download HTML` },
          ] as const)
        : ([
            ...capabilities.svgs.slice(0, 8).map((svg) => ({
              id: `svg:${svg.index}`,
              label: gt`Download SVG: ${{ name: svg.label }}`,
            })),
            { id: "html", label: gt`Download HTML` },
          ] as const);
    const clicked = await api.contextMenu.show(items, position, "mouse");
    if (!clicked) return;
    if (clicked === "html") {
      await handle.downloadHtml();
    } else if (clicked.startsWith("svg:")) {
      await handle.downloadSvg(Number(clicked.slice(4)) || 0);
    } else if (clicked.startsWith("copy-svg:")) {
      await handle.copySvg(Number(clicked.slice(9)) || 0);
    } else if (clicked.startsWith("png:")) {
      await handle.downloadPng(Number(clicked.slice(4)) || 0);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
        initialFocus={previewRef}
      >
        <DialogTitle className="sr-only">{gt`Expanded ${{ title }} preview`}</DialogTitle>
        {/* 1144px is the widest the server measures a page; pages are written for the reply column and stretch badly beyond it. */}
        <div className="relative w-[min(92vw,1176px)]">
          <Button
            aria-label={gt`Close`}
            size="icon-xs"
            variant="media-close"
            className="absolute right-0 -top-10 z-20"
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
          {/* Keep the measured width fixed when a page reflows just enough to toggle the scrollbar. */}
          <div className="max-h-[min(86vh,calc(100vh-160px))] scrollbar-gutter-stable overflow-y-auto overscroll-contain rounded-lg bg-background p-4 shadow-2xl ring-1 ring-border/70">
            <div ref={measureBox}>
              <div className="relative" style={{ zoom, height }}>
                <HtmlRenderDocument
                  key={props.src}
                  frameRef={previewRef}
                  exportHandleRef={exportHandleRef}
                  src={props.src}
                  title={title}
                  threadRef={props.threadRef}
                  className="block size-full outline-none"
                  onCapabilities={setCapabilities}
                  awaitingHeight={contentHeight === undefined}
                  onContentHeight={(height) => setContentHeight(height)}
                  {...(props.onComplete ? { onComplete: props.onComplete } : {})}
                  onCite={props.onCite}
                  onAskInSideChat={props.onAskInSideChat}
                  onSelectionHandled={props.onClose}
                  onUnhandledEscape={props.onClose}
                />
              </div>
            </div>
          </div>
          <div className="mt-2 flex min-w-0 items-center justify-center gap-3 text-xs text-white/80">
            <span className="truncate" dir={textDirection(title)}>
              {title}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                aria-label={gt`Zoom out`}
                size="icon-sm"
                variant="overlay"
                disabled={zoom === 0.5}
                onClick={() => setZoom((value) => value - 0.25)}
              >
                <MinusIcon />
              </Button>
              <Button
                aria-label={gt`Reset zoom`}
                size="sm"
                variant="overlay"
                onClick={() => setZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </Button>
              <Button
                aria-label={gt`Zoom in`}
                size="icon-sm"
                variant="overlay"
                disabled={zoom === 2}
                onClick={() => setZoom((value) => value + 0.25)}
              >
                <PlusIcon />
              </Button>
              <Button
                aria-label={hasSvg ? gt`Download SVG or HTML` : gt`Download HTML`}
                size="sm"
                variant="overlay"
                onClick={handleDownloadClick}
              >
                <DownloadIcon className="size-3.5" />
                <span>{hasSvg ? "SVG" : "HTML"}</span>
              </Button>
              {dragProps.draggable ? (
                <Button
                  type="button"
                  aria-label={hasSvg ? gt`Drag SVG out of chat` : gt`Drag HTML out of chat`}
                  size="icon-sm"
                  variant="overlay"
                  draggable={dragProps.draggable}
                  onPointerDown={dragProps.onPointerDown}
                  onDragStart={dragProps.onDragStart}
                  onClick={handleDownloadClick}
                  className="cursor-grab active:cursor-grabbing"
                >
                  <GripVerticalIcon className="size-3.5" />
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
