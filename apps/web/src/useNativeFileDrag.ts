import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  buildFileDragAssetResource,
  formatBrowserDownloadUrl,
  inferFileDragMimeType,
  sanitizeFileDragName,
} from "@t3tools/client-runtime/media-actions";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopPrepareMediaDragInput,
  DesktopStartMediaDragInput,
} from "@t3tools/contracts/ipc";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { msg, useMessages } from "gt-react";

import { resolveAssetUrl } from "./assets/assetUrls";
import { toastManager } from "./components/ui/toast";
import { isMacPlatform, isWindowsPlatform } from "./lib/utils";
import { assetEnvironment } from "./state/assets";
import { hostEnvironmentIdAtom } from "./state/primaryEnvironment";
import { readPreparedConnection, useEnvironmentScope } from "./state/session";
import { useAtomQueryRunner } from "./state/use-atom-query-runner";

export interface NativeFileDragOptions {
  readonly fileName?: string | null | undefined;
  readonly pathHint?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly disabled?: boolean | undefined;
}

export type NativeFileDragMode = "local-desktop" | "remote-desktop" | "browser" | "disabled";

export interface NativeFileDragDesktopBridge {
  readonly startFileDrag?:
    | ((input: {
        readonly environmentId: EnvironmentId;
        readonly path: string;
      }) => Promise<boolean>)
    | undefined;
  readonly prepareMediaDrag?:
    | ((input: DesktopPrepareMediaDragInput) => Promise<boolean>)
    | undefined;
  readonly startMediaDrag?: ((input: DesktopStartMediaDragInput) => Promise<boolean>) | undefined;
}

interface WarmSignedUrlEntry {
  readonly promise: Promise<string | null>;
  resolvedUrl: string | null;
  expiresAt: number;
}

const WARM_URL_TTL_MS = 45_000;
const MAX_WARM_URL_ENTRIES = 64;
const warmSignedUrlCache = new Map<string, WarmSignedUrlEntry>();

export function clearWarmNativeFileDragCache(): void {
  warmSignedUrlCache.clear();
}

export function toAbsoluteDragHttpUrl(
  rawUrl: string | null | undefined,
  locationHref?: string | null | undefined,
): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base =
    locationHref ?? (typeof window !== "undefined" ? window.location?.href : undefined) ?? "";
  if (/^https?:\/\//i.test(base)) {
    try {
      return new URL(trimmed, base).href;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveNativeFileDragMode(input: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly hostEnvironmentId: string | null | undefined;
  readonly canOperate: boolean;
  readonly canReadFiles: boolean;
  readonly isDesktopOs: boolean;
  readonly desktopBridge: NativeFileDragDesktopBridge | undefined;
  readonly disabled?: boolean | undefined;
}): NativeFileDragMode {
  if (input.disabled === true || input.environmentId == null) {
    return "disabled";
  }
  const hasDesktopBridge = input.desktopBridge !== undefined;
  const hasDesktopFileDrag =
    hasDesktopBridge &&
    input.isDesktopOs &&
    typeof input.desktopBridge?.startFileDrag === "function";
  const hasDesktopMediaDrag =
    hasDesktopBridge &&
    input.isDesktopOs &&
    typeof input.desktopBridge?.startMediaDrag === "function";

  if (hasDesktopFileDrag && input.environmentId === input.hostEnvironmentId && input.canOperate) {
    return "local-desktop";
  }
  if (hasDesktopMediaDrag && input.canReadFiles) {
    return "remote-desktop";
  }
  if (!hasDesktopBridge && input.canReadFiles) {
    return "browser";
  }
  return "disabled";
}

function pruneWarmSignedUrlCache(now: number): void {
  for (const [key, entry] of warmSignedUrlCache) {
    if (entry.expiresAt <= now) {
      warmSignedUrlCache.delete(key);
    }
  }
  while (warmSignedUrlCache.size > MAX_WARM_URL_ENTRIES) {
    const oldest = warmSignedUrlCache.keys().next().value;
    if (oldest === undefined) break;
    warmSignedUrlCache.delete(oldest);
  }
}

function readWarmSignedUrl(
  cache: Map<string, WarmSignedUrlEntry>,
  key: string,
  now = Date.now(),
): string | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  return entry.resolvedUrl;
}

function warmSignedUrlInCache(options: {
  readonly cache: Map<string, WarmSignedUrlEntry>;
  readonly cacheKey: string;
  readonly mintSignedUrl: () => Promise<string | null>;
}): Promise<string | null> {
  const now = Date.now();
  const existing = options.cache.get(options.cacheKey);
  if (existing && existing.expiresAt > now) {
    return existing.promise;
  }

  const promise = options
    .mintSignedUrl()
    .then((resolved) => {
      const current = options.cache.get(options.cacheKey);
      if (resolved && current?.promise === promise) {
        current.resolvedUrl = resolved;
        current.expiresAt = Date.now() + WARM_URL_TTL_MS;
      } else if (current?.promise === promise) {
        options.cache.delete(options.cacheKey);
      }
      return resolved;
    })
    .catch(() => {
      const current = options.cache.get(options.cacheKey);
      if (current?.promise === promise) {
        options.cache.delete(options.cacheKey);
      }
      return null;
    });

  options.cache.set(options.cacheKey, {
    promise,
    resolvedUrl: null,
    expiresAt: now + WARM_URL_TTL_MS,
  });
  if (options.cache === warmSignedUrlCache) {
    pruneWarmSignedUrlCache(now);
  }
  return promise;
}

export interface NativeFileDragPointerEventLike {
  readonly button: number;
}

export interface NativeFileDragDataTransferLike {
  effectAllowed: DataTransfer["effectAllowed"];
  setData: (format: string, data: string) => void;
}

export interface NativeFileDragEventLike {
  readonly dataTransfer: NativeFileDragDataTransferLike | null;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function createNativeFileDragHandlers(input: {
  readonly mode: NativeFileDragMode;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly resolvePath: () => string | Promise<string>;
  readonly mintSignedUrl: () => Promise<string | null>;
  readonly desktopBridge: NativeFileDragDesktopBridge | undefined;
  readonly cacheKey: string;
  readonly cache?: Map<string, WarmSignedUrlEntry> | undefined;
  readonly fileName?: string | null | undefined;
  readonly pathHint?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
  readonly subscribeRelease?: ((onRelease: () => void) => () => void) | undefined;
  readonly onUnavailableError: (error: unknown) => void;
  readonly unavailableMessage: string;
}): {
  readonly draggable: true | undefined;
  readonly onPointerDown: ((event: NativeFileDragPointerEventLike) => void) | undefined;
  readonly onDragStart: ((event: NativeFileDragEventLike) => void) | undefined;
} {
  const { mode, environmentId } = input;
  if (mode === "disabled" || environmentId == null) {
    return {
      draggable: undefined,
      onPointerDown: undefined,
      onDragStart: undefined,
    };
  }

  const cache = input.cache ?? warmSignedUrlCache;
  const cleanPathHint = input.pathHint ? splitFilePathPosition(input.pathHint).path : undefined;
  const inferredMimeType = inferFileDragMimeType({
    mimeType: input.mimeType,
    fileName: input.fileName,
    path: cleanPathHint,
  });
  const sanitizedFileName = sanitizeFileDragName({
    fileName: input.fileName,
    path: cleanPathHint,
    mimeType: inferredMimeType,
  });

  const subscribeRelease =
    input.subscribeRelease ??
    ((onRelease: () => void) => {
      if (typeof window === "undefined") return () => undefined;
      window.addEventListener("pointerup", onRelease, { once: true });
      return () => window.removeEventListener("pointerup", onRelease);
    });

  const warmUrl = () =>
    warmSignedUrlInCache({
      cache,
      cacheKey: input.cacheKey,
      mintSignedUrl: input.mintSignedUrl,
    });

  const onPointerDown = (event: NativeFileDragPointerEventLike) => {
    if (mode === "local-desktop" || event.button !== 0) return;
    const pending = warmUrl();
    if (mode === "remote-desktop") {
      void pending
        .then((url) => {
          if (!url) return;
          return input.desktopBridge?.prepareMediaDrag?.({
            url,
            filename: sanitizedFileName,
            mimeType: inferredMimeType,
          });
        })
        .catch(() => undefined);
    }
  };

  const onDragStart = (event: NativeFileDragEventLike) => {
    if (mode === "local-desktop" || mode === "remote-desktop") {
      // Electron replaces the HTML drag with a native OS file drag.
      event.preventDefault();
      event.stopPropagation();
      let released = false;
      const unsubscribe = subscribeRelease(() => {
        released = true;
      });

      const task =
        mode === "local-desktop"
          ? (async () => {
              const { path } = splitFilePathPosition(await input.resolvePath());
              if (released) return;
              const started = await input.desktopBridge?.startFileDrag?.({
                environmentId,
                path,
              });
              if (!started && !released) {
                throw new Error(input.unavailableMessage);
              }
            })()
          : (async () => {
              const url = await warmUrl();
              if (released) return;
              if (!url) {
                throw new Error(input.unavailableMessage);
              }
              const started = await input.desktopBridge?.startMediaDrag?.({
                url,
                filename: sanitizedFileName,
                mimeType: inferredMimeType,
              });
              if (!started && !released) {
                throw new Error(input.unavailableMessage);
              }
            })();

      void task.then(
        () => {
          unsubscribe();
        },
        (error: unknown) => {
          unsubscribe();
          if (released) return;
          input.onUnavailableError(error);
        },
      );
      return;
    }

    // Standard web browser drag-out via HTML5 DownloadURL + URI list.
    const cachedUrl = readWarmSignedUrl(cache, input.cacheKey);
    if (!cachedUrl) {
      void warmUrl();
      return;
    }
    const payload = formatBrowserDownloadUrl({
      url: cachedUrl,
      fileName: sanitizedFileName,
      path: cleanPathHint,
      mimeType: inferredMimeType,
    });
    if (payload && event.dataTransfer) {
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData("DownloadURL", payload.downloadUrl);
      event.dataTransfer.setData("text/uri-list", payload.url);
      event.dataTransfer.setData("text/plain", payload.url);
    }
  };

  return {
    draggable: true,
    onPointerDown: mode === "local-desktop" ? undefined : onPointerDown,
    onDragStart,
  };
}

export function useNativeFileDrag(
  environmentId: EnvironmentId | null | undefined,
  resolvePath: () => string | Promise<string>,
  options?: NativeFileDragOptions,
) {
  const m = useMessages();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const canOperate = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const canReadFiles = useEnvironmentScope(environmentId ?? null, AuthFilesystemReadScope);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
  });

  const isDesktopOs =
    typeof navigator !== "undefined" &&
    (isMacPlatform(navigator.platform) || isWindowsPlatform(navigator.platform));
  const desktopBridge = typeof window !== "undefined" ? window.desktopBridge : undefined;

  const mode = resolveNativeFileDragMode({
    environmentId,
    hostEnvironmentId,
    canOperate,
    canReadFiles,
    isDesktopOs,
    desktopBridge,
    disabled: options?.disabled,
  });

  const pathHint = options?.pathHint ? splitFilePathPosition(options.pathHint).path : undefined;
  const cacheKey = `${environmentId ?? ""}\u0000${options?.threadId ?? ""}\u0000${options?.cwd ?? ""}\u0000${pathHint ?? options?.fileName ?? ""}`;

  return createNativeFileDragHandlers({
    mode,
    environmentId,
    resolvePath,
    mintSignedUrl: async () => {
      if (environmentId == null) return null;
      const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
      if (httpBaseUrl === undefined) return null;
      const { path } = splitFilePathPosition(await resolvePath());
      const resource = buildFileDragAssetResource({
        path,
        threadId: options?.threadId,
        cwd: options?.cwd,
      });
      if (resource === null) return null;
      const result = await createUrl({
        environmentId,
        input: { resource },
      });
      if (result._tag === "Failure") {
        throw squashAtomCommandFailure(result);
      }
      return toAbsoluteDragHttpUrl(resolveAssetUrl(httpBaseUrl, result.value.relativeUrl));
    },
    desktopBridge,
    cacheKey,
    fileName: options?.fileName,
    pathHint: options?.pathHint,
    mimeType: options?.mimeType,
    unavailableMessage: m(msg("The file is unavailable on this computer.")),
    onUnavailableError: (error) => {
      toastManager.add({
        type: "error",
        title: m(msg("Unable to drag file")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      });
    },
  });
}
