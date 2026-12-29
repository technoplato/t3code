import { windowedIndices } from "@t3tools/client-runtime/sibling-files";
import { Platform } from "nitro-ui-core";
import type { StackNavigationProp } from "nitro-ui-navigation";
import type { View } from "nitro-ui-renderer/hybrids";

import type { DetailRoutes } from "../../routes.ts";
import { watchAssetUrlState } from "../../state/assets.ts";
import { presentImageViewer, updateImageViewer } from "../../ui/uikit.ts";

type ImagePreviewParams = DetailRoutes["ImagePreview"];

export interface OpenImagePreviewCallbacks {
  readonly onPageChange?: (index: number) => void;
  readonly onDismiss?: (finalIndex: number) => void;
}

let presentation = 0;

/**
 * Opens images full screen. iOS presents apps/mobile's native gallery, which grows out of
 * `sources[i]` (the thumbnail each page was tapped from, when known); Android pushes ImagePreview.
 */
export function openImagePreview(
  navigation: StackNavigationProp<DetailRoutes>,
  params: ImagePreviewParams,
  sources: ReadonlyArray<View | null | undefined> = [],
  callbacks?: OpenImagePreviewCallbacks,
): void {
  if (Platform.OS !== "ios") {
    navigation.push("ImagePreview", params);
    return;
  }
  const items =
    "items" in params
      ? params.items
      : "url" in params
        ? [{ title: params.title, url: params.url }]
        : [{ title: params.title, resource: params.resource }];
  if (items.length === 0) return;
  const selectedIndex = Math.max(
    0,
    Math.min(items.length - 1, "items" in params ? (params.initialIndex ?? 0) : 0),
  );
  const token = ++presentation;
  const stopsByIndex = new Map<number, () => void>();

  // Watch ONLY the ±2 sliding window around the active page so 100+ image galleries never mint all N URLs up front.
  const syncWatchWindow = (centerIndex: number) => {
    if (presentation !== token) return;
    const windowSet = new Set(windowedIndices(centerIndex, items.length, 2));
    for (const [index, stop] of stopsByIndex) {
      if (!windowSet.has(index)) {
        stop();
        stopsByIndex.delete(index);
      }
    }
    for (const index of windowSet) {
      if (stopsByIndex.has(index)) continue;
      const item = items[index];
      if (!item || !("resource" in item)) continue;
      stopsByIndex.set(
        index,
        watchAssetUrlState(params.environmentId, item.resource, (state) => {
          if (presentation !== token || state._tag === "Loading") return;
          // A cached URL can outlive its signature; the refresh after mount brings a live one.
          if (state._tag === "Success" && state.expiresAt <= Date.now()) return;
          updateImageViewer(index, state._tag === "Success" ? state.url : "");
        }),
      );
    }
  };

  presentImageViewer(
    items.map((item, index) => {
      const source = sources[index] ?? undefined;
      return {
        url: "url" in item ? item.url : "",
        title: item.title,
        ...(source === undefined ? {} : { source }),
      };
    }),
    selectedIndex,
    (finalIndex) => {
      for (const stop of stopsByIndex.values()) stop();
      stopsByIndex.clear();
      if (presentation === token) presentation++;
      const clamped = Math.max(0, Math.min(items.length - 1, Math.round(finalIndex)));
      callbacks?.onDismiss?.(clamped);
    },
    (nextIndex) => {
      const clamped = Math.max(0, Math.min(items.length - 1, Math.round(nextIndex)));
      syncWatchWindow(clamped);
      callbacks?.onPageChange?.(clamped);
    },
  );
  // Subscribed after presenting, so no update reaches the viewer this one replaces.
  syncWatchWindow(selectedIndex);
}
