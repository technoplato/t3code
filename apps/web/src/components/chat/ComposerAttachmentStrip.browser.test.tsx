import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import type { ComposerFileAttachment } from "../../composerDraftStore";
import { DraftId } from "../../composerDraftStore";
import { ComposerAttachButton, ComposerAttachmentFileList } from "./ComposerAttachmentStrip";

it("lays a right-to-left attached file name out right to left", async () => {
  const name = "تقرير المبيعات للربع الأول من السنة المالية الحالية.pdf";
  const file = {
    type: "file",
    id: "file-1",
    name,
    mimeType: "application/pdf",
    sizeBytes: 5,
    file: new File(["%PDF-"], name, { type: "application/pdf" }),
  } satisfies ComposerFileAttachment;
  await using screen = await render(
    <ComposerAttachmentFileList
      files={[file]}
      resolvedTheme="light"
      supportsAttachmentUploads={false}
      maxFileAttachmentBytes={null}
      fileStagingLimit={null}
      environmentId={EnvironmentId.make("environment")}
      attachmentDraftTarget={DraftId.make("draft")}
      canOperateThread
      onPreviewFile={() => {}}
      onRemoveFile={() => {}}
    />,
  );
  await expect.element(screen.getByText(name, { exact: true })).toHaveAttribute("dir", "rtl");
});

it("opens the unified Attach popover with Files, Folder, and Secret square tiles", async () => {
  const onOpenPicker = vi.fn();
  const onPickFolder = vi.fn();
  const onAddSecret = vi.fn();
  await using screen = await render(
    <ComposerAttachButton
      onOpenPicker={onOpenPicker}
      onPickFolder={onPickFolder}
      onAddSecret={onAddSecret}
    />,
  );
  await screen.getByTestId("composer-attach-trigger").click();
  await expect.element(page.getByTestId("composer-attach-popover")).toBeVisible();
  await expect.element(page.getByTestId("attach-tile-files")).toBeVisible();
  await expect.element(page.getByTestId("attach-tile-folder")).toBeVisible();
  await expect.element(page.getByTestId("attach-tile-secret")).toBeVisible();

  await page.getByTestId("attach-tile-secret").click();
  expect(onAddSecret).toHaveBeenCalledTimes(1);
});
