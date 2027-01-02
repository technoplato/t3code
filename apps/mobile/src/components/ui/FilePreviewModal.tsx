import {
  normalizePdfDownloadProgress,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import * as Dialog from "./Dialog";
import { requireNativeModule } from "expo";
import { useMessages, msg, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Modal } from "react-native";

import {
  downloadAndShareAttachment,
  isFileResponseMismatch,
  nativeViewerErrorMessage,
  shareLocalAttachment,
} from "../../lib/attachmentDownload";
import { useRefreshAssetUrl } from "../../state/assets";
import type {
  FilePreviewImage,
  FilePreviewModalProps,
  FilePreviewViewerProps,
  ResolvedFilePreviewDocument,
} from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";
import { PdfLoadingView } from "./PdfLoadingOverlay";

export type {
  FilePreviewItem,
  FilePreviewSource,
  ResolvedFilePreviewSource,
} from "./FilePreviewModal.types";

interface NativeDownloadFileResult {
  readonly localUri: string;
  readonly cacheDirUri: string;
  readonly cached: boolean;
  readonly cacheKey?: string;
}

interface NativeDownloadProgressEvent {
  readonly identifier: string;
  readonly phase: "downloading" | "ready";
  readonly bytesWritten: number;
  readonly totalBytes: number;
}

const NativeControls = requireNativeModule<{
  presentFile(
    uri: string,
    name: string,
    sourceIdentifier: string,
    identifier: string,
    webLink: boolean,
    cacheKey: string | null,
  ): Promise<void>;
  downloadFile?: (
    uri: string,
    name: string,
    identifier: string,
    webLink: boolean,
    cacheKey: string | null,
  ) => Promise<NativeDownloadFileResult>;
  releaseDownloadedFile?: (localUri: string, cacheKey: string | null) => Promise<void>;
  cancelFileDownload?: (identifier: string) => Promise<void>;
  isPdfCached?: (cacheKey: string) => boolean;
  presentFiles(
    uris: readonly (string | null)[],
    names: readonly string[],
    selectedIndex: number,
    sourceIdentifiers: readonly string[],
    identifier: string,
  ): Promise<number | void>;
  updateFile(identifier: string, index: number, uri: string | null): Promise<void>;
  dismissFile(identifier: string): Promise<void>;
  isFilePreviewFinished(identifier: string): boolean;
  addListener?: {
    (
      eventName: "filePreviewPageChange",
      listener: (event: { readonly identifier: string; readonly index: number }) => void,
    ): { remove(): void };
    (
      eventName: "filePreviewDownloadProgress",
      listener: (event: NativeDownloadProgressEvent) => void,
    ): { remove(): void };
  };
}>("T3NativeControls");

// Null tells the viewer an image failed; undefined means its URL has not arrived yet.
const nativeUri = (image: FilePreviewImage) => (image.failed ? null : image.uri);

function isCancellationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message}`;
  return /cancel|NSURLErrorCancelled|-999/i.test(text);
}

function isInstantPdfCacheHit(source: ResolvedFilePreviewDocument): boolean {
  if (source.resolutionPhase !== "ready" || !source.uri) return false;
  if (source.uri.startsWith("file:")) return true;
  if (!source.cacheKey) return false;
  return NativeControls.isPdfCached?.(source.cacheKey) === true;
}

function NativePdfPreview(props: {
  readonly source: ResolvedFilePreviewDocument;
  readonly onRequestClose: (finalIndex?: number) => void;
  readonly onOpenError?: (error: unknown) => void;
  readonly onPresent?: (isFinished: () => boolean) => void;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const identifier = useId();
  const { source } = props;
  const defaultTitle = gt({ context: "noun, preview window title" })`Preview`;
  const fileName = source.name ?? defaultTitle;
  const remoteActions =
    source.actionsSource && "resource" in source.actionsSource ? source.actionsSource : null;
  const refreshAssetUrl = useRefreshAssetUrl(
    remoteActions?.environmentId ?? null,
    remoteActions?.resource ?? null,
  );

  // Skip the loading sheet altogether (~0 ms) when the PDF is already cached on disk.
  const [instantOpen] = useState(() => isInstantPdfCacheHit(source));
  const [modalVisible, setModalVisible] = useState(!instantOpen);
  const [progress, setProgress] = useState<PdfDownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadAttempt, setDownloadAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);

  const canceledRef = useRef(false);
  const presentingRef = useRef(false);
  const activeDownloadIdRef = useRef<string | null>(null);
  const ownedDownloadRef = useRef<{
    readonly localUri: string;
    readonly cacheKey: string | null;
    readonly cached: boolean;
  } | null>(null);
  const pendingLocalUriRef = useRef<{
    readonly uri: string;
    readonly cacheKey: string | null;
    readonly cached: boolean;
  } | null>(null);
  const dismissFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareControllerRef = useRef<AbortController | null>(null);

  const onRequestClose = useEffectEvent((finalIndex?: number) => props.onRequestClose(finalIndex));
  const onPresent = useEffectEvent((isFinished: () => boolean) => props.onPresent?.(isFinished));
  const onOpenError = useEffectEvent((error: unknown) => props.onOpenError?.(error));

  const releaseOwnedDownload = useEffectEvent(() => {
    const owned = ownedDownloadRef.current;
    if (!owned) return;
    ownedDownloadRef.current = null;
    void NativeControls.releaseDownloadedFile?.(
      owned.localUri,
      owned.cached ? owned.cacheKey : null,
    ).catch(() => undefined);
  });

  const launchNativeQuickLook = useEffectEvent(
    (uri: string, cacheKey: string | null, cached: boolean) => {
      if (canceledRef.current || presentingRef.current) return;
      presentingRef.current = true;
      if (dismissFallbackTimerRef.current !== null) {
        clearTimeout(dismissFallbackTimerRef.current);
        dismissFallbackTimerRef.current = null;
      }
      // Uncached `t3-preview-*` temp directories transfer ownership to `presentFile` directly;
      // cached files keep their download pin until Quick Look closes (or unmount).
      if (!cached && ownedDownloadRef.current?.localUri === uri) {
        ownedDownloadRef.current = null;
      }
      onPresent(() => NativeControls.isFilePreviewFinished(identifier));
      void NativeControls.presentFile(
        uri,
        fileName,
        source.sourceIdentifier ?? "",
        identifier,
        source.webLink ?? false,
        cacheKey,
      )
        .catch((error: unknown) => {
          if (canceledRef.current || isCancellationError(error)) return;
          onOpenError(error);
        })
        .finally(() => {
          releaseOwnedDownload();
          if (!canceledRef.current) onRequestClose();
        });
    },
  );

  const scheduleQuickLookAfterModalDismiss = useEffectEvent(
    (localUri: string, cacheKey: string | null, cached: boolean) => {
      if (canceledRef.current) return;
      if (!modalVisible) {
        launchNativeQuickLook(localUri, cacheKey, cached);
        return;
      }
      pendingLocalUriRef.current = { uri: localUri, cacheKey, cached };
      setModalVisible(false);
      // Native `T3NativeFilePresentation.show` also waits for UIKit modal dismissal; keep a
      // 350 ms fallback only in case React Native drops Modal.onDismiss.
      dismissFallbackTimerRef.current = setTimeout(() => {
        const pending = pendingLocalUriRef.current;
        if (pending && !canceledRef.current) {
          pendingLocalUriRef.current = null;
          launchNativeQuickLook(pending.uri, pending.cacheKey, pending.cached);
        }
      }, 350);
    },
  );

  // Instant ~0 ms open path when cached on disk at mount.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- presents Quick Look immediately on cache hit
  useEffect(() => {
    if (!instantOpen || !source.uri) return;
    launchNativeQuickLook(source.uri, source.cacheKey ?? null, true);
  }, [instantOpen, source.uri, source.cacheKey]);

  // Download with live progress when opening from network or after RPC resolution completes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- coordinates native cancellable download with progress events
  useEffect(() => {
    if (instantOpen) return;
    if (source.resolutionPhase !== "ready" || !source.uri) return;

    let active = true;
    const uri = source.uri;
    const cacheKey = source.cacheKey ?? null;
    const downloadId = `${identifier}:${downloadAttempt}`;
    activeDownloadIdRef.current = downloadId;

    // If the resolved revision hits T3PdfDiskCache, skip downloading and hand straight to Quick Look.
    if (uri.startsWith("file:") || (cacheKey && NativeControls.isPdfCached?.(cacheKey) === true)) {
      activeDownloadIdRef.current = null;
      void Promise.resolve().then(() => {
        if (active && !canceledRef.current) {
          scheduleQuickLookAfterModalDismiss(uri, cacheKey, true);
        }
      });
      return () => {
        active = false;
      };
    }

    if (typeof NativeControls.downloadFile !== "function") {
      activeDownloadIdRef.current = null;
      void Promise.resolve().then(() => {
        if (active && !canceledRef.current) {
          scheduleQuickLookAfterModalDismiss(uri, cacheKey, false);
        }
      });
      return () => {
        active = false;
      };
    }

    const progressSubscription = NativeControls.addListener?.(
      "filePreviewDownloadProgress",
      (event) => {
        if (!active || canceledRef.current || event.identifier !== downloadId) return;
        if (event.phase === "downloading") {
          setProgress(normalizePdfDownloadProgress(event.bytesWritten, event.totalBytes));
        }
      },
    );

    void NativeControls.downloadFile(uri, fileName, downloadId, source.webLink ?? false, cacheKey)
      .then((result) => {
        if (activeDownloadIdRef.current === downloadId) {
          activeDownloadIdRef.current = null;
        }
        const resolvedCacheKey = result.cached ? (result.cacheKey ?? cacheKey) : null;
        if (!active || canceledRef.current) {
          void NativeControls.releaseDownloadedFile?.(result.localUri, resolvedCacheKey).catch(
            () => undefined,
          );
          return;
        }
        releaseOwnedDownload();
        ownedDownloadRef.current = {
          localUri: result.localUri,
          cacheKey: resolvedCacheKey,
          cached: result.cached,
        };
        scheduleQuickLookAfterModalDismiss(result.localUri, resolvedCacheKey, result.cached);
      })
      .catch((error: unknown) => {
        if (activeDownloadIdRef.current === downloadId) {
          activeDownloadIdRef.current = null;
        }
        if (!active || canceledRef.current || isCancellationError(error)) return;
        if (source.webLink && isFileResponseMismatch(error)) {
          setModalVisible(false);
          onOpenError(error);
          onRequestClose();
          return;
        }
        setDownloadError(
          nativeViewerErrorMessage(error, readMessages()) ||
            readMessages()(msg("The PDF could not be loaded. Check the connection and try again.")),
        );
      });

    return () => {
      active = false;
      if (activeDownloadIdRef.current === downloadId) {
        activeDownloadIdRef.current = null;
      }
      progressSubscription?.remove();
      void NativeControls.cancelFileDownload?.(downloadId).catch(() => undefined);
    };
  }, [
    instantOpen,
    source.resolutionPhase,
    source.uri,
    source.cacheKey,
    source.webLink,
    fileName,
    identifier,
    downloadAttempt,
  ]);

  // Clean up active downloads, timers, and native Quick Look presentation on unmount.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts active native PDF download and dismisses Quick Look on unmount
  useEffect(() => {
    canceledRef.current = false;
    return () => {
      canceledRef.current = true;
      if (dismissFallbackTimerRef.current !== null) {
        clearTimeout(dismissFallbackTimerRef.current);
        dismissFallbackTimerRef.current = null;
      }
      shareControllerRef.current?.abort();
      const activeDownloadId = activeDownloadIdRef.current;
      activeDownloadIdRef.current = null;
      if (activeDownloadId) {
        void NativeControls.cancelFileDownload?.(activeDownloadId).catch(() => undefined);
      }
      releaseOwnedDownload();
      if (presentingRef.current) {
        void NativeControls.dismissFile(identifier).catch(() => undefined);
      }
    };
  }, [identifier]);

  const handleCancel = () => {
    canceledRef.current = true;
    pendingLocalUriRef.current = null;
    shareControllerRef.current?.abort();
    const activeDownloadId = activeDownloadIdRef.current;
    activeDownloadIdRef.current = null;
    if (activeDownloadId) {
      void NativeControls.cancelFileDownload?.(activeDownloadId).catch(() => undefined);
    }
    releaseOwnedDownload();
    setModalVisible(false);
    onRequestClose();
  };

  const handleRetry = () => {
    setDownloadError(null);
    setProgress(null);
    releaseOwnedDownload();
    if (source.resolutionPhase === "error" || (remoteActions && source.onRetryResolution)) {
      source.onRetryResolution?.();
    }
    setDownloadAttempt((value) => value + 1);
  };

  const handleShare = () => {
    if (sharing) return;
    const shareUri = source.uri;
    if (!shareUri && !remoteActions) return;
    setSharing(true);
    const controller = new AbortController();
    shareControllerRef.current = controller;
    void (async () => {
      const targetUrl = remoteActions ? ((await refreshAssetUrl()) ?? shareUri) : shareUri;
      if (!targetUrl || controller.signal.aborted) return;
      const input = {
        attachment: { name: fileName, mimeType: source.mimeType ?? "application/pdf" },
        signal: controller.signal,
        ...(source.sourceIdentifier ? { sourceIdentifier: source.sourceIdentifier } : {}),
      };
      if (/^(file|content):/.test(targetUrl)) {
        await shareLocalAttachment({ ...input, uri: targetUrl });
      } else {
        await downloadAndShareAttachment({ ...input, url: targetUrl });
      }
    })()
      .catch(() => {
        if (!controller.signal.aborted) {
          Dialog.alert(gt`Could not share file`, gt`Please try again.`);
        }
      })
      .finally(() => {
        if (shareControllerRef.current === controller) shareControllerRef.current = null;
        if (!canceledRef.current) setSharing(false);
      });
  };

  const handleModalDismissed = () => {
    const pending = pendingLocalUriRef.current;
    if (pending && !canceledRef.current) {
      pendingLocalUriRef.current = null;
      launchNativeQuickLook(pending.uri, pending.cacheKey, pending.cached);
    }
  };

  if (instantOpen) return null;

  const effectiveError =
    source.resolutionPhase === "error"
      ? (source.resolutionError ??
        gt`The PDF could not be loaded. Check the connection and try again.`)
      : downloadError;
  const viewPhase = effectiveError
    ? ("error" as const)
    : source.resolutionPhase === "resolving"
      ? ("resolving" as const)
      : ("downloading" as const);

  return (
    <Modal
      visible={modalVisible}
      transparent
      animationType="none"
      onRequestClose={handleCancel}
      onDismiss={handleModalDismissed}
    >
      <PdfLoadingView
        variant="modal"
        fileName={fileName}
        phase={viewPhase}
        progress={progress}
        errorMessage={effectiveError}
        onCancel={handleCancel}
        onRetry={effectiveError ? handleRetry : undefined}
        onShare={effectiveError && (source.uri || remoteActions) ? handleShare : undefined}
        sharing={sharing}
      />
    </Modal>
  );
}

function NativeFilePreview(props: FilePreviewViewerProps) {
  if (props.source.kind === "pdf") {
    return (
      <NativePdfPreview
        source={props.source}
        onRequestClose={props.onRequestClose}
        onOpenError={props.onOpenError}
        onPresent={props.onPresent}
      />
    );
  }
  return <NativeNonPdfFilePreview {...props} />;
}

function NativeNonPdfFilePreview(props: FilePreviewViewerProps) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const identifier = useId();
  // Later URLs reach the native presentation through updateFile instead of presenting again.
  const [presented] = useState(props.source);
  const delivered = useRef<(string | null | undefined)[]>([]);
  const onRequestClose = useEffectEvent((finalIndex?: number) => props.onRequestClose(finalIndex));
  const onPageChange = useEffectEvent((index: number) => props.onPageChange?.(index));
  const onPresent = useEffectEvent((isFinished: () => boolean) => props.onPresent?.(isFinished));
  const onOpenError = useEffectEvent((error: unknown) => {
    if (props.onOpenError) props.onOpenError(error);
    else
      Dialog.alert(gt`Could not open preview`, gt`The file could not be loaded. Please try again.`);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- presents the native file preview and dismisses it on cleanup
  useEffect(() => {
    let canceled = false;
    let finalIndex: number | undefined;
    let presentation: Promise<number | void>;
    const pageSubscription =
      presented.kind === "image"
        ? NativeControls.addListener?.("filePreviewPageChange", (event) => {
            if (canceled || event.identifier !== identifier) return;
            finalIndex = event.index;
            onPageChange(event.index);
          })
        : undefined;
    // Images hand over before every URL resolves; other files must download first so Quick Look can refuse them.
    if (presented.kind === "image") {
      const { images, selectedIndex } = presented;
      finalIndex = selectedIndex;
      delivered.current = images.map((image) => image.uri);
      presentation = NativeControls.presentFiles(
        images.map((image) => image.uri ?? null),
        images.map(
          (image) =>
            image.name ?? readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        ),
        selectedIndex,
        images.map((image) => image.sourceIdentifier ?? ""),
        identifier,
      );
    } else if (presented.uri) {
      const { uri, name, sourceIdentifier, webLink, cacheKey } = presented;
      presentation = NativeControls.presentFile(
        uri,
        name ?? readMessages()(msg({ context: "noun, preview window title" })`Preview`),
        sourceIdentifier ?? "",
        identifier,
        webLink ?? false,
        cacheKey ?? null,
      );
    } else {
      return;
    }
    onPresent(() => NativeControls.isFilePreviewFinished(identifier));
    void presentation
      .then((resolvedIndex) => {
        if (typeof resolvedIndex === "number") {
          finalIndex = resolvedIndex;
          if (!canceled) onPageChange(resolvedIndex);
        }
      })
      .catch((error: unknown) => {
        if (!canceled) onOpenError(error);
      })
      .finally(() => {
        if (!canceled) onRequestClose(finalIndex);
      });
    return () => {
      canceled = true;
      pageSubscription?.remove();
      void NativeControls.dismissFile(identifier).catch(() => undefined);
    };
  }, [presented, identifier]);

  const images = props.source.kind === "image" ? props.source.images : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands image URLs that resolve after opening to the native viewer
  useEffect(() => {
    images?.forEach((image, index) => {
      const uri = nativeUri(image);
      if (uri === undefined || delivered.current[index] === uri) return;
      delivered.current[index] = uri;
      void NativeControls.updateFile(identifier, index, uri).catch(() => undefined);
    });
  }, [images, identifier]);

  return null;
}

/** Shows images, PDFs and documents full screen in the native viewer (Android: FilePreviewModal.android.tsx). */
export function FilePreviewModal(props: FilePreviewModalProps) {
  return <FilePreviewSession {...props} progressiveGallery Viewer={NativeFilePreview} />;
}
