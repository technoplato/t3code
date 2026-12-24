import {
  extractThreadArtifacts,
  type ThreadArtifactImageSource,
  type ThreadArtifactMessageInput,
  type ThreadArtifactPlanInput,
  type ThreadArtifactWorkImageInput,
  type ThreadImageArtifact,
} from "@t3tools/client-runtime/thread-artifacts";
import { turnItemOutputImages } from "@t3tools/client-runtime/work-log/item-detail";
import { workEntryViewedImagePath } from "@t3tools/client-runtime/work-log/presentation";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { resolveProtocolRelativeMediaUrl } from "../media/mediaContent";
import type { WorkLogEntry } from "../../session-logic";

function assetResourceKey(environmentId: EnvironmentId, resource: AssetResource): string {
  switch (resource._tag) {
    case "attachment":
      return `attachment:${environmentId}:${resource.attachmentId}`;
    case "media-file":
      return `media-file:${environmentId}:${resource.threadId}:${resource.path}`;
    case "tool-output-image":
      return `tool-output-image:${environmentId}:${resource.threadId}:${resource.itemId}:${resource.index}`;
    case "draft-workspace-file":
      return `draft-workspace-file:${environmentId}:${resource.cwd}:${resource.path}`;
    case "workspace-file":
      return `workspace-file:${environmentId}:${resource.threadId}:${resource.path}`;
    default:
      return `${resource._tag}:${environmentId}:${JSON.stringify(resource)}`;
  }
}

function expandedItemIdentityKeys(item: ExpandedImageItem): string[] {
  const keys: string[] = [];
  const asset = item.actionsSource?.asset;
  if (asset) {
    keys.push(assetResourceKey(asset.environmentId, asset.resource));
  }
  if (item.originalUrl) keys.push(`url:${item.originalUrl}`);
  if (item.src) keys.push(`url:${item.src}`);
  return keys;
}

export function threadImageArtifactToExpandedItem(
  artifact: ThreadImageArtifact,
  attachmentUrlById?: ReadonlyMap<string, string>,
): ExpandedImageItem {
  const source: ThreadArtifactImageSource = artifact.source;
  if (source._tag === "direct") {
    const src = resolveProtocolRelativeMediaUrl(source.uri) + source.srcFragment;
    return {
      src,
      name: artifact.title,
      mimeType: artifact.mimeType,
      ...(resolveExternalWebLinkHost(source.uri) !== null ? { originalUrl: source.uri } : {}),
      ...(source.srcFragment ? { srcFragment: source.srcFragment } : {}),
      actionsSource: {
        kind: "image",
        name: artifact.title,
        src,
      },
    };
  }

  if (source._tag === "attachment") {
    const cachedUrl = attachmentUrlById?.get(source.attachment.id) ?? null;
    return {
      src: cachedUrl,
      name: artifact.title,
      mimeType: artifact.mimeType,
      actionsSource: {
        kind: "image",
        name: artifact.title,
        src: cachedUrl,
        asset: {
          environmentId: source.environmentId,
          resource: source.resource,
        },
      },
    };
  }

  if (source._tag === "media-file") {
    return {
      src: null,
      name: artifact.title,
      mimeType: artifact.mimeType,
      ...(source.srcFragment ? { srcFragment: source.srcFragment } : {}),
      actionsSource: {
        kind: "image",
        name: artifact.title,
        src: null,
        asset: {
          environmentId: source.environmentId,
          resource: source.resource,
        },
      },
    };
  }

  return {
    src: null,
    name: artifact.title,
    mimeType: artifact.mimeType,
    actionsSource: {
      kind: "image",
      name: artifact.title,
      src: null,
      asset: {
        environmentId: source.environmentId,
        resource: source.resource,
      },
    },
  };
}

function extractWorkImagesFromTurnItems(input: {
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem> | undefined;
  readonly workEntries?: ReadonlyArray<WorkLogEntry> | undefined;
}): ReadonlyArray<ThreadArtifactWorkImageInput> {
  const results: ThreadArtifactWorkImageInput[] = [];
  for (const item of input.turnItems ?? []) {
    const outputImages = turnItemOutputImages(item);
    const viewedImagePath =
      item.type === "dynamic_tool" && typeof item.viewedImagePath === "string"
        ? item.viewedImagePath
        : null;
    if (outputImages.length > 0 || viewedImagePath) {
      results.push({
        id: item.id,
        createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
        ...(viewedImagePath ? { viewedImagePath } : {}),
        ...(outputImages.length > 0 ? { outputImages } : {}),
      });
    }
  }
  for (const entry of input.workEntries ?? []) {
    const viewedImagePath = workEntryViewedImagePath(entry);
    if (viewedImagePath) {
      results.push({
        id: entry.id,
        createdAt: entry.createdAt,
        viewedImagePath,
      });
    }
  }
  return results;
}

export function buildThreadArtifactsAndGallery(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly messages: ReadonlyArray<ThreadArtifactMessageInput>;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem> | undefined;
  readonly workEntries?: ReadonlyArray<WorkLogEntry> | undefined;
  readonly plans?: ReadonlyArray<ThreadArtifactPlanInput> | undefined;
  readonly attachmentUrlById?: ReadonlyMap<string, string> | undefined;
}) {
  const artifacts = extractThreadArtifacts({
    environmentId: input.environmentId,
    threadId: input.threadId,
    workspaceRoot: input.workspaceRoot,
    messages: input.messages,
    workImages: extractWorkImagesFromTurnItems({
      turnItems: input.turnItems,
      workEntries: input.workEntries,
    }),
    plans: input.plans,
  });
  const imageArtifacts = artifacts.filter(
    (artifact): artifact is ThreadImageArtifact => artifact.kind === "image",
  );
  const expandedImages = imageArtifacts.map((artifact) =>
    threadImageArtifactToExpandedItem(artifact, input.attachmentUrlById),
  );
  return { artifacts, imageArtifacts, expandedImages };
}

/**
 * Widens an image preview clicked anywhere in the thread so Left/Right arrows and swipe
 * step across every image in the entire chat, while preserving the clicked item's exact
 * metadata (such as snapshot details or already-resolved blob URLs) at its natural slot.
 */
export function widenExpandedImagePreviewToThread(
  preview: ExpandedImagePreview,
  threadImages: ReadonlyArray<ExpandedImageItem>,
): ExpandedImagePreview {
  const selected = preview.images[preview.index];
  if (!selected || selected.type === "video" || threadImages.length === 0) {
    return preview;
  }

  const merged: ExpandedImageItem[] = [];
  const seenKeys = new Set<string>();
  let matchedIndex = -1;
  const selectedKeys = new Set(expandedItemIdentityKeys(selected));

  const matchesSelected = (candidate: ExpandedImageItem): boolean => {
    for (const key of expandedItemIdentityKeys(candidate)) {
      if (selectedKeys.has(key)) return true;
    }
    return false;
  };

  const addItem = (candidate: ExpandedImageItem, isSelected: boolean) => {
    const keys = expandedItemIdentityKeys(candidate);
    if (!isSelected && keys.some((key) => seenKeys.has(key))) {
      return;
    }
    for (const key of keys) seenKeys.add(key);
    if (isSelected) {
      matchedIndex = merged.length;
      merged.push(selected);
    } else {
      merged.push(candidate);
    }
  };

  for (const candidate of threadImages) {
    if (matchedIndex < 0 && matchesSelected(candidate)) {
      addItem(selected, true);
    } else {
      addItem(candidate, false);
    }
  }

  // Keep any extra images from the clicked preview (e.g., Mermaid SVG or ad-hoc tool output).
  for (const extra of preview.images) {
    if (extra.type === "video") continue;
    if (extra === selected) {
      if (matchedIndex < 0) addItem(selected, true);
      continue;
    }
    addItem(extra, false);
  }

  if (matchedIndex < 0) {
    return preview;
  }
  return { images: merged, index: matchedIndex };
}
