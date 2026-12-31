import {
  ANDROID_HEADER_SLOT_METRICS,
  partitionHeaderTrailingItems,
} from "@t3tools/client-runtime/header-layout";

import type { AppBarMenu } from "./AppBar.types";

export interface AndroidHeaderTrailingInput<
  Action extends {
    readonly visibilityPriority?: "high" | "default";
    readonly overflowOnly?: boolean;
  },
> {
  readonly actions: ReadonlyArray<Action>;
  readonly menus: ReadonlyArray<AppBarMenu>;
  readonly barWidth: number;
  readonly leadingCount: number;
  readonly reservedTrailingCount: number;
  readonly hasTitle: boolean;
  readonly fontScale?: number;
}

export function resolveAndroidHeaderTrailing<
  Action extends {
    readonly visibilityPriority?: "high" | "default";
    readonly overflowOnly?: boolean;
  },
>(input: AndroidHeaderTrailingInput<Action>) {
  return partitionHeaderTrailingItems({
    actions: input.actions,
    menus: input.menus,
    barWidth: input.barWidth,
    chromeOverheadWidth: ANDROID_HEADER_SLOT_METRICS.chromeOverheadWidth,
    leadingWidth: input.leadingCount * ANDROID_HEADER_SLOT_METRICS.leadingSlotWidth,
    minTitleWidth: ANDROID_HEADER_SLOT_METRICS.minTitleWidth,
    minPinnedTitleWidth: ANDROID_HEADER_SLOT_METRICS.minPinnedTitleWidth,
    trailingSlotWidth: ANDROID_HEADER_SLOT_METRICS.trailingSlotWidth,
    reservedTrailingCount: input.reservedTrailingCount,
    hasTitle: input.hasTitle,
    forceOverflowAll: false,
    ...(input.fontScale === undefined ? {} : { fontScale: input.fontScale }),
  });
}

export function splitAndroidHeaderActions<
  Action extends {
    readonly visibilityPriority?: "high" | "default";
    readonly overflowOnly?: boolean;
  },
>(actions: ReadonlyArray<Action>, wide: boolean) {
  const partitioned = resolveAndroidHeaderTrailing({
    actions,
    menus: [],
    barWidth: wide ? 640 : 360,
    leadingCount: 1,
    reservedTrailingCount: 0,
    hasTitle: true,
  });
  return {
    visibleActions: partitioned.visibleActions,
    overflowActions: partitioned.overflowActions,
  };
}
