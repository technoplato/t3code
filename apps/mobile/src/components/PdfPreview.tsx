import {
  normalizePdfDownloadProgress,
  pdfExternalUrlCacheKey,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { requireNativeModule } from "expo";
import { useGT } from "gt-react-native";
import { useEffect, useId, useRef, useState } from "react";
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { WebView } from "react-native-webview";

import {
  extractScrollChromeSample,
  type ReaderScrollSample,
} from "../features/files/readerChromeScroll";
import { webViewDecelerationRate } from "../lib/webViewDecelerationRate";
import { PdfLoadingView } from "./ui/PdfLoadingOverlay";

export interface PdfPreviewProps {
  readonly uri: string;
  readonly title?: string | undefined;
  readonly cacheKey?: string | undefined;
  readonly refreshUri?: () => Promise<string | null>;
  readonly onCancel?: () => void;
  readonly onScrollSample?: (sample: ReaderScrollSample) => void;
  /** Android: replaces the error when the URL serves something else, such as a web page. */
  readonly onNotPdf?: (error: unknown) => void;
}

interface NativePdfDownloadModule {
  downloadFile?: (
    uri: string,
    name: string,
    identifier: string,
    webLink: boolean,
    cacheKey: string | null,
  ) => Promise<{
    readonly localUri: string;
    readonly cacheDirUri: string;
    readonly cached: boolean;
    readonly cacheKey?: string;
  }>;
  releaseDownloadedFile?: (localUri: string, cacheKey: string | null) => Promise<void>;
  cancelFileDownload?: (identifier: string) => Promise<void>;
  addListener?: (
    eventName: "filePreviewDownloadProgress",
    listener: (event: {
      readonly identifier: string;
      readonly phase: "downloading" | "ready";
      readonly bytesWritten: number;
      readonly totalBytes: number;
    }) => void,
  ) => { remove(): void };
}

function resolveNativeControls(): NativePdfDownloadModule | null {
  try {
    return requireNativeModule<NativePdfDownloadModule>("T3NativeControls");
  } catch {
    return null;
  }
}

function fallbackTitleFromUri(uri: string, fallback: string): string {
  const segment = uri.split(/[?#]/, 1)[0]?.split("/").at(-1) ?? "";
  try {
    const decoded = decodeURIComponent(segment);
    return decoded || fallback;
  } catch {
    return segment || fallback;
  }
}

function isCancellationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /cancel|NSURLErrorCancelled|-999/i.test(`${error.name} ${error.message}`);
}

export function PdfPreview(props: PdfPreviewProps) {
  const [retried, setRetried] = useState<{ readonly from: string; readonly uri: string } | null>(
    null,
  );
  const uri = retried?.from === props.uri ? retried.uri : props.uri;
  return (
    <IosPdfPreviewSession
      key={`${uri}:${props.cacheKey ?? ""}`}
      uri={uri}
      title={props.title}
      cacheKey={props.cacheKey}
      refreshUri={props.refreshUri}
      onCancel={props.onCancel}
      onScrollSample={props.onScrollSample}
      onRefreshedUri={(next) => setRetried({ from: props.uri, uri: next })}
    />
  );
}

function IosPdfPreviewSession(props: {
  readonly uri: string;
  readonly title?: string | undefined;
  readonly cacheKey?: string | undefined;
  readonly refreshUri?: () => Promise<string | null>;
  readonly onCancel?: () => void;
  readonly onScrollSample?: (sample: ReaderScrollSample) => void;
  readonly onRefreshedUri: (uri: string) => void;
}) {
  const gt = useGT();
  const identifier = useId();
  const fileName = props.title || fallbackTitleFromUri(props.uri, gt`PDF`);
  const effectiveCacheKey = props.cacheKey ?? pdfExternalUrlCacheKey(props.uri) ?? null;
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [progress, setProgress] = useState<PdfDownloadProgress | null>(null);
  const [prepared, setPrepared] = useState<{
    readonly uri: string;
    readonly allowingReadAccessToURL?: string;
  } | null>(() => {
    if (props.uri.startsWith("file:")) return { uri: props.uri };
    const native = resolveNativeControls();
    if (!native || typeof native.downloadFile !== "function") return { uri: props.uri };
    return null;
  });
  const [error, setError] = useState<string | null>(null);
  const closedRef = useRef(false);
  const ownedDownloadRef = useRef<{
    readonly localUri: string;
    readonly cacheKey: string | null;
  } | null>(null);

  const releaseOwnedDownload = () => {
    const owned = ownedDownloadRef.current;
    if (!owned) return;
    ownedDownloadRef.current = null;
    void resolveNativeControls()
      ?.releaseDownloadedFile?.(owned.localUri, owned.cacheKey)
      .catch(() => undefined);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks unmount so async retries do not update unmounted state and releases native pins/temp dirs
  useEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      const owned = ownedDownloadRef.current;
      if (owned) {
        ownedDownloadRef.current = null;
        void resolveNativeControls()
          ?.releaseDownloadedFile?.(owned.localUri, owned.cacheKey)
          .catch(() => undefined);
      }
    };
  }, []);

  // Downloads into T3PdfDiskCache with live progress before handing the local file to WKWebView.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives cancellable native download into T3PdfDiskCache for Files tab PDFs
  useEffect(() => {
    if (props.uri.startsWith("file:")) return;
    const native = resolveNativeControls();
    if (!native || typeof native.downloadFile !== "function") return;

    let active = true;
    const downloadId = `${identifier}:${attempt}`;

    const progressSubscription = native.addListener?.("filePreviewDownloadProgress", (event) => {
      if (!active || event.identifier !== downloadId) return;
      if (event.phase === "downloading") {
        setProgress(normalizePdfDownloadProgress(event.bytesWritten, event.totalBytes));
      }
    });

    const sourceWithoutFragment = props.uri.split("#", 1)[0]!;
    const fragment = props.uri.includes("#") ? `#${props.uri.split("#", 2)[1]}` : "";
    void native
      .downloadFile(sourceWithoutFragment, fileName, downloadId, false, effectiveCacheKey)
      .then((result) => {
        const resolvedCacheKey = result.cached ? (result.cacheKey ?? effectiveCacheKey) : null;
        if (!active) {
          void native
            .releaseDownloadedFile?.(result.localUri, resolvedCacheKey)
            .catch(() => undefined);
          return;
        }
        const previous = ownedDownloadRef.current;
        ownedDownloadRef.current = { localUri: result.localUri, cacheKey: resolvedCacheKey };
        if (previous) {
          void native
            .releaseDownloadedFile?.(previous.localUri, previous.cacheKey)
            .catch(() => undefined);
        }
        setPrepared({
          uri: result.localUri + fragment,
          allowingReadAccessToURL: result.cacheDirUri,
        });
      })
      .catch((cause: unknown) => {
        if (!active || isCancellationError(cause)) return;
        setError(gt`The PDF could not be loaded. Check the connection and try again.`);
      });

    return () => {
      active = false;
      progressSubscription?.remove();
      void native.cancelFileDownload?.(downloadId).catch(() => undefined);
      const owned = ownedDownloadRef.current;
      if (owned) {
        ownedDownloadRef.current = null;
        void native.releaseDownloadedFile?.(owned.localUri, owned.cacheKey).catch(() => undefined);
      }
    };
  }, [props.uri, effectiveCacheKey, fileName, identifier, attempt, gt]);

  const handleRetry = () => {
    setError(null);
    setPrepared(null);
    setProgress(null);
    releaseOwnedDownload();
    setRetrying(true);
    void (async () => {
      const next = await props.refreshUri?.().catch(() => null);
      if (closedRef.current) return;
      setRetrying(false);
      if (next && next !== props.uri) props.onRefreshedUri(next);
      else setAttempt((value) => value + 1);
    })();
  };

  if (error && !retrying) {
    return (
      <PdfLoadingView
        variant="surface"
        fileName={fileName}
        phase="error"
        errorMessage={error}
        onRetry={handleRetry}
        onCancel={props.onCancel}
      />
    );
  }

  if (!prepared || retrying) {
    return (
      <PdfLoadingView
        variant="surface"
        fileName={fileName}
        phase={retrying ? "resolving" : "downloading"}
        progress={retrying ? null : progress}
        onCancel={props.onCancel}
      />
    );
  }

  return (
    <View className="flex-1 bg-card">
      <WebView
        key={`${prepared.uri}:${attempt}`}
        source={{ uri: prepared.uri }}
        allowingReadAccessToURL={prepared.allowingReadAccessToURL}
        originWhitelist={["*"]}
        automaticallyAdjustContentInsets={false}
        decelerationRate={webViewDecelerationRate}
        contentInsetAdjustmentBehavior="never"
        startInLoadingState
        onScroll={
          props.onScrollSample
            ? (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                props.onScrollSample?.(extractScrollChromeSample(event));
              }
            : undefined
        }
        onError={(event) =>
          setError(event.nativeEvent.description || gt`The PDF could not be loaded.`)
        }
        onHttpError={(event) =>
          setError(gt`The server returned HTTP ${{ statusCode: event.nativeEvent.statusCode }}.`)
        }
        renderLoading={() => (
          <PdfLoadingView
            variant="surface"
            fileName={fileName}
            phase="downloading"
            progress={progress}
            onCancel={props.onCancel}
          />
        )}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
