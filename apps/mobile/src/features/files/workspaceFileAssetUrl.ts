import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useMemo } from "react";

import { useImageAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { isPdfFile } from "../../lib/filePreview";
import {
  isAbsolutePath,
  isAudioPreviewFile,
  isVideoPreviewFile,
  resolveWorkspaceFilePath,
} from "./filePath";

export function buildWorkspaceFileAssetResource(props: {
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly threadId: ThreadId | null;
  readonly draftCwd?: string | null;
}): AssetResource | null {
  if (props.cwd === null || props.relativePath === null) return null;
  const absolutePath = resolveWorkspaceFilePath(props.cwd, props.relativePath);
  if (props.threadId !== null) {
    return {
      _tag:
        isVideoPreviewFile(absolutePath) ||
        isAudioPreviewFile(absolutePath) ||
        isPdfFile({ name: absolutePath }) ||
        isAbsolutePath(props.relativePath)
          ? "media-file"
          : "workspace-file",
      threadId: props.threadId,
      path: absolutePath,
    };
  }
  const draftCwd = props.draftCwd ?? null;
  if (draftCwd === null) return null;
  return { _tag: "draft-workspace-file", cwd: draftCwd, path: props.relativePath };
}

export function useWorkspaceFileAssetUrlState(props: {
  readonly cwd: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly relativePath: string | null;
  readonly threadId: ThreadId | null;
  readonly draftCwd?: string | null;
}) {
  const { cwd, relativePath, threadId, draftCwd } = props;
  const resource = useMemo<AssetResource | null>(
    () => buildWorkspaceFileAssetResource({ cwd, relativePath, threadId, draftCwd }),
    [cwd, relativePath, threadId, draftCwd],
  );
  // An open file stays on screen through a dropped connection.
  const state = useImageAssetUrlState(props.environmentId, resource);
  const refresh = useRefreshAssetUrl(props.environmentId, resource);
  return { ...state, resource, refresh };
}
