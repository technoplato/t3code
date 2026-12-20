import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";

import type { MediaActionsSource } from "../lib/mediaActionsSource";

export interface MobileMediaDragMeta {
  readonly fileName: string | undefined;
  readonly mimeType: string | undefined;
}

const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i;

const EXTRA_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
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

function guessMimeType(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const clean = value.split("#")[0]?.split("?")[0] ?? value;
  const dot = clean.lastIndexOf(".");
  if (dot >= 0) {
    const ext = clean.slice(dot).toLowerCase();
    const extra = EXTRA_MIME_BY_EXTENSION[ext];
    if (extra) return extra;
    const fromExt = mediaMimeTypeFromExtension(ext);
    if (fromExt) return fromExt;
  }
  return mediaMimeType(clean) ?? undefined;
}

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
  const pathName = options.path ? options.path.split(/[\\/]/).pop()?.trim() : undefined;
  const sourceName = options.actionsSource?.name?.trim();
  const explicitName = options.fileName?.trim();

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

  const mimeType =
    options.mimeType?.trim() ||
    options.actionsSource?.mimeType?.trim() ||
    guessMimeType(options.path) ||
    guessMimeType(fileName) ||
    guessMimeType(options.uri) ||
    undefined;

  return { fileName, mimeType };
}
