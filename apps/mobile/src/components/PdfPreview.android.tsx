import { FilePasswordPrompt } from "../features/files/FilePasswordPrompt";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  pdfExternalUrlCacheKey,
  type PdfDownloadProgress,
} from "@t3tools/client-runtime/pdf-download";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";
import Pdf from "react-native-pdf-jsi";

import { FilePreviewNotice } from "../features/files/FilePreviewFeedback";
import { isFileResponseMismatch } from "../lib/attachmentDownload";
import { evictCachedPdf, pdfInitialPage, pdfLinkUrl, preparePdfPreview } from "../lib/pdfPreview";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import { ControlPill } from "./ui/ControlPill";
import { PdfLoadingView } from "./ui/PdfLoadingOverlay";
import type { PdfPreviewProps } from "./PdfPreview";

const progressListenersByKey = new Map<string, Set<(progress: PdfDownloadProgress) => void>>();

function emitPdfProgress(key: string, progress: PdfDownloadProgress): void {
  const listeners = progressListenersByKey.get(key);
  if (!listeners) return;
  for (const listener of listeners) listener(progress);
}

function subscribePdfProgress(
  key: string,
  listener: (progress: PdfDownloadProgress) => void,
): () => void {
  let set = progressListenersByKey.get(key);
  if (!set) {
    set = new Set();
    progressListenersByKey.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = progressListenersByKey.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) progressListenersByKey.delete(key);
  };
}

function pdfAtomKey(uri: string, cacheKey?: string): string {
  return JSON.stringify([uri, cacheKey ?? ""]);
}

const preparedPdfAtom = Atom.family((key: string) => {
  const [uri, rawCacheKey] = JSON.parse(key) as readonly [string, string];
  const cacheKey = rawCacheKey || undefined;
  return Atom.make(
    // The downloaded copy stays pinned in the bounded LRU disk cache while a viewer reads it;
    // Retry refreshes the atom, releasing the pin before downloading again. Acquisition stays
    // interruptible so closing/cancelling aborts the download and removes partial `.part` files.
    Effect.acquireRelease(
      Effect.tryPromise({
        try: (signal) => {
          const prepared = preparePdfPreview(uri, signal, {
            ...(cacheKey ? { cacheKey } : {}),
            onProgress: (progress) => emitPdfProgress(key, progress),
          });
          // An interrupt can land after the copy exists but before acquireRelease owns it.
          signal.addEventListener("abort", () => {
            void prepared.then(
              (file) => file?.dispose(),
              () => undefined,
            );
          });
          return prepared;
        },
        catch: (cause) => ({ _tag: "PdfPreparationFailed" as const, cause }),
      }).pipe(
        Effect.filterOrElse(
          (file) => file !== null,
          () => Effect.interrupt,
        ),
        Effect.interruptible,
      ),
      (file) => Effect.sync(file.dispose),
    ),
  ).pipe(Atom.withLabel(`android-pdf-preview:${uri}`));
});

function fallbackTitleFromUri(uri: string, fallback: string): string {
  const segment = uri.split(/[?#]/, 1)[0]?.split("/").at(-1) ?? "";
  try {
    const decoded = decodeURIComponent(segment);
    return decoded || fallback;
  } catch {
    return segment || fallback;
  }
}

export function PdfPreview(props: PdfPreviewProps) {
  // A retry can mint a URL on the connection's current address; a new opening URI replaces it.
  const [retried, setRetried] = useState<{ readonly from: string; readonly uri: string } | null>(
    null,
  );
  const uri = retried?.from === props.uri ? retried.uri : props.uri;
  return (
    <PdfPreviewSession
      key={`${uri}:${props.cacheKey ?? ""}`}
      uri={uri}
      title={props.title}
      cacheKey={props.cacheKey}
      refreshUri={props.refreshUri}
      onCancel={props.onCancel}
      onNotPdf={props.onNotPdf}
      onRefreshedUri={(next) => setRetried({ from: props.uri, uri: next })}
    />
  );
}

function PdfPreviewSession(props: {
  readonly uri: string;
  readonly title?: string | undefined;
  readonly cacheKey?: string | undefined;
  readonly refreshUri: PdfPreviewProps["refreshUri"];
  readonly onCancel?: PdfPreviewProps["onCancel"];
  readonly onNotPdf: PdfPreviewProps["onNotPdf"];
  readonly onRefreshedUri: (uri: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const key = pdfAtomKey(props.uri, props.cacheKey);
  const atom = preparedPdfAtom(key);
  const prepared = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const [retrying, setRetrying] = useState(false);
  const [progress, setProgress] = useState<PdfDownloadProgress | null>(null);
  const closed = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to throttled download progress while this viewer mounts
  useEffect(() => {
    closed.current = false;
    const unsubscribe = subscribePdfProgress(key, (next) => {
      if (!closed.current) setProgress(next);
    });
    return () => {
      closed.current = true;
      unsubscribe();
    };
  }, [key]);
  const effectiveCacheKey = props.cacheKey ?? pdfExternalUrlCacheKey(props.uri.split("#", 1)[0]!);
  const retry = async () => {
    setRetrying(true);
    setProgress(null);
    if (file !== null && unrenderable === file) {
      await evictCachedPdf(effectiveCacheKey);
    }
    const next = await props.refreshUri?.().catch(() => null);
    if (closed.current) return;
    setRetrying(false);
    if (next && next !== props.uri) props.onRefreshedUri?.(next);
    else refresh();
  };
  // A render failure belongs to the downloaded copy that failed; Retry replaces it.
  const [unrenderable, setUnrenderable] = useState<unknown>(null);
  const file = prepared._tag === "Success" && !prepared.waiting ? prepared.value : null;
  const [challenge, setChallenge] = useState<{ file: typeof file; incorrect: boolean } | null>(
    null,
  );
  const [attempt, setAttempt] = useState<{ file: typeof file; password: string } | null>(null);
  const failed = prepared._tag === "Failure" && !prepared.waiting;
  const failure = failed ? Option.getOrNull(AsyncResult.error(prepared))?.cause : undefined;
  const notPdf = props.onNotPdf !== undefined && isFileResponseMismatch(failure);
  const onNotPdf = useEffectEvent(() => props.onNotPdf?.(failure));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a link that served a web page to the browser once
  useEffect(() => {
    if (notPdf) onNotPdf();
  }, [notPdf]);
  const error =
    file !== null && unrenderable === file
      ? gt`The PDF could not be rendered. It may be damaged.`
      : failed && !notPdf
        ? (errorDisplayMessage(failure, m) ?? m(msg("The PDF could not be loaded.")))
        : null;
  const localUri = file?.uri ?? null;
  const fileName = props.title || fallbackTitleFromUri(props.uri, gt`PDF`);

  if (error && !retrying) {
    return (
      <View className="flex-1 gap-4 bg-card">
        <FilePreviewNotice title={gt`Could not load PDF`}>{error}</FilePreviewNotice>
        <View className="flex-row items-center justify-center gap-3">
          <ControlPill label={gt`Try again`} variant="pill" onPress={() => void retry()} />
          {props.onCancel ? (
            <ControlPill label={gt`Cancel`} variant="pill" onPress={props.onCancel} />
          ) : null}
        </View>
      </View>
    );
  }
  if (localUri === null || retrying) {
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
      {challenge !== null && challenge.file === file ? (
        <FilePasswordPrompt
          incorrect={challenge.incorrect}
          onSubmit={(password) => {
            setAttempt({ file, password });
            setChallenge(null);
          }}
        />
      ) : (
        <Pdf
          password={attempt?.file === file ? attempt?.password : undefined}
          onPasswordRequired={({ incorrect }) => {
            setAttempt(null);
            setChallenge({ file, incorrect });
          }}
          source={{ uri: localUri }}
          initialPage={pdfInitialPage(props.uri) - 1}
          enableAnnotationRendering
          enableDoubleTapZoom
          onLinkPress={({ url: href }) => {
            const url = pdfLinkUrl(href, props.uri);
            if (url !== null) void tryOpenExternalUrl(url, "file-preview");
          }}
          onError={() => {
            setUnrenderable(file);
            void evictCachedPdf(effectiveCacheKey);
          }}
          style={{ flex: 1, width: "100%" }}
        />
      )}
    </View>
  );
}
