import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { msg, useMessages } from "gt-react";
import type { DragEvent, PointerEvent } from "react";

import type { MediaActionSource } from "./components/media/MediaActions";
import { toastManager } from "./components/ui/toast";
import { isMacPlatform, isWindowsPlatform } from "./lib/utils";
import { hostEnvironmentIdAtom } from "./state/primaryEnvironment";

export interface NativeMediaDragInput {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly path?: string | null | undefined;
  readonly url?: string | null | undefined;
  readonly filename?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
  readonly enabled?: boolean | undefined;
}

const MIME_TO_EXT: Record<string, string> = {
  "application/json": ".json",
  "application/pdf": ".pdf",
  "application/xml": ".xml",
  "application/zip": ".zip",
  "audio/aac": ".aac",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "text/x-markdown": ".md",
  "text/xml": ".xml",
  "text/yaml": ".yaml",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

const EXTRA_EXT_TO_MIME: Readonly<Record<string, string>> = {
  ".csv": "text/csv",
  ".htm": "text/html",
  ".html": "text/html",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".markdown": "text/markdown",
  ".md": "text/markdown",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".xml": "application/xml",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".zip": "application/zip",
};

const VIDEO_CONTROLS_GUARD_PX = 56;

export function stripUrlFragment(url: string): string {
  const hashIndex = url.indexOf("#");
  return hashIndex >= 0 ? url.slice(0, hashIndex) : url;
}

function resolveDraggableMediaUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  const withoutFragment = stripUrlFragment(trimmed);
  if (!withoutFragment) return null;
  if (/^(https?|data|blob):/i.test(withoutFragment)) {
    return withoutFragment;
  }
  if (typeof window !== "undefined" && /^https?:/i.test(window.location?.href ?? "")) {
    try {
      return new URL(withoutFragment, window.location.href).href;
    } catch {
      return null;
    }
  }
  return null;
}

function isHttpMediaUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

export function decodeDataUrlBytes(dataUrl: string): {
  readonly bytes: Uint8Array;
  readonly mimeType?: string | undefined;
} | null {
  if (!dataUrl.toLowerCase().startsWith("data:")) return null;
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) return null;
  const header = dataUrl.slice(5, commaIndex);
  const payload = dataUrl.slice(commaIndex + 1);
  const parts = header.split(";");
  const mimeType = parts[0]?.trim().toLowerCase() || undefined;
  const isBase64 = parts.some((part) => part.trim().toLowerCase() === "base64");
  try {
    if (isBase64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return { bytes, mimeType };
    }
    return {
      bytes: new TextEncoder().encode(decodeURIComponent(payload)),
      mimeType,
    };
  } catch {
    return null;
  }
}

export function inferMediaDragFilename(options: {
  readonly filename?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly url?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
}): string {
  const explicit = options.filename?.trim();
  const pathName = options.path ? options.path.split(/[\\/]/).pop()?.trim() : undefined;
  let urlName: string | undefined;
  if (options.url && isHttpMediaUrl(options.url)) {
    try {
      const pathname = new URL(options.url).pathname;
      const last = decodeURIComponent(pathname.split("/").pop() ?? "").trim();
      if (last) urlName = last;
    } catch {
      // Ignore malformed URL pathnames.
    }
  }
  // Prefer a filename that carries a real media extension (e.g. path basename over alt caption).
  const hasExt = (value: string | undefined): value is string =>
    Boolean(value && /\.[a-z0-9]{2,5}$/i.test(value));
  const raw =
    (hasExt(explicit) ? explicit : undefined) ??
    (hasExt(pathName) ? pathName : undefined) ??
    (hasExt(urlName) ? urlName : undefined) ??
    explicit ??
    pathName ??
    urlName ??
    "media";

  const sanitized = raw.replace(/[:/\\]/g, "_").trim() || "media";
  if (hasExt(sanitized)) return sanitized;
  const ext = options.mimeType
    ? MIME_TO_EXT[options.mimeType.split(";")[0]!.trim().toLowerCase()]
    : undefined;
  return ext ? `${sanitized}${ext}` : sanitized;
}

export function inferMediaDragMimeType(options: {
  readonly mimeType?: string | null | undefined;
  readonly filename?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly url?: string | null | undefined;
}): string | undefined {
  if (options.mimeType?.trim()) return options.mimeType.trim();
  for (const candidate of [options.path, options.filename, options.url]) {
    if (!candidate) continue;
    if (candidate.toLowerCase().startsWith("data:")) {
      const match = candidate.match(/^data:([^;,]+)/i);
      if (match?.[1]) return match[1].toLowerCase();
      continue;
    }
    const clean = stripUrlFragment(candidate).split("?")[0] ?? candidate;
    const dot = clean.lastIndexOf(".");
    if (dot >= 0) {
      const ext = clean.slice(dot).toLowerCase();
      const fromExt = mediaMimeTypeFromExtension(ext) ?? EXTRA_EXT_TO_MIME[ext];
      if (fromExt) return fromExt;
    }
    const guessed = mediaMimeType(clean);
    if (guessed) return guessed;
  }
  return undefined;
}

export function mediaDragInputFromActionSource(
  source: MediaActionSource | undefined,
  options?: { readonly enabled?: boolean | undefined },
): NativeMediaDragInput {
  if (!source) return { enabled: false };
  const environmentId = source.asset?.environmentId ?? null;
  const path = source.reference?.kind === "file" ? source.reference.path : null;
  const referenceName = source.reference ? mediaReferenceFileName(source.reference) : undefined;
  const filename = referenceName || source.name || null;
  const mimeType = inferMediaDragMimeType({
    filename,
    path,
    url: source.src,
  });
  return {
    environmentId,
    path,
    url: source.src,
    filename,
    mimeType,
    enabled: options?.enabled ?? Boolean(path || source.src),
  };
}

function isPointerInsideVideoControls(event: DragEvent<HTMLElement>): boolean {
  const target = event.target;
  if (!(target instanceof HTMLVideoElement) || !target.controls) return false;
  const rect = target.getBoundingClientRect();
  return rect.height > 0 && rect.bottom - event.clientY < VIDEO_CONTROLS_GUARD_PX;
}

export function useNativeMediaDrag(input: NativeMediaDragInput) {
  const m = useMessages();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const enabled = input.enabled !== false;
  const resolvedUrl = resolveDraggableMediaUrl(input.url);
  const cleanPath = input.path ? splitFilePathPosition(input.path).path : null;
  const isNativeDesktopPlatform =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.startMediaDrag === "function" &&
    (isMacPlatform(navigator.platform) || isWindowsPlatform(navigator.platform));
  const hasLocalHostPath =
    isNativeDesktopPlatform &&
    Boolean(cleanPath) &&
    input.environmentId != null &&
    input.environmentId === hostEnvironmentId;

  const resolvedMimeType = inferMediaDragMimeType({
    mimeType: input.mimeType,
    filename: input.filename,
    path: cleanPath,
    url: resolvedUrl,
  });
  const resolvedFilename = inferMediaDragFilename({
    filename: input.filename,
    path: cleanPath,
    url: resolvedUrl,
    mimeType: resolvedMimeType,
  });

  const canDrag = enabled && (hasLocalHostPath || Boolean(resolvedUrl));

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!canDrag || !isNativeDesktopPlatform) return;
    if (event.button !== 0 || (event.pointerType && event.pointerType !== "mouse")) return;
    if (hasLocalHostPath || !resolvedUrl || !isHttpMediaUrl(resolvedUrl)) return;
    void window.desktopBridge
      ?.prepareMediaDrag({
        url: resolvedUrl,
        filename: resolvedFilename,
        mimeType: resolvedMimeType,
      })
      .catch(() => undefined);
  };

  const onDragStart = (event: DragEvent<HTMLElement>) => {
    if (!canDrag) return;
    if (isPointerInsideVideoControls(event)) {
      event.preventDefault();
      return;
    }

    if (isNativeDesktopPlatform) {
      // Electron replaces the HTML drag with a native OS file drag (NSDraggingSession / CF_HDROP).
      event.preventDefault();
      event.stopPropagation();

      let released = false;
      const markReleased = () => {
        released = true;
      };
      window.addEventListener("pointerup", markReleased, { once: true });

      void (async () => {
        try {
          if (hasLocalHostPath && cleanPath && input.environmentId) {
            const started = await window.desktopBridge?.startMediaDrag({
              environmentId: input.environmentId,
              path: cleanPath,
              ...(resolvedUrl && isHttpMediaUrl(resolvedUrl) ? { url: resolvedUrl } : {}),
              filename: resolvedFilename,
              mimeType: resolvedMimeType,
            });
            if (!started && !released) {
              throw new Error(m(msg("The file is unavailable on this computer.")));
            }
            return;
          }

          if (resolvedUrl && isHttpMediaUrl(resolvedUrl)) {
            const started = await window.desktopBridge?.startMediaDrag({
              url: resolvedUrl,
              filename: resolvedFilename,
              mimeType: resolvedMimeType,
            });
            if (!started && !released) {
              throw new Error(m(msg("This media is unavailable. Try reopening the preview.")));
            }
            return;
          }

          if (resolvedUrl?.toLowerCase().startsWith("data:")) {
            const decoded = decodeDataUrlBytes(resolvedUrl);
            if (!decoded) {
              throw new Error(m(msg("This media is unavailable. Try reopening the preview.")));
            }
            if (released) return;
            const started = await window.desktopBridge?.startMediaDrag({
              bytes: decoded.bytes,
              filename: resolvedFilename,
              mimeType: resolvedMimeType ?? decoded.mimeType,
            });
            if (!started && !released) {
              throw new Error(m(msg("This media is unavailable. Try reopening the preview.")));
            }
            return;
          }

          if (resolvedUrl?.toLowerCase().startsWith("blob:")) {
            const response = await fetch(resolvedUrl);
            if (!response.ok) {
              throw new Error(m(msg("This media is unavailable. Try reopening the preview.")));
            }
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (released) return;
            const started = await window.desktopBridge?.startMediaDrag({
              bytes,
              filename: resolvedFilename,
              mimeType: resolvedMimeType ?? (response.headers.get("content-type") || undefined),
            });
            if (!started && !released) {
              throw new Error(m(msg("This media is unavailable. Try reopening the preview.")));
            }
          }
        } finally {
          window.removeEventListener("pointerup", markReleased);
        }
      })().catch((error: unknown) => {
        if (released) return;
        toastManager.add({
          type: "error",
          title: m(msg("Unable to drag file")),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
        });
      });
      return;
    }

    // Standard browser drag-out fallback (Chromium DownloadURL + URI list).
    if (event.dataTransfer && resolvedUrl && /^(?:https?|blob):/i.test(resolvedUrl)) {
      event.dataTransfer.effectAllowed = "copy";
      const downloadMime = resolvedMimeType ?? "application/octet-stream";
      event.dataTransfer.setData(
        "DownloadURL",
        `${downloadMime}:${resolvedFilename}:${resolvedUrl}`,
      );
      event.dataTransfer.setData("text/uri-list", resolvedUrl);
      event.dataTransfer.setData("text/plain", resolvedUrl);
    }
  };

  return {
    draggable: canDrag,
    onPointerDown: canDrag ? onPointerDown : undefined,
    onDragStart: canDrag ? onDragStart : undefined,
  };
}
