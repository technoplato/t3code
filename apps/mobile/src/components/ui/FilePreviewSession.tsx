import {
  AssetSourceControlMediaUrlValidationError,
  AssetWorkspaceAssetNotFoundError,
  SOURCE_CONTROL_MEDIA_ASSET,
} from "@t3tools/contracts/assets";
import { pdfAssetCacheKey, pdfExternalUrlCacheKey } from "@t3tools/client-runtime/pdf-download";
import { windowedIndices } from "@t3tools/client-runtime/sibling-files";
import { translatableError } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { type M, getMessages, useMessages, msg, useGT } from "gt-react-native";
import * as Dialog from "./Dialog";
import { useContext, useEffect, useEffectEvent, useRef, useState, type ComponentType } from "react";

import { loadLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import {
  downloadAndShareAttachment,
  isFileResponseMismatch,
  nativeViewerErrorMessage,
  shareLocalAttachment,
} from "../../lib/attachmentDownload";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { usePreviewPresentation } from "../../lib/previewPresentation";
import * as assetState from "../../state/assets";
import {
  filePreviewGallery,
  filePreviewKey,
  filePreviewName,
  filePreviewSourceIdentifier,
} from "../../lib/filePreviewGallery";
import { FilePreviewGallery } from "./FilePreviewGallery";
import type { MediaActionsSource } from "../../lib/mediaActionsSource";
import type {
  FilePreviewItem,
  FilePreviewModalProps,
  FilePreviewSource,
  FilePreviewViewerProps,
} from "./FilePreviewModal.types";

interface FilePreviewSessionOptions {
  /** Opens before every image resolves; the viewer takes later URLs as they arrive. */
  readonly progressiveGallery: boolean;
  readonly Viewer: ComponentType<FilePreviewViewerProps>;
}

class PreviewResolutionError extends Schema.TaggedError<PreviewResolutionError>()(
  "PreviewResolutionError",
  { cause: Schema.Defect(), fallbackMessage: Schema.String },
) {
  override get message(): string {
    return this.fallbackMessage;
  }
}

const isPreviewResolutionError = Schema.is(PreviewResolutionError);
const isAssetNotFoundError = Schema.is(AssetWorkspaceAssetNotFoundError);
const isUnproxiedMediaError = Schema.is(AssetSourceControlMediaUrlValidationError);

function remotePreviewFailureMessage(error: unknown, m: M): string {
  if (!isAssetNotFoundError(error)) {
    return m(
      msg("Reconnect to this environment and try again. The file may have been moved or deleted."),
    );
  }
  const path = error.checkedPath ?? ("path" in error.resource ? error.resource.path : undefined);
  return path ? m(msg`The file was not found at ${{ path }}.`) : error.message;
}

interface ResolvedPreviewUri {
  readonly uri: string;
  readonly cacheKey?: string;
  readonly item?: FilePreviewItem;
  readonly dispose?: () => void;
}

function deriveInitialCacheKey(item: FilePreviewItem): string | undefined {
  if (item.cacheKey) return item.cacheKey;
  if ("uri" in item) return pdfExternalUrlCacheKey(item.uri);
  if ("resource" in item) {
    return pdfAssetCacheKey(item.environmentId, item.resource, item.fileRevision);
  }
  return undefined;
}

async function refreshAssetUrlForPreview(
  environmentId: Extract<FilePreviewItem, { readonly environmentId: unknown }>["environmentId"],
  resource: Extract<FilePreviewItem, { readonly resource: unknown }>["resource"],
  signal: AbortSignal,
): Promise<{ readonly url: string; readonly fileRevision?: string } | null> {
  if (
    Object.hasOwn(assetState, "refreshAssetUrlWithMetadata") &&
    typeof assetState.refreshAssetUrlWithMetadata === "function"
  ) {
    return assetState.refreshAssetUrlWithMetadata(environmentId, resource, signal);
  }
  const url = await assetState.refreshAssetUrl(environmentId, resource, signal);
  return url ? { url } : null;
}

function remoteActionsResource(item: FilePreviewItem): {
  readonly environmentId: Extract<
    MediaActionsSource,
    { readonly resource: unknown }
  >["environmentId"];
  readonly resource: Extract<MediaActionsSource, { readonly resource: unknown }>["resource"];
} | null {
  const actions = item.actionsSource;
  if (!actions || !("resource" in actions)) return null;
  return { environmentId: actions.environmentId, resource: actions.resource };
}

function extractUrlFragment(uri: string): string {
  const hashIndex = uri.indexOf("#");
  return hashIndex === -1 ? "" : uri.slice(hashIndex);
}

async function resolvePreviewUri(
  rawItem: FilePreviewItem,
  signal: AbortSignal,
  options?: { readonly forceRefresh?: boolean },
): Promise<ResolvedPreviewUri | null> {
  const m = await getMessages();
  const item = rawItem.resolveTarget ? await rawItem.resolveTarget(signal) : rawItem;
  if (signal.aborted || item === null) return null;

  if ("uri" in item) {
    // Files-tab "Open PDF" passes both an initial signed `uri` and `actionsSource.resource`;
    // on forceRefresh (Retry), re-mint a fresh signed URL and revision from `actionsSource`.
    const remote = options?.forceRefresh ? remoteActionsResource(item) : null;
    if (remote) {
      const refreshed = await refreshAssetUrlForPreview(
        remote.environmentId,
        remote.resource,
        signal,
      )
        .then((value) => {
          if (!value) throw translatableError(msg("Reconnect to this environment and try again."));
          return value;
        })
        .catch((error: unknown) => {
          throw new PreviewResolutionError({
            cause: error,
            fallbackMessage: remotePreviewFailureMessage(error, m),
          });
        });
      const cacheKey =
        pdfAssetCacheKey(
          remote.environmentId,
          remote.resource,
          refreshed.fileRevision ?? item.fileRevision,
        ) ?? item.cacheKey;
      return {
        uri: refreshed.url + extractUrlFragment(item.uri),
        ...(cacheKey ? { cacheKey } : {}),
        item,
      };
    }
    return {
      uri: item.uri,
      cacheKey: item.cacheKey ?? pdfExternalUrlCacheKey(item.uri),
      item,
    };
  }
  if ("attachment" in item) {
    const local = await loadLocalAttachmentPreview(item.attachment, signal).catch(
      (error: unknown) => {
        throw new PreviewResolutionError({
          cause: error,
          fallbackMessage: m(msg("Attach the file again and retry.")),
        });
      },
    );
    if (!local) return null;
    return { ...local, item };
  }

  // Fast path: caller (e.g. rendered inline PDF thumbnail tile) already has a valid signed URL + revision.
  // Skip on forceRefresh (Retry) so expired signed URLs or edited files always re-mint from server.
  if (!options?.forceRefresh && item.resolvedUri && item.cacheKey) {
    return {
      uri: item.resolvedUri + (item.srcFragment ?? ""),
      cacheKey: item.cacheKey,
      item,
    };
  }

  // Refresh expired URLs before handing them to Quick Look or ACTION_VIEW, which retain them.
  const refreshed = await refreshAssetUrlForPreview(item.environmentId, item.resource, signal)
    .then((value) => {
      if (!value) throw translatableError(msg("Reconnect to this environment and try again."));
      return value;
    })
    .catch((error: unknown) => {
      // The server cannot fetch this host (an older release, or the host turned off), so the
      // inline image loaded it directly; the preview does the same.
      if (item.resource._tag === SOURCE_CONTROL_MEDIA_ASSET && isUnproxiedMediaError(error)) {
        return { url: item.resource.url, fileRevision: undefined };
      }
      throw new PreviewResolutionError({
        cause: error,
        fallbackMessage: remotePreviewFailureMessage(error, m),
      });
    });
  // Fresh server fileRevision always wins over a caller-supplied cacheKey so edited PDFs never hit stale cache.
  const cacheKey =
    pdfAssetCacheKey(
      item.environmentId,
      item.resource,
      refreshed.fileRevision ?? item.fileRevision,
    ) ?? item.cacheKey;
  return {
    uri: refreshed.url + (item.srcFragment ?? ""),
    ...(cacheKey ? { cacheKey } : {}),
    item,
  };
}

// Shares from the unresolved item so remote URLs refresh and draft files take their own lease.
function pdfActionsSource(item: FilePreviewItem): MediaActionsSource {
  const metadata = {
    name: filePreviewName(item),
    mimeType: item.mimeType ?? "application/pdf",
    ...(item.sourceIdentifier ? { sourceIdentifier: item.sourceIdentifier } : {}),
  };
  if ("uri" in item) return { ...metadata, uri: item.uri };
  if ("attachment" in item) return { ...metadata, attachment: item.attachment };
  return { ...metadata, environmentId: item.environmentId, resource: item.resource };
}

function initialResolvedUri(item: FilePreviewItem): string | undefined {
  if (item.resolveTarget) return undefined;
  if ("uri" in item) return item.uri;
  if (item.resolvedUri && item.cacheKey) return item.resolvedUri + (item.srcFragment ?? "");
  return undefined;
}

function ResolvedFilePreview(
  props: FilePreviewSessionOptions & {
    readonly source: FilePreviewSource;
    readonly onRequestClose: (finalIndex?: number) => void;
    readonly onPageChange?: (index: number) => void;
    readonly onOpenError?: (error: unknown) => void;
    readonly onPresent: (isFinished: () => boolean) => void;
    readonly onAttachFile?: FilePreviewModalProps["onAttachFile"];
  },
) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const { progressiveGallery, Viewer } = props;
  // Freeze the group at opening; streaming messages and URL refreshes must not reopen the viewer.
  const [items] = useState(() => filePreviewGallery(props.source, []));
  const selectedKey = filePreviewKey(props.source);
  const selectedIndex = Math.max(
    0,
    items.findIndex((item) => filePreviewKey(item) === selectedKey),
  );
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  // Undefined while resolving, null once it cannot be.
  const [uris, setUris] = useState<readonly (string | null | undefined)[]>(() =>
    items.map((item) => initialResolvedUri(item)),
  );
  const [resolvedMeta, setResolvedMeta] = useState<{
    readonly cacheKey?: string;
    readonly item?: FilePreviewItem;
  }>(() => {
    const initial = items[selectedIndex];
    const cacheKey = initial ? deriveInitialCacheKey(initial) : undefined;
    return cacheKey ? { cacheKey } : {};
  });
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [resolveAttempt, setResolveAttempt] = useState(0);
  const forceRefreshSelectedRef = useRef(false);
  const inFlightRef = useRef(new Map<number, AbortController>());
  const settledRef = useRef(
    new Set<number>(
      items.flatMap((item, index) => (initialResolvedUri(item) !== undefined ? [index] : [])),
    ),
  );
  const leasesRef = useRef<(() => void)[]>([]);
  const mountedRef = useRef(true);
  const onResolutionError = useEffectEvent((error: PreviewResolutionError) => {
    const current = items[selectedIndex];
    if (current?.kind === "pdf" && !props.onOpenError) {
      setResolutionError(error.fallbackMessage);
      return;
    }
    if (props.onOpenError) props.onOpenError(error.cause);
    else Dialog.alert(gt`Could not open preview`, error.fallbackMessage);
    props.onRequestClose();
  });
  const onTargetRedirected = useEffectEvent(() => props.onRequestClose());
  // Clean up all in-flight resolutions and local file leases only when the preview closes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds local preview file leases until the presentation closes
  useEffect(() => {
    mountedRef.current = true;
    const inFlight = inFlightRef.current;
    const leases = leasesRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      for (const dispose of leases) dispose();
      leases.length = 0;
    };
  }, []);
  // Sliding-window URL minting: resolve only indices within ±2 of activeIndex so 100+ image folders
  // never fire an RPC storm up front.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves preview URLs lazily for the active ±2 window and cancels out-of-window requests
  useEffect(() => {
    const windowIndices = windowedIndices(activeIndex, items.length, 2);
    const windowSet = new Set(windowIndices);
    const inFlight = inFlightRef.current;
    for (const [index, controller] of inFlight) {
      if (!windowSet.has(index)) {
        controller.abort();
        inFlight.delete(index);
      }
    }
    const settle = (index: number, uri: string | null) =>
      setUris((current) => current.map((value, at) => (at === index ? uri : value)));
    for (const index of windowIndices) {
      const item = items[index];
      if (!item || settledRef.current.has(index) || inFlight.has(index)) {
        continue;
      }
      const controller = new AbortController();
      inFlight.set(index, controller);
      const forceRefresh =
        resolveAttempt > 0 && index === selectedIndex && forceRefreshSelectedRef.current;
      if (forceRefresh) forceRefreshSelectedRef.current = false;
      void resolvePreviewUri(item, controller.signal, { forceRefresh }).then(
        (resolved) => {
          inFlight.delete(index);
          if (!mountedRef.current || controller.signal.aborted) {
            resolved?.dispose?.();
            return;
          }
          if (resolved === null && index === selectedIndex && item.resolveTarget) {
            // Target resolved into another screen (e.g. directory navigation); close quietly.
            onTargetRedirected();
            return;
          }
          if (resolved?.dispose) leasesRef.current.push(resolved.dispose);
          if (index === selectedIndex && resolved) {
            setResolvedMeta({
              ...(resolved.cacheKey ? { cacheKey: resolved.cacheKey } : {}),
              ...(resolved.item ? { item: resolved.item } : {}),
            });
          }
          settledRef.current.add(index);
          settle(index, resolved?.uri ?? null);
        },
        (error: unknown) => {
          inFlight.delete(index);
          if (!mountedRef.current || controller.signal.aborted) return;
          if (index !== selectedIndex) {
            settledRef.current.add(index);
            settle(index, null);
            return;
          }
          for (const other of inFlight.values()) other.abort();
          inFlight.clear();
          onResolutionError(
            isPreviewResolutionError(error)
              ? error
              : new PreviewResolutionError({
                  cause: error,
                  fallbackMessage: readMessages()(msg("Try again.")),
                }),
          );
        },
      );
    }
  }, [activeIndex, items, selectedIndex, resolveAttempt]);

  const rawSelected = resolvedMeta.item ?? items[selectedIndex]!;
  const selected = { ...rawSelected, name: filePreviewName(rawSelected) };
  if (selected.kind === "image") {
    const initialWindow = windowedIndices(selectedIndex, items.length, 2);
    // A viewer that resets image gestures when its sources change waits for the initial window.
    if (!progressiveGallery && initialWindow.some((index) => uris[index] === undefined)) {
      return null;
    }
    const images = items.map((item, index) => {
      const uri = uris[index];
      return {
        ...item,
        name: filePreviewName(item),
        sourceIdentifier: filePreviewSourceIdentifier(item),
        ...(uri ? { uri } : uri === null ? { failed: true } : {}),
      };
    });
    return (
      <Viewer
        source={{ kind: "image", images, selectedIndex }}
        onRequestClose={(finalIndex) => props.onRequestClose(finalIndex ?? activeIndex)}
        onPageChange={(nextIndex) => {
          if (nextIndex >= 0 && nextIndex < items.length) {
            setActiveIndex(nextIndex);
            props.onPageChange?.(nextIndex);
          }
        }}
        onAttachFile={props.onAttachFile}
        onPresent={props.onPresent}
        {...(props.onOpenError ? { onOpenError: props.onOpenError } : {})}
      />
    );
  }

  const uri = uris[selectedIndex];
  const retryResolution = () => {
    const selectedItem = items[selectedIndex];
    const canRefreshUriItem =
      selectedItem !== undefined &&
      "uri" in selectedItem &&
      remoteActionsResource(selectedItem) !== null;
    if (!selectedItem || ("uri" in selectedItem && !canRefreshUriItem)) {
      setResolutionError(null);
      return;
    }
    inFlightRef.current.get(selectedIndex)?.abort();
    inFlightRef.current.delete(selectedIndex);
    settledRef.current.delete(selectedIndex);
    forceRefreshSelectedRef.current = true;
    setResolutionError(null);
    setUris((current) => current.map((value, at) => (at === selectedIndex ? undefined : value)));
    setResolveAttempt((value) => value + 1);
  };

  // Non-PDF documents wait for their URL; PDFs mount the viewer immediately at 0 ms so users
  // see filename, progress, and Cancel during metadata & URL mint RPCs.
  if (selected.kind !== "pdf" && !uri) return null;

  const onOpenError = async (error: unknown) => {
    if (
      uri &&
      selected.webLink &&
      isFileResponseMismatch(error) &&
      (await tryOpenExternalUrl(uri, "markdown-link"))
    )
      return;
    if (props.onOpenError) return props.onOpenError(error);
    Dialog.alert(gt`Could not open preview`, nativeViewerErrorMessage(error, m), [
      { text: gt`Cancel`, style: "cancel" },
      ...(selected.kind === "document" && uri
        ? [
            {
              text: gt`Save or share`,
              onPress: () => {
                const input = {
                  attachment: {
                    name: selected.name,
                    mimeType: selected.mimeType ?? "application/octet-stream",
                  },
                  signal: new AbortController().signal,
                };
                const sharing = /^(file|content):/.test(uri)
                  ? shareLocalAttachment({ ...input, uri })
                  : downloadAndShareAttachment({ ...input, url: uri });
                void sharing.catch(() =>
                  Dialog.alert(gt`Could not share file`, gt`Please try again.`),
                );
              },
            },
          ]
        : []),
    ]);
  };
  const actionsSource =
    selected.kind === "pdf" ? (selected.actionsSource ?? pdfActionsSource(selected)) : undefined;
  const effectiveCacheKey = resolvedMeta.cacheKey ?? deriveInitialCacheKey(selected);
  const resolutionPhase = resolutionError
    ? ("error" as const)
    : uri
      ? ("ready" as const)
      : ("resolving" as const);
  return (
    <Viewer
      source={{
        ...selected,
        kind: selected.kind,
        ...(uri ? { uri } : {}),
        ...(effectiveCacheKey ? { cacheKey: effectiveCacheKey } : {}),
        resolutionPhase,
        ...(resolutionError ? { resolutionError } : {}),
        onRetryResolution: retryResolution,
        ...(actionsSource ? { actionsSource } : {}),
      }}
      onRequestClose={props.onRequestClose}
      onOpenError={onOpenError}
      onAttachFile={props.onAttachFile}
      onPresent={props.onPresent}
    />
  );
}

/**
 * The part of FilePreviewModal both platforms share: it resolves sources, freezes the gallery
 * at opening and closes with its screen. Each platform's FilePreviewModal passes its viewer.
 */
export function FilePreviewSession(props: FilePreviewModalProps & FilePreviewSessionOptions) {
  const group = useContext(FilePreviewGallery);
  const source =
    props.source === null
      ? null
      : { ...props.source, gallery: filePreviewGallery(props.source, group) };
  usePreviewPresentation(source && filePreviewKey(source), props.onRequestClose);
  // A tap can land after the native viewer closed but before its close reached the caller, which
  // still holds the same item; that tap only opens a new viewer under a new key.
  // Only a viewer that presented and has since closed reopens; one still resolving never does.
  const [opening, setOpening] = useState<{
    readonly source: FilePreviewModalProps["source"];
    readonly count: number;
    readonly presented: { readonly isFinished: () => boolean } | null;
  }>({ source: props.source, count: 0, presented: null });
  if (opening.source !== props.source) {
    const sameItem =
      opening.source !== null &&
      props.source !== null &&
      filePreviewKey(opening.source) === filePreviewKey(props.source);
    const reopened = sameItem && opening.presented?.isFinished() === true;
    setOpening({
      source: props.source,
      count: opening.count + (reopened ? 1 : 0),
      presented: sameItem && !reopened ? opening.presented : null,
    });
  }
  const { count } = opening;
  const onPresent = (isFinished: () => boolean) =>
    setOpening((current) =>
      current.count === count && current.presented === null
        ? { ...current, presented: { isFinished } }
        : current,
    );

  if (!source) return null;
  return (
    <ResolvedFilePreview
      key={`${opening.count}:${filePreviewKey(source)}`}
      source={source}
      onRequestClose={props.onRequestClose}
      progressiveGallery={props.progressiveGallery}
      Viewer={props.Viewer}
      onAttachFile={props.onAttachFile}
      onPresent={onPresent}
      {...(props.onPageChange ? { onPageChange: props.onPageChange } : {})}
      {...(props.onOpenError ? { onOpenError: props.onOpenError } : {})}
    />
  );
}
