import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { FileBackedComposerAttachment } from "../../lib/composerImages";
import type { AttachPreviewFile, MediaActionsSource } from "../../lib/mediaActionsSource";

interface FilePreviewMetadata {
  readonly kind: "image" | "pdf" | "document";
  readonly mimeType?: string;
  readonly name?: string;
  readonly sourceIdentifier?: string;
  readonly srcFragment?: string;
  readonly actionsSource?: MediaActionsSource;
  /** Deterministic cache key (independent of ephemeral signed URL tokens) when already known. */
  readonly cacheKey?: string;
  /** Server fileRevision when already known from a prior asset mint (e.g. inline thumbnail rail). */
  readonly fileRevision?: string;
  /** Fresh signed URL already minted by the caller so cached PDFs can open in ~0 ms. */
  readonly resolvedUri?: string;
  /** Optional async target resolution run inside FilePreviewSession while 0 ms loading UI shows. */
  readonly resolveTarget?: (signal: AbortSignal) => Promise<FilePreviewItem | null>;
  /** A web link named like a file; a page or HTTP error in its place opens in the browser instead. */
  readonly webLink?: boolean;
}

export type FilePreviewItem = FilePreviewMetadata &
  (
    | { readonly uri: string }
    | { readonly attachment: FileBackedComposerAttachment }
    | { readonly environmentId: EnvironmentId; readonly resource: AssetResource }
  );

export type FilePreviewSource = FilePreviewItem & {
  readonly gallery?: readonly FilePreviewItem[];
};

export interface ResolvedFilePreviewDocument extends FilePreviewMetadata {
  readonly kind: "pdf" | "document";
  /** May be undefined for PDFs while metadata or signed URL mint is still resolving (0 ms UI). */
  readonly uri?: string;
  readonly resolutionPhase?: "resolving" | "ready" | "error";
  readonly resolutionError?: string;
  readonly onRetryResolution?: () => void;
}

/** `uri` is absent while it resolves; `failed` marks one that never will. */
export interface FilePreviewImage extends FilePreviewMetadata {
  readonly uri?: string;
  readonly failed?: boolean;
}

/** Opens before every URL resolves; images keep their slot as URLs arrive. */
export interface FilePreviewImages {
  readonly kind: "image";
  readonly images: readonly FilePreviewImage[];
  readonly selectedIndex: number;
}

export type ResolvedFilePreviewSource = ResolvedFilePreviewDocument | FilePreviewImages;

export interface FilePreviewModalProps {
  readonly source: FilePreviewSource | null;
  readonly onRequestClose: (finalIndex?: number) => void;
  readonly onPageChange?: (index: number) => void;
  readonly onOpenError?: (error: unknown) => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}

/** A platform's viewer for one presentation, once FilePreviewSession has resolved it. */
export interface FilePreviewViewerProps {
  readonly source: ResolvedFilePreviewSource;
  readonly onRequestClose: (finalIndex?: number) => void;
  readonly onPageChange?: (index: number) => void;
  readonly onOpenError?: (error: unknown) => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
  /** Called once the viewer hands its file to a native presentation, with a check for its close. */
  readonly onPresent?: (isFinished: () => boolean) => void;
}
