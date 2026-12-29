import { inferFileDragMimeType } from "@t3tools/client-runtime/media-actions";
import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import { splitFilePathPosition } from "@t3tools/shared/fileLinks";

import type { MediaActionsSource } from "../lib/mediaActionsSource";

export interface MobileMediaDragMeta {
  readonly fileName: string | undefined;
  readonly mimeType: string | undefined;
}

const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i;

export function resolveMobileMediaDragMeta(options: {
  readonly actionsSource?: MediaActionsSource | undefined;
  readonly fileName?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly mimeType?: string | null | undefined;
  readonly uri?: string | null | undefined;
}): MobileMediaDragMeta {
  const referenceName = options.actionsSource?.reference
    ? mediaReferenceFileName(options.actionsSource.reference)
    : undefined;
  const cleanedPath = options.path ? splitFilePathPosition(options.path.trim()).path : undefined;
  const pathName = cleanedPath ? cleanedPath.split(/[\\/]/).pop()?.trim() : undefined;
  const sourceName = options.actionsSource?.name
    ? splitFilePathPosition(options.actionsSource.name.trim()).path
    : undefined;
  const explicitName = options.fileName
    ? splitFilePathPosition(options.fileName.trim()).path
    : undefined;

  const fileName =
    (referenceName && HAS_EXTENSION.test(referenceName) ? referenceName : undefined) ??
    (pathName && HAS_EXTENSION.test(pathName) ? pathName : undefined) ??
    (explicitName && HAS_EXTENSION.test(explicitName) ? explicitName : undefined) ??
    (sourceName && HAS_EXTENSION.test(sourceName) ? sourceName : undefined) ??
    referenceName ??
    pathName ??
    explicitName ??
    sourceName ??
    undefined;

  const mimeType = inferFileDragMimeType({
    mimeType: options.mimeType?.trim() || options.actionsSource?.mimeType?.trim() || undefined,
    path: cleanedPath,
    fileName,
    url: options.uri,
  });

  return { fileName, mimeType };
}
