import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import { windowedIndices, type SiblingFileItem } from "@t3tools/client-runtime/sibling-files";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { View } from "react-native";

import { MediaActionsMenu } from "../../components/MediaActionsMenu";
import {
  FilePreviewModal,
  type FilePreviewItem,
  type FilePreviewSource,
} from "../../components/ui/FilePreviewModal";
import { useBarOverlap, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import type { MediaActionsSource } from "../../lib/mediaActionsSource";
import { T3ImageGallery } from "../../native/T3ImageGallery";
import type { AssetUrlFailureReason } from "../../state/asset-url-state";
import { useImageAssetUrlState } from "../../state/assets";
import { useMediaActions } from "../../state/mediaActions";
import { FilePreviewLoading } from "./FilePreviewFeedback";
import { WorkspaceFilePreviewError } from "./WorkspaceFilePreviewError";
import { buildWorkspaceFileAssetResource } from "./workspaceFileAssetUrl";

function withRevisionParam(uri: string, previewRevision: number): string {
  if (previewRevision === 0) return uri;
  return `${uri}${uri.includes("?") ? "&" : "?"}revision=${previewRevision}`;
}

function SiblingImageUrlResolver(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadId: ThreadId | null;
  readonly siblingPath: string;
  readonly previewRevision: number;
  readonly onResolved: (path: string, uri: string | null, revision: number) => void;
}) {
  const { cwd, siblingPath, threadId, previewRevision, onResolved } = props;
  const resource = useMemo(
    () =>
      buildWorkspaceFileAssetResource({
        cwd,
        relativePath: siblingPath,
        threadId,
        draftCwd: threadId === null ? cwd : null,
      }),
    [cwd, siblingPath, threadId],
  );
  const state = useImageAssetUrlState(props.environmentId, resource);
  const uri = state._tag === "Success" ? withRevisionParam(state.url, previewRevision) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the sliding-window sibling URL into the parent gallery map
  useEffect(() => {
    onResolved(siblingPath, uri, previewRevision);
  }, [onResolved, previewRevision, siblingPath, uri]);
  return null;
}

export function WorkspaceFileImagePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadId: ThreadId | null;
  readonly accessibilityLabel: string;
  readonly uri: string | null;
  readonly previewFailure: AssetUrlFailureReason | null;
  readonly previewRevision: number;
  readonly onRetryPreview: () => void;
  readonly actionsSource?: MediaActionsSource;
  readonly siblings: ReadonlyArray<SiblingFileItem>;
  readonly activeIndex: number;
  readonly onSelectIndex: (index: number) => void;
  readonly onFullScreenChange?: (open: boolean) => void;
}) {
  const gt = useGT();
  const barOverlap = useBarOverlap();
  const bottomInset = useUnadjustedBottomInset();
  const galleryId = useId();
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const [resolvedState, setResolvedState] = useState<{
    readonly revision: number;
    readonly byPath: Readonly<Record<string, string>>;
  }>({ revision: props.previewRevision, byPath: {} });
  if (resolvedState.revision !== props.previewRevision) {
    setResolvedState({ revision: props.previewRevision, byPath: {} });
  }
  const resolvedByPath =
    resolvedState.revision === props.previewRevision ? resolvedState.byPath : {};
  const mediaActions = useMediaActions(props.actionsSource);

  const siblings = useMemo<ReadonlyArray<SiblingFileItem>>(
    () =>
      props.siblings.length > 0
        ? props.siblings
        : [{ path: props.accessibilityLabel, name: props.accessibilityLabel }],
    [props.siblings, props.accessibilityLabel],
  );
  const activeIndex = Math.max(0, Math.min(siblings.length - 1, props.activeIndex));
  const activeSibling = siblings[activeIndex]!;

  const handleResolved = useCallback((path: string, uri: string | null, revision: number) => {
    setResolvedState((current) => {
      const base = current.revision === revision ? current.byPath : {};
      if (uri === null) {
        if (!(path in base)) {
          return current.revision === revision ? current : { revision, byPath: {} };
        }
        const next = { ...base };
        delete next[path];
        return { revision, byPath: next };
      }
      if (current.revision === revision && base[path] === uri) return current;
      return { revision, byPath: { ...base, [path]: uri } };
    });
  }, []);

  // Mint/subscribe across the full ±2 window (including activeIndex) so swiping away from a page
  // never drops its URL to "" for a render and triggers native eviction/re-fetch.
  const windowIndices = useMemo(
    () => windowedIndices(activeIndex, siblings.length, 2),
    [activeIndex, siblings.length],
  );
  const windowSet = useMemo(() => new Set(windowIndices), [windowIndices]);

  const sourceIdentifiers = useMemo(
    () => siblings.map((sibling) => `${galleryId}:${sibling.path}`),
    [galleryId, siblings],
  );
  const names = useMemo(() => siblings.map((sibling) => sibling.name), [siblings]);
  const urls = useMemo(
    () =>
      siblings.map((sibling, index) => {
        if (!windowSet.has(index)) return "";
        if (index === activeIndex) return props.uri ?? resolvedByPath[sibling.path] ?? "";
        return resolvedByPath[sibling.path] ?? "";
      }),
    [activeIndex, props.uri, resolvedByPath, siblings, windowSet],
  );

  const setFullScreenPreview = (next: FilePreviewSource | null) => {
    setPreview(next);
    props.onFullScreenChange?.(next !== null);
  };

  const handleOpenFullscreen = (tappedIndex: number) => {
    const clamped = Math.max(0, Math.min(siblings.length - 1, tappedIndex));
    const galleryItems: FilePreviewItem[] = siblings.map((sibling, index) => {
      const resource = buildWorkspaceFileAssetResource({
        cwd: props.cwd,
        relativePath: sibling.path,
        threadId: props.threadId,
        draftCwd: props.threadId === null ? props.cwd : null,
      });
      const resolvedUrl =
        index === activeIndex
          ? (props.uri ?? resolvedByPath[sibling.path] ?? null)
          : (resolvedByPath[sibling.path] ?? null);
      const itemActionsSource: MediaActionsSource | undefined =
        index === activeIndex
          ? props.actionsSource
          : resource !== null && "path" in resource && typeof resource.path === "string"
            ? {
                reference: mediaFileReference(resource.path, props.cwd),
                name: sibling.name,
                mimeType:
                  mediaMimeTypeFromExtension(sibling.path.slice(sibling.path.lastIndexOf("."))) ??
                  "application/octet-stream",
                environmentId: props.environmentId,
                ...(props.threadId === null ? {} : { threadId: props.threadId }),
                resource,
              }
            : undefined;
      const sourceIdentifier = sourceIdentifiers[index]!;
      // Already-warm URLs open immediately; distant siblings stay lazy for ±2 resolution in FilePreviewSession.
      if (resolvedUrl) {
        return {
          kind: "image",
          uri: resolvedUrl,
          name: sibling.name,
          sourceIdentifier,
          ...(itemActionsSource ? { actionsSource: itemActionsSource } : {}),
        };
      }
      if (resource !== null) {
        return {
          kind: "image",
          name: sibling.name,
          sourceIdentifier,
          environmentId: props.environmentId,
          resource,
          ...(itemActionsSource ? { actionsSource: itemActionsSource } : {}),
        };
      }
      return {
        kind: "image",
        uri: "",
        name: sibling.name,
        sourceIdentifier,
      };
    });

    const selected = galleryItems[clamped];
    if (!selected) return;
    if ("uri" in selected && selected.uri === "") return;
    setFullScreenPreview({ ...selected, gallery: galleryItems });
  };

  if (siblings.length <= 1 && props.previewFailure !== null) {
    return (
      <WorkspaceFilePreviewError
        environmentId={props.environmentId}
        reason={props.previewFailure}
        onRetry={props.onRetryPreview}
      />
    );
  }

  if (siblings.length <= 1 && props.uri === null) {
    return <FilePreviewLoading message={gt`Preparing image preview...`} background="card" />;
  }

  return (
    <View
      className="relative flex-1 bg-subtle"
      style={{ marginTop: barOverlap, paddingBottom: bottomInset }}
    >
      {windowIndices.map((index) => {
        const sibling = siblings[index];
        if (!sibling) return null;
        return (
          <SiblingImageUrlResolver
            key={sibling.path}
            environmentId={props.environmentId}
            cwd={props.cwd}
            threadId={props.threadId}
            siblingPath={sibling.path}
            previewRevision={props.previewRevision}
            onResolved={handleResolved}
          />
        );
      })}
      <MediaActionsMenu media={mediaActions} style={{ flex: 1 }}>
        <T3ImageGallery
          urls={urls}
          names={names}
          sourceIdentifiers={sourceIdentifiers}
          selectedIndex={activeIndex}
          onPageChange={props.onSelectIndex}
          onTapPage={handleOpenFullscreen}
          style={{ flex: 1 }}
        />
      </MediaActionsMenu>
      {siblings.length > 1 && props.previewFailure !== null ? (
        <View
          pointerEvents="box-none"
          className="absolute inset-0 items-center justify-center bg-card/90 px-6"
        >
          <WorkspaceFilePreviewError
            environmentId={props.environmentId}
            reason={props.previewFailure}
            onRetry={props.onRetryPreview}
          />
        </View>
      ) : null}
      <FilePreviewModal
        source={preview}
        onPageChange={(nextIndex) => {
          if (siblings[nextIndex] && nextIndex !== activeIndex) {
            props.onSelectIndex(nextIndex);
          }
        }}
        onRequestClose={(finalIndex) => {
          if (
            typeof finalIndex === "number" &&
            siblings[finalIndex] &&
            siblings[finalIndex].path !== activeSibling.path
          ) {
            props.onSelectIndex(finalIndex);
          }
          setFullScreenPreview(null);
        }}
      />
    </View>
  );
}
