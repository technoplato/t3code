import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  clampHtmlRenderFitHeight,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  type HtmlRenderArtifactCapabilities,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_SELECTION_PARAM,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import { DownloadIcon, GripVerticalIcon, Maximize2Icon } from "lucide-react";
import {
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";
import { observeResize } from "~/lib/observeResize";
import { readLocalApi } from "~/localApi";
import { useNativeMediaDrag } from "~/useNativeMediaDrag";

import { HtmlRenderDocument, type HtmlRenderDocumentHandle } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { readRenderHeights, rememberRenderHeight, renderHeightKey } from "./htmlRenderHeights";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";

const MIN_URL_LIFE_MS = 5 * 60_000;

function previewSrc(url: string, fullscreen: boolean) {
  const src = new URL(url, window.location.href);
  src.searchParams.set(HTML_RENDER_SELECTION_PARAM, "");
  if (fullscreen) src.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
  return src.href;
}

/** The full-screen page. One that a dropped connection left unfinished loads again afterwards. */
function ExpandedHtmlRender(
  props: Omit<ComponentProps<typeof HtmlRenderDialog>, "onComplete"> & {
    readonly environmentId: EnvironmentId;
    readonly resource: AssetResource;
  },
) {
  const { environmentId, resource, ...dialog } = props;
  const { assetUrl, reconnects } = useOpenAssetUrlState(environmentId, resource);
  const [page, setPage] = useState({ src: props.src, reconnects });
  const [completeSrc, setCompleteSrc] = useState<string | null>(null);
  if (page.reconnects !== reconnects && page.src !== completeSrc && assetUrl._tag === "Success") {
    setPage({ src: previewSrc(assetUrl.url, true), reconnects });
  }
  return (
    <HtmlRenderDialog {...dialog} src={page.src} onComplete={() => setCompleteSrc(page.src)} />
  );
}

export function HtmlRenderFrame(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?:
    | ((text: string, sourceAnchor?: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const [remembered] = useState(readRenderHeights);
  const knownHeight =
    contentHeight ?? remembered.get(renderHeightKey(props.environmentId, attachmentId, width));
  const height = htmlRenderFitHeight(props.htmlRender, width, knownHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({ src: assetUrl.url, expiresAt: assetUrl.expiresAt });
  }
  const src = loaded?.src ?? null;
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<HtmlRenderArtifactCapabilities>({
    svgCount: 0,
    svgs: [],
  });
  const [svgDragAsset, setSvgDragAsset] = useState<{
    readonly url: string;
    readonly fileName: string;
  } | null>(null);
  const exportHandleRef = useRef<HtmlRenderDocumentHandle>(null);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  // Materialize a blob URL for the primary inline SVG so desktop/browser drag-out lifts it as `.svg`.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests primary SVG bytes when SVG capabilities arrive and revokes the blob URL on cleanup
  useEffect(() => {
    if (!src || capabilities.svgCount === 0) return;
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
      if (createdUrl !== null) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [capabilities, src]);

  const hasSvg = capabilities.svgCount > 0;
  const dragProps = useNativeMediaDrag({
    url: svgDragAsset?.url ?? src,
    filename: svgDragAsset?.fileName ?? fileName,
    mimeType: svgDragAsset ? "image/svg+xml" : "text/html",
    enabled: Boolean(svgDragAsset?.url ?? src),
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
    const position = { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) };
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
    <div ref={observeBox} className="group/html-render relative" style={{ height }}>
      {src !== null ? (
        <>
          <HtmlRenderDocument
            src={previewSrc(src, false)}
            title={title}
            threadRef={props.threadRef}
            exportHandleRef={exportHandleRef}
            onAskInSideChat={props.onAskInSideChat}
            onCite={props.onCite}
            className="block size-full"
            containScroll
            onCapabilities={setCapabilities}
            awaitingHeight={knownHeight === undefined}
            onContentHeight={(displayHeight, measured) => {
              // A held page asks for more than it gets, so its height would reopen it taller.
              const held = displayHeight < clampHtmlRenderFitHeight(measured.height);
              // Older published pages only send a height.
              rememberRenderHeight(
                renderHeightKey(props.environmentId, attachmentId, measured.width ?? width),
                held ? HTML_RENDER_MAX_FIT_HEIGHT : measured.height,
              );
              setContentHeight(displayHeight);
            }}
            onFullscreenChange={onFullscreenChange}
          />
          <div className="absolute end-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
            {dragProps.draggable ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    aria-label={hasSvg ? gt`Drag SVG out of chat` : gt`Drag HTML out of chat`}
                    size="xs-pill"
                    variant="glass"
                    draggable={dragProps.draggable}
                    onPointerDown={dragProps.onPointerDown}
                    onDragStart={dragProps.onDragStart}
                    onClick={handleDownloadClick}
                    className="cursor-grab active:cursor-grabbing"
                  />
                }
                label={hasSvg ? gt`Drag SVG out of chat` : gt`Drag HTML out of chat`}
                side="bottom"
              >
                <GripVerticalIcon className="size-3" />
                <span>{hasSvg ? "SVG" : "HTML"}</span>
              </SharedTooltipTrigger>
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  aria-label={hasSvg ? gt`Download SVG or HTML` : gt`Download HTML`}
                  size="icon-xs"
                  variant="glass"
                  onClick={handleDownloadClick}
                />
              }
              label={hasSvg ? gt`Download SVG or HTML` : gt`Download HTML`}
              side="bottom"
            >
              <DownloadIcon className="size-3.5" />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`Open full screen`}
                  size="icon-xs"
                  variant="glass"
                  onClick={async () => {
                    const url =
                      loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
                        ? src
                        : await refresh().catch(() => null);
                    if (url !== null) {
                      setExpandedSrc(previewSrc(url, true));
                    } else
                      toastManager.add({
                        type: "error",
                        title: gt`Page unavailable`,
                        description: gt`Reconnect to the environment and try again.`,
                      });
                  }}
                />
              }
              label={
                <>
                  <T>Open full screen</T>
                </>
              }
              side="left"
            >
              <Maximize2Icon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
          {expandedSrc !== null ? (
            <ExpandedHtmlRender
              environmentId={props.environmentId}
              resource={resource}
              src={expandedSrc}
              htmlRender={props.htmlRender}
              threadRef={props.threadRef}
              onAskInSideChat={props.onAskInSideChat}
              onCite={props.onCite}
              onClose={() => setExpandedSrc(null)}
            />
          ) : null}
        </>
      ) : failed ? (
        <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}
