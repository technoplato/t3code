import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  ACTIONS_TILE,
  CAMERA_TILE,
  SECRET_TILE,
  assembleSelectedImages,
  attachmentAddLabel,
  attachmentAddingLabel,
  attachmentDeniedNote,
  attachmentFailedNotice,
  attachmentFullNotice,
  beginExternal,
  buildDesktopAttachTiles,
  buildPhotoSheetTiles,
  buildSourceSheetLayout,
  composerAttachmentButtonDisabled,
  endExternal,
  enterFullCamera,
  exitFullCamera,
  flipFacing,
  gridForWidth,
  gridRowCount,
  initialGridFrame,
  initialSheetMode,
  isCameraLive,
  keepAvailable,
  limitedAccessCardCopy,
  mergeFeedPhotos,
  photoAccessActions,
  photoAccessOf,
  selectCapturedPhoto,
  selectedIn,
  selectionLimit,
  shouldOpenAttachmentDirectly,
  shouldShowLimitedAccessCard,
  showsRecents,
  toggleSelection,
  withSelected,
} from "./attachmentPicker.ts";

describe("attachmentPicker", () => {
  it("models photo access transitions and actions", () => {
    expect(photoAccessOf("all")).toEqual({ kind: "full" });
    expect(photoAccessOf("limited")).toEqual({ kind: "limited" });
    expect(photoAccessOf("denied")).toEqual({ kind: "none", reason: "denied" });
    expect(photoAccessOf("restricted")).toEqual({ kind: "none", reason: "restricted" });
    expect(photoAccessOf("unavailable")).toEqual({ kind: "none", reason: "systemOnly" });
    expect(photoAccessOf("undetermined")).toBeNull();

    expect(showsRecents(photoAccessOf("all"))).toBe(true);
    expect(showsRecents(photoAccessOf("limited"))).toBe(true);
    expect(showsRecents(photoAccessOf("denied"))).toBe(false);
    expect(showsRecents(null)).toBe(false);

    expect(photoAccessActions(photoAccessOf("all"))).toEqual(["library"]);
    expect(photoAccessActions(photoAccessOf("limited"))).toEqual(["library", "manage"]);
    expect(photoAccessActions(photoAccessOf("denied"))).toEqual(["library", "settings"]);
    expect(photoAccessActions(photoAccessOf("restricted"))).toEqual(["library"]);
  });

  it("enforces SheetMode invariants across camera and external handoffs", () => {
    let mode = initialSheetMode();
    expect(isCameraLive(mode)).toBe(true);
    mode = withSelected(mode, ["p1", "p2"]);
    expect(selectedIn(mode)).toEqual(["p1", "p2"]);

    mode = enterFullCamera(mode, "back");
    expect(mode).toEqual({ kind: "fullCamera", facing: "back", selected: ["p1", "p2"] });
    expect(isCameraLive(mode)).toBe(true);

    mode = flipFacing(mode);
    expect(mode).toEqual({ kind: "fullCamera", facing: "front", selected: ["p1", "p2"] });

    mode = exitFullCamera(mode);
    expect(mode).toEqual({ kind: "grid", selected: ["p1", "p2"] });

    const external = beginExternal(mode, "secret");
    expect(external).toEqual({ kind: "external", source: "secret", selected: ["p1", "p2"] });
    expect(isCameraLive(external)).toBe(false);
    expect(selectedIn(external)).toEqual(["p1", "p2"]);
    // Second external handoff while already external is ignored.
    expect(beginExternal(external, "files")).toBe(external);

    const restored = endExternal(external);
    expect(restored).toEqual({ kind: "grid", selected: ["p1", "p2"] });
    expect(isCameraLive(restored)).toBe(true);
  });

  it("builds Row 1 tiles with Camera, Actions, and conditional Secret ahead of recent photos", () => {
    const photos = [
      { id: "p1", createdAt: 100, isScreenshot: false },
      { id: "p2", createdAt: 90, isScreenshot: true },
    ];
    expect(
      buildPhotoSheetTiles(photos, {
        showActionsTile: true,
        showSecretTile: true,
      }),
    ).toEqual([CAMERA_TILE, ACTIONS_TILE, SECRET_TILE, ...photos]);

    expect(
      buildPhotoSheetTiles(photos, {
        showActionsTile: true,
        showSecretTile: false,
      }),
    ).toEqual([CAMERA_TILE, ACTIONS_TILE, ...photos]);

    expect(
      buildPhotoSheetTiles(photos, {
        showActionsTile: false,
        showSecretTile: false,
      }),
    ).toEqual([CAMERA_TILE, ...photos]);
  });

  it("builds Android source sheet and desktop attach tile layouts from capabilities", () => {
    expect(
      buildSourceSheetLayout({
        showActionsTile: true,
        showSecretTile: true,
      }),
    ).toEqual({
      rowTiles: ["camera", "actions", "photos"],
      showSecretRow: true,
    });

    expect(
      buildDesktopAttachTiles({
        supportsFiles: true,
        supportsFolder: true,
        supportsSecret: true,
        supportsCamera: true,
      }),
    ).toEqual(["files", "folder", "secret", "camera"]);

    expect(
      buildDesktopAttachTiles({
        supportsFiles: true,
        supportsFolder: false,
        supportsSecret: false,
        supportsCamera: false,
      }),
    ).toEqual(["files"]);
  });

  it("opens directly when the sheet host is available and keeps + enabled for queuing", () => {
    expect(
      shouldOpenAttachmentDirectly({ attachmentSheetAvailable: true, hasAnySource: true }),
    ).toBe(true);
    expect(
      shouldOpenAttachmentDirectly({ attachmentSheetAvailable: false, hasAnySource: true }),
    ).toBe(false);
    expect(
      composerAttachmentButtonDisabled({
        disabled: false,
        submitting: true,
        allowQueueWhileSubmitting: true,
      }),
    ).toBe(false);
    expect(
      composerAttachmentButtonDisabled({
        disabled: false,
        submitting: true,
        allowQueueWhileSubmitting: false,
      }),
    ).toBe(true);
  });

  it("orders multi-selection and merges captured photos ahead of recents", () => {
    expect(selectionLimit({ multiple: false, maxFiles: 8 })).toBe(1);
    expect(selectionLimit({ multiple: true, maxFiles: 8 })).toBe(8);
    expect(selectionLimit({ multiple: true })).toBe(10);

    let sel: readonly string[] = [];
    sel = toggleSelection(sel, "a", 2);
    sel = toggleSelection(sel, "b", 2);
    expect(sel).toEqual(["a", "b"]);
    // At cap: returns identical reference.
    expect(toggleSelection(sel, "c", 2)).toBe(sel);
    // Deselecting shifts remaining items.
    sel = toggleSelection(sel, "a", 2);
    expect(sel).toEqual(["b"]);
    // Keep available preserves reference when all exist.
    expect(keepAvailable(sel, new Set(["b", "c"]))).toBe(sel);
    expect(keepAvailable(sel, new Set(["c"]))).toEqual([]);

    const merged = mergeFeedPhotos(
      [
        {
          id: "cap:1",
          createdAt: 200,
          image: { uri: "file:///tmp/1.jpg", name: "1.jpg", type: "image/jpeg", size: 10 },
          capturing: false,
          assetId: "asset-1",
        },
      ],
      [
        { id: "asset-1", createdAt: 200, isScreenshot: false },
        { id: "asset-2", createdAt: 150, isScreenshot: true },
      ],
    );
    expect(merged.map((item) => item.id)).toEqual(["cap:1", "asset-2"]);
    expect(selectCapturedPhoto(["asset-2"], "cap:1", 2)).toEqual(["asset-2", "cap:1"]);

    const resolved = new Map([["cap:1", { name: "1.jpg" }]]);
    expect(assembleSelectedImages(["cap:1", "missing"], resolved)).toEqual({
      images: [{ name: "1.jpg" }],
      failed: ["missing"],
    });
  });

  it("computes grid dimensions and limited-access privacy card threshold", () => {
    expect(initialGridFrame(390, 66, { left: 84, right: 0 })).toEqual({ top: 66, width: 306 });
    expect(gridForWidth(390)).toEqual({ columns: 3, side: (390 - 4) / 3 });
    expect(gridForWidth(700).columns).toBeGreaterThanOrEqual(6);
    expect(gridRowCount(6, 3)).toBe(2);
    expect(gridRowCount(7, 3)).toBe(3);

    expect(
      shouldShowLimitedAccessCard({
        hasManageAction: true,
        tileCount: 6,
        columns: 3,
        photosLoaded: true,
      }),
    ).toBe(true);
    expect(
      shouldShowLimitedAccessCard({
        hasManageAction: true,
        tileCount: 7,
        columns: 3,
        photosLoaded: true,
      }),
    ).toBe(false);
    expect(
      shouldShowLimitedAccessCard({
        hasManageAction: true,
        tileCount: 4,
        columns: 3,
        photosLoaded: false,
      }),
    ).toBe(false);
  });

  it("formats T3-branded copy cleanly", () => {
    expect(attachmentAddLabel(1, 0, mSource)).toBe("Add 1 Photo");
    expect(attachmentAddLabel(3, 0, mSource)).toBe("Add 3 Photos");
    expect(attachmentAddLabel(1, 1, mSource)).toBe("Add 2 Items");
    expect(attachmentAddingLabel(null, mSource)).toBe("Adding…");
    expect(attachmentAddingLabel(0.42, mSource)).toBe("Downloading from iCloud, 42%");
    expect(attachmentFullNotice(8, mSource)).toBe("You can add up to 8 photos at a time.");
    expect(attachmentFailedNotice(1, 2, mSource)).toContain("One photo couldn’t be loaded.");
    expect(attachmentDeniedNote({ canScan: true, allowFiles: true }, mSource)).toContain(
      "T3 Code can’t see your photos.",
    );
    expect(limitedAccessCardCopy({ hasLibrary: true }, mSource).title).toBe(
      "Only share what T3 Code needs",
    );
  });
});
