import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/DraggableMediaView";

/**
 * Wraps media, file cards, or file rows with iOS `UIDragInteraction` (co-locating onto an
 * ancestor `UIContextMenuInteraction` host when present) for direct Split View / Stage Manager
 * drag-and-drop. Pass-through container on Android.
 */
@iOS({ language: "swift", implementation: { className: "HybridDraggableMediaView" } })
@Android({ language: "kotlin", implementation: { className: "HybridDraggableMediaView" } })
export declare class DraggableMediaView extends View {
  public constructor();
  url: string;
  resolverId: string;
  dragTarget: string;
  fileName: string;
  mimeType: string;
  dragEnabled: boolean;
  dragCornerRadius: number;
}
