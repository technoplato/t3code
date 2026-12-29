import { formatBrowserDownloadUrl } from "@t3tools/client-runtime/media-actions";
import {
  COMPOSER_MENTION_DRAG_TYPE,
  composerMentionFromTreePath,
} from "~/components/chat/composerMentionDrag";
import { toAbsoluteDragHttpUrl } from "~/useNativeFileDrag";

interface FileTreeDragTransfer {
  effectAllowed?: string;
  setData(format: string, data: string): void;
}

export interface FileTreePointerEvent {
  readonly button?: number;
  composedPath(): ReadonlyArray<unknown>;
}

export interface FileTreeDragStartEvent {
  readonly dataTransfer: FileTreeDragTransfer | null;
  composedPath(): ReadonlyArray<unknown>;
}

interface WarmTreeDownloadEntry {
  readonly promise: Promise<string | null>;
  resolvedUrl: string | null;
  expiresAt: number;
}

const TREE_WARM_URL_TTL_MS = 45_000;
const MAX_TREE_WARM_URLS = 64;

export interface FileTreeWarmDownloadCache {
  warm(treePath: string, resolveUrl: () => Promise<string | null>): Promise<string | null>;
  read(treePath: string): string | null;
  clear(): void;
}

export function createFileTreeWarmDownloadCache(): FileTreeWarmDownloadCache {
  const entries = new Map<string, WarmTreeDownloadEntry>();

  const prune = (now: number) => {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) {
        entries.delete(key);
      }
    }
    while (entries.size > MAX_TREE_WARM_URLS) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    warm(treePath, resolveUrl) {
      const now = Date.now();
      const existing = entries.get(treePath);
      if (existing && existing.expiresAt > now) {
        return existing.promise;
      }
      let entryRef: WarmTreeDownloadEntry | null = null;
      const promise = resolveUrl()
        .then((raw) => {
          const url = toAbsoluteDragHttpUrl(raw);
          if (url && entryRef) {
            entryRef.resolvedUrl = url;
            entryRef.expiresAt = Date.now() + TREE_WARM_URL_TTL_MS;
          } else {
            entries.delete(treePath);
          }
          return url;
        })
        .catch(() => {
          entries.delete(treePath);
          return null;
        });
      const entry: WarmTreeDownloadEntry = {
        promise,
        resolvedUrl: null,
        expiresAt: now + TREE_WARM_URL_TTL_MS,
      };
      entryRef = entry;
      entries.set(treePath, entry);
      prune(now);
      return promise;
    },
    read(treePath) {
      const entry = entries.get(treePath);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        entries.delete(treePath);
        return null;
      }
      return entry.resolvedUrl;
    },
    clear() {
      entries.clear();
    },
  };
}

export interface FileTreeDragMentionHost {
  /** The path a dragged row mentions; defaults to the tree path itself. */
  mentionPath?(treePath: string): string;
  /** Optional workspace scope key so cached URLs never cross environments or roots. */
  cacheScope?: string | undefined;
  /** Optional warm cache + resolver so single-file drags also populate HTML5 `DownloadURL`. */
  downloadCache?: FileTreeWarmDownloadCache | undefined;
  resolveDownloadUrl?: ((filePath: string) => Promise<string | null>) | undefined;
}

export interface FileTreeDragMentionController {
  isDragInProgress(): boolean;
  handleSelectionChange(selectedPaths: ReadonlyArray<string>): void;
  handlePointerDown(event: FileTreePointerEvent): void;
  handleDragStart(event: FileTreeDragStartEvent): void;
  handleDragStartBubble(event: FileTreeDragStartEvent): void;
  handleDragEnd(deselect: (treePath: string) => void): void;
}

const itemPathOf = (node: unknown): string | null => {
  if (typeof node !== "object" || node === null) {
    return null;
  }
  const element = node as { getAttribute?: (name: string) => string | null };
  return typeof element.getAttribute === "function" ? element.getAttribute("data-item-path") : null;
};

function findTreeItemPath(pathNodes: ReadonlyArray<unknown>): string | null {
  for (const node of pathNodes) {
    const itemPath = itemPathOf(node);
    if (itemPath !== null) {
      return itemPath;
    }
  }
  return null;
}

export function createFileTreeDragMentionController(
  host: FileTreeDragMentionHost,
): FileTreeDragMentionController {
  let selection: ReadonlyArray<string> = [];
  let draggedPaths: ReadonlyArray<string> = [];
  let hasExternalDownloadPayload = false;
  const scopedKey = (treePath: string) => `${host.cacheScope ?? ""}\u0000${treePath}`;
  return {
    isDragInProgress: () => draggedPaths.length > 0,
    handleSelectionChange(selectedPaths) {
      selection = selectedPaths;
    },
    handlePointerDown(event) {
      if (event.button !== undefined && event.button !== 0) {
        return;
      }
      if (!host.downloadCache || !host.resolveDownloadUrl) {
        return;
      }
      const itemPath = findTreeItemPath(event.composedPath());
      if (itemPath === null || itemPath.endsWith("/")) {
        return;
      }
      const candidateSet = selection.includes(itemPath) ? selection : [itemPath];
      if (candidateSet.length !== 1 || candidateSet[0]?.endsWith("/")) {
        return;
      }
      const resolveUrl = host.resolveDownloadUrl;
      void host.downloadCache.warm(scopedKey(itemPath), () => resolveUrl(itemPath));
    },
    handleDragStart(event) {
      hasExternalDownloadPayload = false;
      if (event.dataTransfer === null) {
        return;
      }
      // Require a tree-row origin; text/plain fallback would misclassify selected panel text as a mention.
      const itemPath = findTreeItemPath(event.composedPath());
      if (itemPath === null) {
        return;
      }
      const dragged = selection.includes(itemPath) ? selection : [itemPath];
      const mentions = dragged
        .map((path) => {
          const treePath = path.replace(/\/+$/, "");
          return composerMentionFromTreePath(
            treePath && host.mentionPath ? host.mentionPath(treePath) : path,
          );
        })
        .filter((mention): mention is string => mention !== null);
      if (mentions.length === 0) {
        return;
      }
      draggedPaths = dragged;
      event.dataTransfer.setData(COMPOSER_MENTION_DRAG_TYPE, mentions.join(" "));

      // When dragging a single non-directory file whose signed asset URL is warm, attach HTML5
      // DownloadURL + text/uri-list so external OS drops materialize the file while internal
      // T3 composer drops continue claiming COMPOSER_MENTION_DRAG_TYPE unchanged.
      const singlePath = dragged.length === 1 ? dragged[0] : undefined;
      if (singlePath && !singlePath.endsWith("/") && host.downloadCache) {
        const key = scopedKey(singlePath);
        const warmUrl = host.downloadCache.read(key);
        if (warmUrl) {
          const payload = formatBrowserDownloadUrl({
            url: warmUrl,
            path: singlePath,
          });
          if (payload) {
            event.dataTransfer.setData("DownloadURL", payload.downloadUrl);
            event.dataTransfer.setData("text/uri-list", payload.url);
            hasExternalDownloadPayload = true;
          }
        } else if (host.resolveDownloadUrl) {
          const resolveUrl = host.resolveDownloadUrl;
          void host.downloadCache.warm(key, () => resolveUrl(singlePath));
        }
      }
    },
    handleDragStartBubble(event) {
      // @pierre/trees sets effectAllowed = "move" during row dragstart; upgrade to "copyMove"
      // so ChatComposer's dropEffect = "move" AND external Finder/Desktop "copy" drops both work.
      if (hasExternalDownloadPayload && event.dataTransfer) {
        event.dataTransfer.effectAllowed = "copyMove";
      }
    },
    handleDragEnd(deselect) {
      hasExternalDownloadPayload = false;
      if (draggedPaths.length === 0) {
        return;
      }
      for (const path of draggedPaths) {
        deselect(path);
      }
      draggedPaths = [];
    },
  };
}
