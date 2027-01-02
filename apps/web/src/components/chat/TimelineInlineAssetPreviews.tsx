import { useAtomValue } from "@effect/atom-react";
import {
  disambiguateInlinePreviewLabels,
  extractInlinePreviewLinks,
  extractMarkdownThumbnailPreview,
  type InlineImagePreviewLink,
  type InlineMarkdownPreviewLink,
  type InlinePdfPreviewLink,
  type InlinePreviewDisplayLabel,
} from "@t3tools/client-runtime/thread-artifacts";
import {
  hasPdfMagicHeader,
  pdfAssetCacheKey,
  pdfExternalUrlCacheKey,
} from "@t3tools/client-runtime/pdf-download";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import { FileTextIcon, ImageOffIcon, LayersIcon } from "lucide-react";
import { memo, use, useEffect, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentScope } from "~/state/session";
import { useNativeMediaDrag } from "~/useNativeMediaDrag";
import { openPdf, pdfByteCache } from "../files/pdfDocument";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { openThreadArtifactsDialog } from "./threadArtifactsDialogState";
import { TimelineRowCtx } from "./timelineRowContext";

const RAIL_VISIBLE_CAP = 6;
const PDF_THUMB_WIDTH = 168;
const PDF_THUMB_HEIGHT = 80;
const PDF_THUMB_CACHE_MAX = 32;

interface CachedPdfThumb {
  readonly dataUrl: string;
  readonly pageCount: number;
}

const pdfThumbCache = new Map<string, CachedPdfThumb>();

function getCachedPdfThumb(key: string): CachedPdfThumb | undefined {
  const existing = pdfThumbCache.get(key);
  if (!existing) return undefined;
  // Refresh LRU order.
  pdfThumbCache.delete(key);
  pdfThumbCache.set(key, existing);
  return existing;
}

function setCachedPdfThumb(key: string, entry: CachedPdfThumb): void {
  if (pdfThumbCache.has(key)) {
    pdfThumbCache.delete(key);
  }
  pdfThumbCache.set(key, entry);
  while (pdfThumbCache.size > PDF_THUMB_CACHE_MAX) {
    const oldest = pdfThumbCache.keys().next().value;
    if (oldest === undefined) break;
    pdfThumbCache.delete(oldest);
  }
}

function resolveRelativePath(workspaceRoot: string, rawPath: string): string {
  const normalizedRoot = workspaceRoot.replace(/\/+$/, "");
  if (rawPath === normalizedRoot) return "";
  if (rawPath.startsWith(`${normalizedRoot}/`)) {
    return rawPath.slice(normalizedRoot.length + 1);
  }
  return rawPath.replace(/^\/+/, "");
}

const TILE_CLASS =
  "group/artifact relative flex h-[120px] w-[168px] shrink-0 snap-start cursor-pointer flex-col overflow-hidden rounded-lg border border-border/70 bg-card text-left transition-colors hover:border-border hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:hover:border-border/70 disabled:hover:bg-card";

function TileCaption({ label }: { readonly label: InlinePreviewDisplayLabel }) {
  return (
    <div className="flex h-[40px] w-full shrink-0 flex-col justify-center gap-0.5 border-t border-border/50 px-2 py-1">
      <div className="flex min-w-0 items-baseline text-xs font-medium leading-tight text-foreground">
        <span className="min-w-0 truncate">{label.stem}</span>
        {label.ext ? <span className="shrink-0">{label.ext}</span> : null}
      </div>
      <div className="truncate text-2xs leading-tight text-muted-foreground">{label.context}</div>
    </div>
  );
}

/**
 * Captures the first frame of a GIF onto an offscreen canvas so rail thumbnails stay static
 * (zero continuous repainting inside the virtualized timeline); animated playback opens in the lightbox.
 */
function useStaticGifFrame(src: string | null, isGif: boolean): string | null {
  const [frameState, setFrameState] = useState<{
    readonly src: string;
    readonly dataUrl: string;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads an offscreen Image once to snapshot the first GIF frame onto a canvas
  useEffect(() => {
    if (!isGif || !src || typeof document === "undefined") return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (cancelled) return;
      try {
        const width = Math.max(1, img.naturalWidth);
        const height = Math.max(1, img.naturalHeight);
        const scale = Math.min(1, 336 / width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext("2d");
        if (!context) return;
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/png");
        setFrameState({ src, dataUrl });
      } catch {
        // Tainted cross-origin canvas falls back to displaying the image URL directly.
      }
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src, isGif]);

  return frameState && frameState.src === src ? frameState.dataUrl : null;
}

async function renderPdfPageOneThumbnail(
  url: string,
  cacheKey: string | undefined,
  signal: AbortSignal,
): Promise<CachedPdfThumb | null> {
  let loadingTask: ReturnType<typeof openPdf> | undefined;
  let fromCache = false;
  try {
    let bytes = cacheKey ? pdfByteCache.get(cacheKey) : undefined;
    fromCache = bytes !== undefined;
    let cacheCandidate: ArrayBuffer | null = null;
    if (!bytes) {
      const response = await fetch(url, { signal });
      if (!response.ok || signal.aborted) return null;
      bytes = await response.arrayBuffer();
      if (signal.aborted) return null;
      if (cacheKey && hasPdfMagicHeader(bytes)) {
        cacheCandidate = bytes.slice(0);
      }
    }
    loadingTask = openPdf(bytes);
    const pdf = await loadingTask.promise;
    if (cacheCandidate && cacheKey && !signal.aborted) {
      pdfByteCache.set(cacheKey, cacheCandidate);
    }
    try {
      if (signal.aborted) return null;
      const page = await pdf.getPage(1);
      try {
        if (signal.aborted) return null;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const unscaled = page.getViewport({ scale: 1 });
        const scale = (PDF_THUMB_WIDTH * dpr) / Math.max(1, unscaled.width);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(PDF_THUMB_WIDTH * dpr);
        canvas.height = Math.round(PDF_THUMB_HEIGHT * dpr);
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        if (signal.aborted) return null;
        return {
          dataUrl: canvas.toDataURL("image/png"),
          pageCount: pdf.numPages,
        };
      } finally {
        page.cleanup();
      }
    } finally {
      await loadingTask.destroy();
    }
  } catch {
    if (fromCache && cacheKey) {
      pdfByteCache.delete(cacheKey);
    }
    void loadingTask?.destroy();
    return null;
  }
}

function usePdfPageOneThumb(
  url: string | null,
  cacheKey: string | undefined,
): {
  readonly dataUrl: string | null;
  readonly pageCount: number | null;
} {
  const thumbKey = cacheKey ?? url;
  const cached = thumbKey ? getCachedPdfThumb(thumbKey) : undefined;
  const [rendered, setRendered] = useState<{
    readonly key: string;
    readonly entry: CachedPdfThumb;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- renders PDF page 1 once via the shared pdf.js worker and populates pdfByteCache so opening the tile reuses bytes in 0 ms
  useEffect(() => {
    if (!url || !thumbKey || getCachedPdfThumb(thumbKey)) return;
    const controller = new AbortController();
    void renderPdfPageOneThumbnail(url, cacheKey, controller.signal).then((entry) => {
      if (!entry || controller.signal.aborted) return;
      setCachedPdfThumb(thumbKey, entry);
      setRendered({ key: thumbKey, entry });
    });

    return () => {
      controller.abort();
    };
  }, [url, thumbKey, cacheKey]);

  if (cached) {
    return { dataUrl: cached.dataUrl, pageCount: cached.pageCount };
  }
  if (rendered && rendered.key === thumbKey) {
    return { dataUrl: rendered.entry.dataUrl, pageCount: rendered.entry.pageCount };
  }
  return { dataUrl: null, pageCount: null };
}

interface ResolvedRailImage {
  readonly link: InlineImagePreviewLink;
  readonly src: string | null;
  readonly failed: boolean;
}

function useResolvedRailImage(link: InlineImagePreviewLink | null): ResolvedRailImage | null {
  const source = link?.source ?? null;
  const assetState = useAssetUrlState(
    source && source._tag !== "direct" ? source.environmentId : null,
    source && source._tag !== "direct" ? source.resource : null,
  );
  if (!link || !source) return null;
  const src =
    source._tag === "direct"
      ? `${source.uri}${source.srcFragment}`
      : assetState._tag === "Success"
        ? assetState.url
        : null;
  const failed = source._tag !== "direct" && assetState._tag === "Failure";
  return { link, src, failed };
}

function useResolvedRailImages(
  imageLinks: ReadonlyArray<InlineImagePreviewLink>,
): ReadonlyArray<ResolvedRailImage> {
  // Fixed 6-slot hook tuple matches RAIL_VISIBLE_CAP so hook order is always static.
  const r0 = useResolvedRailImage(imageLinks[0] ?? null);
  const r1 = useResolvedRailImage(imageLinks[1] ?? null);
  const r2 = useResolvedRailImage(imageLinks[2] ?? null);
  const r3 = useResolvedRailImage(imageLinks[3] ?? null);
  const r4 = useResolvedRailImage(imageLinks[4] ?? null);
  const r5 = useResolvedRailImage(imageLinks[5] ?? null);
  return [r0, r1, r2, r3, r4, r5].filter((item): item is ResolvedRailImage => item !== null);
}

function InlineImageThumbnailTile({
  link,
  label,
  resolved,
  galleryBuilder,
  threadRef,
  workspaceRoot,
}: {
  readonly link: InlineImagePreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly resolved: ResolvedRailImage;
  readonly galleryBuilder: (clickedId: string) => ExpandedImagePreview | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const [imgBroken, setImgBroken] = useState(false);
  const isGif = link.mimeType === "image/gif";
  const isSvg = link.mimeType === "image/svg+xml";
  const staticGifFrame = useStaticGifFrame(resolved.src, isGif);
  const displaySrc = isGif ? (staticGifFrame ?? resolved.src) : resolved.src;
  const failed = resolved.failed || imgBroken;

  const fallbackPath = link.path && threadRef && workspaceRoot ? link.path : null;
  const canClick = (!failed && resolved.src !== null) || fallbackPath !== null;
  // Always drag the underlying media file/URL (e.g. animated GIF), never the static canvas preview frame.
  const dragProps = useNativeMediaDrag({
    environmentId: link.source._tag === "direct" ? null : link.source.environmentId,
    path: link.path,
    url: resolved.src,
    filename: label.fullName,
    mimeType: link.mimeType,
    enabled: !failed && Boolean(resolved.src || link.path),
  });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label.fullPath}
            aria-disabled={!canClick || undefined}
            disabled={!canClick}
            draggable={dragProps.draggable}
            onPointerDown={dragProps.onPointerDown}
            onDragStart={dragProps.onDragStart}
            onClick={() => {
              if (!failed && resolved.src) {
                const request = galleryBuilder(link.id);
                if (request) {
                  ctx.onImageExpand(request);
                  return;
                }
              }
              if (fallbackPath && threadRef && workspaceRoot) {
                useRightPanelStore
                  .getState()
                  .openFile(threadRef, resolveRelativePath(workspaceRoot, fallbackPath));
              }
            }}
            className={TILE_CLASS}
          />
        }
      >
        <div className="relative h-[80px] w-full shrink-0 overflow-hidden bg-muted/35">
          {failed ? (
            <div className="flex size-full items-center justify-center bg-muted/40 text-muted-foreground/70">
              <ImageOffIcon aria-hidden="true" className="size-4" />
            </div>
          ) : displaySrc ? (
            <img
              src={displaySrc}
              alt={label.fullName}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setImgBroken(true)}
              className={cn(
                "absolute inset-0 size-full",
                isSvg ? "object-contain p-2" : "object-cover object-top",
              )}
            />
          ) : (
            <div className="size-full bg-muted/40" />
          )}
          {isGif && !failed ? (
            <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 text-3xs font-semibold uppercase leading-none text-white">
              GIF
            </span>
          ) : null}
        </div>
        <TileCaption label={label} />
      </TooltipTrigger>
      <TooltipPopup side="top">{label.fullPath}</TooltipPopup>
    </Tooltip>
  );
}

function StaticPdfCover() {
  return (
    <div className="flex size-full items-center justify-center bg-muted/30 p-2">
      <div className="relative flex h-full w-14 flex-col gap-1.5 overflow-hidden rounded-xs border border-border/70 bg-background/95 p-2 shadow-2xs">
        <span
          aria-hidden="true"
          className="absolute top-0 right-0 size-2.5 border-b border-l border-border/70 bg-muted/70"
        />
        <span className="mt-1 h-1 w-7 rounded-full bg-foreground/25" />
        <span className="h-0.5 w-9 rounded-full bg-muted-foreground/25" />
        <span className="h-0.5 w-8 rounded-full bg-muted-foreground/20" />
        <span className="h-0.5 w-6 rounded-full bg-muted-foreground/20" />
      </div>
    </div>
  );
}

function InlinePdfThumbnailTile({
  link,
  label,
  threadRef,
  workspaceRoot,
}: {
  readonly link: InlinePdfPreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const assetState = useAssetUrlState(
    link.resource ? ctx.activeThreadEnvironmentId : null,
    link.resource ?? null,
  );
  const url = link.resource
    ? assetState._tag === "Success"
      ? assetState.url
      : null
    : (link.directUrl ?? null);
  const pdfCacheKey =
    link.resource && ctx.activeThreadEnvironmentId
      ? pdfAssetCacheKey(
          ctx.activeThreadEnvironmentId,
          link.resource,
          assetState._tag === "Success" ? assetState.fileRevision : undefined,
        )
      : link.directUrl
        ? pdfExternalUrlCacheKey(link.directUrl)
        : undefined;
  const { dataUrl, pageCount } = usePdfPageOneThumb(url, pdfCacheKey);
  const dragProps = useNativeMediaDrag({
    environmentId: link.resource ? ctx.activeThreadEnvironmentId : null,
    path: link.path,
    url,
    filename: label.fullName,
    mimeType: "application/pdf",
    enabled: Boolean(url || link.path),
  });

  const thumbContent = (
    <>
      <div className="relative h-[80px] w-full shrink-0 overflow-hidden bg-muted/30">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={label.fullName}
            decoding="async"
            draggable={false}
            className="absolute inset-0 size-full object-cover object-top"
          />
        ) : (
          <StaticPdfCover />
        )}
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-destructive/15 px-1.5 py-0.5 text-3xs font-semibold uppercase leading-none text-destructive backdrop-blur-xs">
          PDF
        </span>
        {pageCount && pageCount > 0 ? (
          <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded border border-border/60 bg-background/85 px-1.5 py-0.5 text-3xs font-medium tabular-nums leading-none text-muted-foreground">
            {gt({ context: "abbreviated PDF page count" })`${{ count: pageCount }} p`}
          </span>
        ) : null}
      </div>
      <TileCaption label={label} />
    </>
  );

  if (link.path && threadRef && workspaceRoot) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label.fullPath}
              draggable={dragProps.draggable}
              onPointerDown={dragProps.onPointerDown}
              onDragStart={dragProps.onDragStart}
              onClick={() =>
                useRightPanelStore
                  .getState()
                  .openFile(threadRef, resolveRelativePath(workspaceRoot, link.path!))
              }
              className={TILE_CLASS}
            />
          }
        >
          {thumbContent}
        </TooltipTrigger>
        <TooltipPopup side="top">{label.fullPath}</TooltipPopup>
      </Tooltip>
    );
  }

  if (url) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={label.fullPath}
              draggable={dragProps.draggable}
              onPointerDown={dragProps.onPointerDown}
              onDragStart={dragProps.onDragStart}
              className={TILE_CLASS}
            />
          }
        >
          {thumbContent}
        </TooltipTrigger>
        <TooltipPopup side="top">{label.fullPath}</TooltipPopup>
      </Tooltip>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            disabled
            aria-disabled="true"
            aria-label={label.fullPath}
            className={TILE_CLASS}
          />
        }
      >
        {thumbContent}
      </TooltipTrigger>
      <TooltipPopup side="top">{label.fullPath}</TooltipPopup>
    </Tooltip>
  );
}

function InlineMarkdownThumbnailTile({
  link,
  label,
  threadRef,
  workspaceRoot,
}: {
  readonly link: InlineMarkdownPreviewLink;
  readonly label: InlinePreviewDisplayLabel;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string;
}) {
  const gt = useGT();
  const relativePath = resolveRelativePath(workspaceRoot, link.path);
  const result = useAtomValue(
    getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, relativePath),
  );
  const assetState = useAssetUrlState(threadRef.environmentId, {
    _tag: "workspace-file",
    threadId: threadRef.threadId,
    path: link.path,
  });
  const fileUrl = assetState._tag === "Success" ? assetState.url : null;
  const dragProps = useNativeMediaDrag({
    environmentId: threadRef.environmentId,
    path: link.path,
    url: fileUrl,
    filename: label.fullName,
    mimeType: "text/markdown",
    enabled: Boolean(link.path || fileUrl),
  });

  const failed = AsyncResult.isFailure(result);
  const preview = AsyncResult.isSuccess(result)
    ? extractMarkdownThumbnailPreview(result.value.contents)
    : null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label.fullPath}
            draggable={dragProps.draggable}
            onPointerDown={dragProps.onPointerDown}
            onDragStart={dragProps.onDragStart}
            onClick={() => useRightPanelStore.getState().openFile(threadRef, relativePath)}
            className={TILE_CLASS}
          />
        }
      >
        <div className="relative h-[80px] w-full shrink-0 overflow-hidden bg-background/70 px-2.5 py-2">
          {preview === null && !failed ? (
            <div className="flex flex-col gap-1.5 pt-0.5">
              <span className="h-2 w-24 rounded-full bg-muted-foreground/18" />
              <span className="h-1.5 w-full rounded-full bg-muted-foreground/12" />
              <span className="h-1.5 w-5/6 rounded-full bg-muted-foreground/12" />
              <span className="h-1.5 w-2/3 rounded-full bg-muted-foreground/10" />
            </div>
          ) : failed ? (
            <div className="flex size-full items-center justify-center text-muted-foreground/60">
              <FileTextIcon aria-hidden="true" className="size-4" />
            </div>
          ) : preview?.empty ? (
            <div className="flex size-full items-center justify-center text-2xs text-muted-foreground/75">
              {gt`Empty`}
            </div>
          ) : (
            <div
              className="flex h-full flex-col overflow-hidden"
              style={{
                WebkitMaskImage: "linear-gradient(to bottom, black 64%, transparent)",
                maskImage: "linear-gradient(to bottom, black 64%, transparent)",
              }}
            >
              {preview?.heading ? (
                <p className="truncate text-3xs font-semibold leading-3.5 text-foreground/90">
                  {preview.heading}
                </p>
              ) : null}
              {preview?.excerpt ? (
                <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-3xs leading-3.25 text-muted-foreground">
                  {preview.excerpt}
                </p>
              ) : null}
            </div>
          )}
        </div>
        <TileCaption label={label} />
      </TooltipTrigger>
      <TooltipPopup side="top">{label.fullPath}</TooltipPopup>
    </Tooltip>
  );
}

export const TimelineInlineAssetPreviews = memo(function TimelineInlineAssetPreviews({
  markdown,
  isStreaming = false,
}: {
  readonly markdown: string;
  readonly isStreaming?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const messages = useMessages();
  const canReadFiles = useEnvironmentScope(
    ctx.threadRef?.environmentId ?? null,
    AuthFilesystemReadScope,
  );
  const workspaceRoot = ctx.markdownCwd ?? ctx.workspaceRoot;
  const active = !isStreaming && ctx.expandInlineAssetsByDefault && markdown.length > 0;

  const extracted = active
    ? extractInlinePreviewLinks(markdown, {
        environmentId: ctx.activeThreadEnvironmentId,
        threadId: ctx.threadRef?.threadId,
        workspaceRoot,
        maxItems: RAIL_VISIBLE_CAP + 1,
      })
    : [];

  // Drop Markdown tiles synchronously when filesystem read permission is unavailable so the rail
  // height never shifts after mount.
  const eligible = extracted.filter(
    (link) =>
      link.kind !== "markdown" ||
      (canReadFiles && ctx.threadRef !== null && Boolean(workspaceRoot)),
  );

  const hasOverflow = eligible.length > RAIL_VISIBLE_CAP;
  const visibleLinks = hasOverflow ? eligible.slice(0, RAIL_VISIBLE_CAP) : eligible;
  const imageLinks = visibleLinks.filter(
    (link): link is InlineImagePreviewLink => link.kind === "image",
  );
  const resolvedImages = useResolvedRailImages(imageLinks);

  if (visibleLinks.length === 0) return null;

  const displayLabels = disambiguateInlinePreviewLabels(visibleLinks, workspaceRoot, messages);
  const resolvedImageById = new Map(resolvedImages.map((item) => [item.link.id, item]));

  const buildGallery = (clickedId: string): ExpandedImagePreview | null => {
    const galleryImages: ExpandedImageItem[] = [];
    let clickedIndex = -1;
    for (const item of resolvedImages) {
      if (item.failed || !item.src) continue;
      if (item.link.id === clickedId) {
        clickedIndex = galleryImages.length;
      }
      galleryImages.push({
        src: item.src,
        name: item.link.title,
        mimeType: item.link.mimeType,
        actionsSource: {
          kind: "image",
          name: item.link.title,
          src: item.src,
          ...(item.link.source._tag === "media-file"
            ? {
                asset: {
                  environmentId: item.link.source.environmentId,
                  resource: item.link.source.resource,
                },
              }
            : {}),
        },
      });
    }
    if (clickedIndex < 0 || galleryImages.length === 0) return null;
    return { images: galleryImages, index: clickedIndex };
  };

  return (
    <div
      data-testid="inline-artifact-rail"
      className="mt-3 flex h-[120px] items-stretch gap-2 overflow-x-auto overflow-y-hidden overscroll-x-contain snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {visibleLinks.map((link, index) => {
        const label = displayLabels[index]!;
        if (link.kind === "image") {
          const resolved = resolvedImageById.get(link.id);
          if (!resolved) return null;
          return (
            <InlineImageThumbnailTile
              key={link.id}
              link={link}
              label={label}
              resolved={resolved}
              galleryBuilder={buildGallery}
              threadRef={ctx.threadRef}
              workspaceRoot={workspaceRoot}
            />
          );
        }
        if (link.kind === "pdf") {
          return (
            <InlinePdfThumbnailTile
              key={link.id}
              link={link}
              label={label}
              threadRef={ctx.threadRef}
              workspaceRoot={workspaceRoot}
            />
          );
        }
        return (
          <InlineMarkdownThumbnailTile
            key={link.id}
            link={link}
            label={label}
            threadRef={ctx.threadRef!}
            workspaceRoot={workspaceRoot!}
          />
        );
      })}
      {hasOverflow && ctx.threadRef ? (
        <button
          type="button"
          onClick={() => openThreadArtifactsDialog(ctx.threadRef!)}
          aria-label={gt`All artifacts`}
          className={cn(TILE_CLASS, "items-center justify-center gap-1.5 bg-muted/25")}
        >
          <LayersIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="text-xs font-medium text-foreground">{gt`All artifacts`}</span>
        </button>
      ) : null}
    </div>
  );
});
