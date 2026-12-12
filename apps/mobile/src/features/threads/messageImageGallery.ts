import { extractInlinePreviewLinks } from "@t3tools/client-runtime/thread-artifacts";
import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import { workEntryViewedImagePath } from "@t3tools/client-runtime/work-log/presentation";
import type { ChatAttachment, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { imageMimeType } from "@t3tools/shared/image";
import type { FilePreviewItem } from "../../components/ui/FilePreviewModal.types";
import { composerImageGallery } from "../../lib/composerImageGallery";
import { filePreviewKey } from "../../lib/filePreviewGallery";
import { markdownImageSources } from "../../lib/markdownImageSources";
import { resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import type { QueuedThreadMessage } from "../../state/thread-outbox";
import type { ThreadFeedEntry } from "../../lib/threadActivity";

export function messageImageGallery(
  message: { readonly text: string; readonly attachments?: readonly ChatAttachment[] },
  context: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
    workspaceRoot: string | null | undefined;
  },
): FilePreviewItem[] {
  const images: FilePreviewItem[] = [];
  for (const attachment of message.attachments ?? []) {
    if (attachment.type !== "image" && imageMimeType(attachment) === null) continue;
    images.push({
      kind: "image",
      name: attachment.name,
      environmentId: context.environmentId,
      resource: {
        _tag: "attachment",
        attachmentId: attachment.id,
        fileName: attachment.name,
        mimeType: attachment.mimeType,
      },
    });
  }
  for (const href of markdownImageSources(message.text)) {
    const preview = resolveMarkdownMediaPreview(href, { ...context, imageEmbed: true });
    if (preview?.kind === "image") images.push(preview.source);
  }
  for (const link of extractInlinePreviewLinks(message.text, {
    environmentId: context.environmentId,
    threadId: context.threadId,
    workspaceRoot: context.workspaceRoot,
  })) {
    if (link.kind !== "image") continue;
    const preview = resolveMarkdownMediaPreview(link.href, { ...context, imageEmbed: false });
    if (preview?.kind === "image") images.push(preview.source);
  }
  return images;
}

/**
 * Builds one chronologically ordered, deduplicated image gallery spanning the entire thread feed
 * (message attachments, inline markdown images, pending draft attachments, and work-log images)
 * so opening any image lets the user swipe left/right across the whole chat.
 */
export function threadFeedImageGallery(
  feed: ReadonlyArray<ThreadFeedEntry>,
  context: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly workspaceRoot: string | null | undefined;
    readonly queuedMessages?: ReadonlyArray<QueuedThreadMessage> | undefined;
    readonly extraGallery?: readonly FilePreviewItem[] | undefined;
  },
): FilePreviewItem[] {
  const seen = new Set<string>();
  const images: FilePreviewItem[] = [];
  const pushUnique = (item: FilePreviewItem) => {
    if (item.kind !== "image") return;
    const key = filePreviewKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    images.push(item);
  };

  for (const entry of feed) {
    if (entry.type === "message") {
      for (const item of messageImageGallery(entry.message, context)) {
        pushUnique(item);
      }
    } else if (entry.type === "viewed-images") {
      for (const path of entry.paths) {
        const preview = resolveMarkdownMediaPreview(path, { ...context, imageEmbed: true });
        if (preview?.kind === "image") pushUnique(preview.source);
      }
    } else if (entry.type === "activity-group") {
      for (const activity of entry.activities) {
        const viewedPath = workEntryViewedImagePath(activity.workEntry);
        if (viewedPath) {
          const preview = resolveMarkdownMediaPreview(viewedPath, { ...context, imageEmbed: true });
          if (preview?.kind === "image") pushUnique(preview.source);
        }
        for (const resource of turnItemOutputImages(activity.projectedItem.item)) {
          pushUnique({
            kind: "image",
            environmentId: context.environmentId,
            resource,
          });
        }
      }
    }
  }

  for (const queued of context.queuedMessages ?? []) {
    for (const item of composerImageGallery(queued.attachments, context.environmentId)) {
      pushUnique(item);
    }
  }

  for (const extra of context.extraGallery ?? []) {
    pushUnique(extra);
  }

  return images;
}
