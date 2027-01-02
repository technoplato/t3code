import { act, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { SOURCE_CONTROL_MEDIA_ASSET } from "@t3tools/contracts/assets";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { downloadAttachmentForPreview } from "../../lib/attachmentDownload";
import type { downloadAndShareAttachment } from "../../lib/attachmentDownload";
import type { useMediaActions } from "../../state/mediaActions";

const harness = vi.hoisted(() => ({
  refreshAssetUrl:
    vi.fn<(environmentId: string, resource: { url: string }) => Promise<string | null>>(),
  refreshAssetUrlWithMetadata:
    vi.fn<
      (
        environmentId: string,
        resource: unknown,
      ) => Promise<{ readonly url: string; readonly fileRevision?: string } | null>
    >(),
  alert: vi.fn(),
  share: vi.fn<typeof downloadAndShareAttachment>(),
  download: vi.fn<typeof downloadAttachmentForPreview>(),
  nativeControls: {
    presentFile: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
    downloadFile: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    releaseDownloadedFile: vi
      .fn<(...args: unknown[]) => Promise<void>>()
      .mockResolvedValue(undefined),
    cancelFileDownload: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
    isPdfCached: vi.fn<(cacheKey: string) => boolean>().mockReturnValue(false),
    presentFiles: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
    updateFile: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
    dismissFile: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
    isFilePreviewFinished: vi.fn<() => boolean>().mockReturnValue(false),
    addListener: vi.fn().mockReturnValue({ remove: vi.fn() }),
  },
  previews: [] as unknown[],
  mounts: 0,
  presentationFinished: false,
}));

vi.mock("../../state/assets", () => ({
  refreshAssetUrl: harness.refreshAssetUrl,
  refreshAssetUrlWithMetadata: (...args: [string, unknown]) =>
    harness.refreshAssetUrlWithMetadata.getMockImplementation()
      ? harness.refreshAssetUrlWithMetadata(...args)
      : harness
          .refreshAssetUrl(args[0], args[1] as { url: string })
          .then((url) => (url ? { url } : null)),
  useRefreshAssetUrl: (environmentId: string, resource: { url: string }) => () =>
    harness.refreshAssetUrl(environmentId, resource),
}));
vi.mock("../../lib/localAttachmentPreview", () => ({ loadLocalAttachmentPreview: vi.fn() }));
vi.mock("../../lib/attachmentDownload", () => ({
  downloadAndShareAttachment: harness.share,
  downloadAttachmentForPreview: harness.download,
  nativeViewerErrorMessage: () => "The file could not be opened.",
  shareLocalAttachment: vi.fn(),
}));
vi.mock("../../lib/previewPresentation", () => ({ usePreviewPresentation: () => {} }));
vi.mock("./Dialog", () => ({ alert: harness.alert }));
vi.mock("./Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("./SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("./AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./Progress", () => ({
  Progress: ({ value, label }: { value?: number; label?: string }) => (
    <div role="progressbar" aria-label={label} data-progress={value ?? "indeterminate"} />
  ),
}));
vi.mock("../PdfPreview", () => import("../PdfPreview.android"));
vi.mock("../../features/files/FilePasswordPrompt", () => ({ FilePasswordPrompt: () => null }));
vi.mock("../../features/files/FilePreviewFeedback", () => ({
  FilePreviewLoading: ({ message }: { message: string }) => <p>{message}</p>,
  FilePreviewNotice: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock("./ControlPill", () => ({
  ControlPill: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("react-native-pdf-jsi", () => ({
  default: () => <p>Project manual</p>,
}));
vi.mock("expo-file-system", () => ({
  File: class {
    open() {
      return { readBytes: () => new TextEncoder().encode("%PDF-"), close: () => {} };
    }
  },
  FileMode: { ReadOnly: "r" },
}));
vi.mock("../MediaPreviewHeader", () => ({
  MediaPreviewHeader: ({ media }: { media: ReturnType<typeof useMediaActions> }) =>
    media.actions
      .filter(({ id }) => id === "save" || id === "save-to-library")
      .map(({ id, disabled, run, title }) => (
        <button
          key={id}
          data-action={id === "save" ? "share" : id}
          disabled={disabled}
          onClick={run}
        >
          {title}
        </button>
      )),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: (environmentId: string) => environmentId },
}));
const grant = { authenticated: true, scopes: [AuthFilesystemReadScope] };
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: grant, error: null }),
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: () => AsyncResult.success(grant) },
}));
vi.mock("expo", () => ({ requireNativeModule: () => harness.nativeControls }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-haptics", () => ({ notificationAsync: vi.fn() }));
vi.mock("react-native", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Platform: { OS: "android", Version: 35 },
  View: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("react-native-image-viewing", () => ({
  default: function ImageViewing(props: {
    images: readonly { uri?: string }[];
    imageIndex: number;
    onImageIndexChange?: (index: number) => void;
    onRequestClose?: () => void;
    HeaderComponent?: ComponentType<{ imageIndex: number }>;
  }) {
    useState(() => harness.mounts++);
    harness.previews.push({
      kind: "image",
      images: props.images,
      selectedIndex: props.imageIndex,
    });
    const [index, setIndex] = useState(props.imageIndex);
    const Header = props.HeaderComponent;
    return (
      <>
        {Header ? <Header imageIndex={index} /> : null}
        {props.images.map(({ uri }, imageIndex) => (
          <button
            key={uri ?? `pending:${imageIndex}`}
            data-page={imageIndex}
            onClick={() => {
              setIndex(imageIndex);
              props.onImageIndexChange?.(imageIndex);
            }}
          />
        ))}
        <button data-close onClick={() => props.onRequestClose?.()} />
      </>
    );
  },
}));

import { FilePreviewModal as AndroidFilePreviewModal } from "./FilePreviewModal.android";
import { FilePreviewModal as IosFilePreviewModal } from "./FilePreviewModal";
import type { FilePreviewItem, FilePreviewViewerProps } from "./FilePreviewModal.types";
import { FilePreviewSession } from "./FilePreviewSession";

function Viewer(props: FilePreviewViewerProps) {
  useState(() => harness.mounts++);
  harness.previews.push(props.source);
  const { onPresent } = props;
  // Stands in for the native presentation starting.
  useEffect(() => onPresent?.(() => harness.presentationFinished), [onPresent]);
  if (props.source.kind !== "image") return null;
  return (
    <>
      {props.source.images.map((item, index) => (
        <button
          key={item.sourceIdentifier ?? item.uri ?? item.name}
          data-viewer-page={index}
          onClick={() => props.onPageChange?.(index)}
        />
      ))}
      <button data-viewer-close onClick={() => props.onRequestClose()} />
    </>
  );
}

const environmentId = EnvironmentId.make("environment");
const image = (url: string): FilePreviewItem => ({
  kind: "image",
  environmentId,
  resource: { _tag: SOURCE_CONTROL_MEDIA_ASSET, cwd: "/repo", url },
});

async function openGallery(
  selected: FilePreviewItem,
  gallery: readonly FilePreviewItem[],
  progressiveGallery: boolean,
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.previews.length = 0;
  harness.mounts = 0;
  harness.alert.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const onRequestClose = vi.fn();
  const source = { ...selected, gallery };
  await act(async () =>
    root.render(
      progressiveGallery ? (
        <FilePreviewSession
          source={source}
          onRequestClose={onRequestClose}
          progressiveGallery
          Viewer={Viewer}
        />
      ) : (
        <AndroidFilePreviewModal source={source} onRequestClose={onRequestClose} />
      ),
    ),
  );
  return {
    container,
    onRequestClose,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it.each([true, false])(
  "keeps the gallery stable while a sibling is still resolving (progressive: %s)",
  async (progressiveGallery) => {
    const slow = Promise.withResolvers<string>();
    harness.refreshAssetUrl.mockImplementation(async (_environmentId, resource) =>
      resource.url.endsWith("slow.png") ? slow.promise : "https://signed.test/a.png",
    );
    const selected = image("https://github.com/a.png");
    await using _preview = await openGallery(
      selected,
      [image("https://github.com/slow.png"), selected],
      progressiveGallery,
    );

    // Both iOS and Android open progressively without blocking on unresolved siblings.
    expect(harness.previews.at(-1)).toMatchObject({
      kind: "image",
      selectedIndex: 1,
      images: [
        expect.not.objectContaining({ uri: expect.anything() }),
        { uri: "https://signed.test/a.png" },
      ],
    });
    await act(async () => slow.resolve("https://signed.test/slow.png"));
    expect(harness.previews.at(-1)).toMatchObject({
      selectedIndex: 1,
      images: [{ uri: "https://signed.test/slow.png" }, { uri: "https://signed.test/a.png" }],
    });
    expect(harness.mounts).toBe(1);
  },
);

it.each([
  [
    true,
    1,
    [{ failed: true }, { uri: "https://signed.test/a.png" }, { uri: "https://signed.test/c.png" }],
  ],
  [false, 1, [{}, { uri: "https://signed.test/a.png" }, { uri: "https://signed.test/c.png" }]],
])(
  "opens the gallery when a sibling cannot be resolved (progressive: %s)",
  async (progressiveGallery, selectedIndex, images) => {
    harness.refreshAssetUrl.mockImplementation(async (_environmentId, resource) => {
      if (resource.url.endsWith("missing.png")) throw new Error("not found");
      return `https://signed.test/${resource.url.split("/").pop()}`;
    });
    const selected = image("https://github.com/a.png");
    await using preview = await openGallery(
      selected,
      [image("https://github.com/missing.png"), selected, image("https://github.com/c.png")],
      progressiveGallery,
    );

    expect(preview.onRequestClose).not.toHaveBeenCalled();
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.previews.at(-1)).toEqual({
      kind: "image",
      selectedIndex,
      images: images.map((page) => expect.objectContaining(page)),
    });
  },
);

it("mints URLs only within a ±2 sliding window and returns finalIndex on close", async () => {
  harness.refreshAssetUrl.mockClear();
  harness.refreshAssetUrl.mockImplementation(
    async (_environmentId, resource) => `https://signed.test/${resource.url.split("/").pop()}`,
  );
  const gallery = Array.from({ length: 12 }, (_, index) =>
    image(`https://github.com/img-${index}.png`),
  );
  await using preview = await openGallery(gallery[0]!, gallery, true);

  // Opening index 0 must only mint 0, 1, 2 — never all 12.
  expect(harness.refreshAssetUrl).toHaveBeenCalledTimes(3);
  expect(harness.refreshAssetUrl.mock.calls.map(([, resource]) => resource.url)).toEqual([
    "https://github.com/img-0.png",
    "https://github.com/img-1.png",
    "https://github.com/img-2.png",
  ]);

  // Swiping to index 5 mints only [3, 4, 5, 6, 7].
  const page5 = preview.container.querySelector<HTMLButtonElement>('[data-viewer-page="5"]')!;
  await act(async () => page5.click());
  expect(harness.refreshAssetUrl).toHaveBeenCalledTimes(8);
  expect(harness.refreshAssetUrl.mock.calls.slice(3).map(([, resource]) => resource.url)).toEqual([
    "https://github.com/img-3.png",
    "https://github.com/img-4.png",
    "https://github.com/img-5.png",
    "https://github.com/img-6.png",
    "https://github.com/img-7.png",
  ]);

  // Closing reports the active swiped index.
  const close = preview.container.querySelector<HTMLButtonElement>("[data-viewer-close]")!;
  await act(async () => close.click());
  expect(preview.onRequestClose).toHaveBeenCalledWith(5);
});

it("closes the preview when the selected image cannot be resolved", async () => {
  harness.refreshAssetUrl.mockImplementation(async (_environmentId, resource) => {
    if (resource.url.endsWith("missing.png")) throw new Error("not found");
    return `https://signed.test/${resource.url.split("/").pop()}`;
  });
  const selected = image("https://github.com/missing.png");
  await using preview = await openGallery(
    selected,
    [image("https://github.com/a.png"), selected],
    true,
  );

  expect(preview.onRequestClose).toHaveBeenCalledOnce();
  expect(harness.alert).toHaveBeenCalledOnce();
});

it("loads a workspace PDF when retried after reconnecting through a new address", async () => {
  const unavailableUrl = "https://previous.test/manual.pdf";
  const currentUrl = "https://reconnected.test/manual.pdf";
  const localPdf = "file:///cache/manual.pdf";
  const resource = {
    _tag: "workspace-file",
    threadId: ThreadId.make("thread"),
    path: "/repo/manual.pdf",
  } as const;
  const pdf = {
    kind: "pdf",
    name: "manual.pdf",
    uri: unavailableUrl,
    actionsSource: { name: "manual.pdf", mimeType: "application/pdf", environmentId, resource },
  } as const;
  let reachableUrl: string | null = null;
  harness.refreshAssetUrl.mockImplementation(async () => reachableUrl);
  harness.download.mockImplementation(async ({ url }) => {
    if (url !== reachableUrl) throw new Error("Address unreachable");
    return { uri: localPdf, share: async () => {}, dispose: () => {} };
  });
  await using preview = await openGallery(pdf, [], false);
  expect(preview.container.textContent).toContain("Could not load PDF");

  reachableUrl = currentUrl;
  const retry = [...preview.container.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  )!;
  await act(async () => retry.click());
  expect(preview.container.textContent).toBe("Project manual");
});

it("renders immediate 0 ms PDF loading feedback with filename and Cancel while resolving metadata/URL", async () => {
  const pendingUrl = Promise.withResolvers<string>();
  harness.refreshAssetUrl.mockImplementation(() => pendingUrl.promise);
  const resource = {
    _tag: "media-file",
    threadId: ThreadId.make("thread"),
    path: "/repo/Tandem-Brand-Options-All-3.pdf",
  } as const;
  const pdf: FilePreviewItem = {
    kind: "pdf",
    name: "Tandem-Brand-Options-All-3.pdf",
    environmentId,
    resource,
  };
  await using preview = await openGallery(pdf, [], false);

  expect(preview.container.textContent).toContain("Tandem-Brand-Options-All-3.pdf");
  expect(preview.container.textContent).toContain("Preparing PDF");
  const cancel = [...preview.container.querySelectorAll("button")].find(
    (button) => button.textContent === "Cancel",
  )!;
  expect(cancel).toBeDefined();
  await act(async () => cancel.click());
  expect(preview.onRequestClose).toHaveBeenCalledOnce();
});

it("shows inline error with working Retry when PDF URL resolution fails", async () => {
  let shouldFail = true;
  harness.refreshAssetUrl.mockImplementation(async () => {
    if (shouldFail) throw new Error("Network unreachable");
    return "https://reconnected.test/report.pdf";
  });
  harness.download.mockResolvedValue({
    uri: "file:///cache/report.pdf",
    share: async () => {},
    dispose: () => {},
  });
  const pdf: FilePreviewItem = {
    kind: "pdf",
    name: "report.pdf",
    environmentId,
    resource: {
      _tag: "media-file",
      threadId: ThreadId.make("thread"),
      path: "/repo/report.pdf",
    },
  };
  await using preview = await openGallery(pdf, [], false);
  expect(harness.alert).not.toHaveBeenCalled();
  expect(preview.onRequestClose).not.toHaveBeenCalled();
  expect(preview.container.textContent).toContain("report.pdf");

  shouldFail = false;
  const retry = [...preview.container.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  )!;
  expect(retry).toBeDefined();
  await act(async () => retry.click());
  expect(preview.container.textContent).toBe("Project manual");
});

it("prefers fresh server fileRevision over stale item.cacheKey and bypasses stale resolvedUri on Retry without remounting", async () => {
  harness.refreshAssetUrlWithMetadata.mockReset();
  harness.refreshAssetUrlWithMetadata
    .mockResolvedValueOnce({
      url: "https://fresh.test/edited.pdf?token=2",
      fileRevision: "rev-fresh-2",
    })
    .mockResolvedValueOnce({
      url: "https://fresh.test/edited.pdf?token=3",
      fileRevision: "rev-fresh-3",
    });

  const resource = {
    _tag: "workspace-file",
    threadId: ThreadId.make("thread"),
    path: "/repo/spec.pdf",
  } as const;
  const staleCacheKey = 't3-pdf:file:["environment","","/repo/spec.pdf","rev-stale-1"]';
  const pdf: FilePreviewItem = {
    kind: "pdf",
    name: "spec.pdf",
    environmentId,
    resource,
    resolvedUri: "https://expired.test/spec.pdf?token=1",
    cacheKey: staleCacheKey,
  };

  await using _preview = await openGallery(pdf, [], true);
  // First render takes fast path with caller-supplied resolvedUri + staleCacheKey.
  const first = harness.previews.at(-1) as {
    readonly uri?: string;
    readonly cacheKey?: string;
    readonly onRetryResolution?: () => void;
  };
  expect(first.uri).toBe("https://expired.test/spec.pdf?token=1");
  expect(first.cacheKey).toBe(staleCacheKey);
  expect(harness.mounts).toBe(1);

  // Triggering Retry must ignore stale resolvedUri, mint a fresh URL, prefer fresh fileRevision,
  // and stay mounted in-place (mounts === 1, no <Modal> unmount/remount).
  await act(async () => first.onRetryResolution?.());
  const second = harness.previews.at(-1) as {
    readonly uri?: string;
    readonly cacheKey?: string;
  };
  expect(second.uri).toBe("https://fresh.test/edited.pdf?token=2");
  expect(second.cacheKey).toContain("rev-fresh-2");
  expect(second.cacheKey).not.toBe(staleCacheKey);
  expect(harness.mounts).toBe(1);
  harness.refreshAssetUrlWithMetadata.mockReset();
});

it("passes the exact active downloadId to cancelFileDownload when Cancel is tapped on iOS", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.nativeControls.downloadFile.mockReset();
  harness.nativeControls.cancelFileDownload.mockClear();
  harness.nativeControls.isPdfCached.mockReturnValue(false);

  const pendingDownload = Promise.withResolvers<unknown>();
  harness.nativeControls.downloadFile.mockImplementation(() => pendingDownload.promise);

  const container = document.createElement("div");
  const root = createRoot(container);
  const onRequestClose = vi.fn();
  const pdf: FilePreviewItem = {
    kind: "pdf",
    name: "Deck.pdf",
    uri: "https://example.test/Deck.pdf",
  };

  try {
    await act(async () => {
      root.render(<IosFilePreviewModal source={pdf} onRequestClose={onRequestClose} />);
    });

    expect(harness.nativeControls.downloadFile).toHaveBeenCalledOnce();
    const activeDownloadId = harness.nativeControls.downloadFile.mock.calls[0]?.[2];
    expect(typeof activeDownloadId).toBe("string");
    expect(activeDownloadId).toMatch(/:0$/);

    const cancel = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    )!;
    expect(cancel).toBeDefined();
    await act(async () => cancel.click());

    expect(harness.nativeControls.cancelFileDownload).toHaveBeenCalledWith(activeDownloadId);
    expect(onRequestClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it("re-mints fresh URL and downloads on Retry for Files-tab PDF items with both uri and actionsSource.resource", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.refreshAssetUrlWithMetadata.mockReset();
  harness.refreshAssetUrlWithMetadata.mockResolvedValueOnce({
    url: "https://fresh.test/files-tab-manual.pdf?token=2",
    fileRevision: "rev-fresh-files-2",
  });
  harness.nativeControls.downloadFile.mockReset();
  harness.nativeControls.presentFile.mockReset().mockResolvedValue(undefined);
  harness.nativeControls.isPdfCached.mockReturnValue(false);
  harness.nativeControls.downloadFile
    .mockRejectedValueOnce(new Error("Expired token"))
    .mockResolvedValueOnce({
      localUri: "file:///caches/t3-pdf-cache/abc/manual.pdf",
      cacheDirUri: "file:///caches/t3-pdf-cache/",
      cached: true,
      cacheKey: 't3-pdf:file:["environment","","/repo/manual.pdf","rev-fresh-files-2"]',
    });

  const resource = {
    _tag: "workspace-file",
    threadId: ThreadId.make("thread"),
    path: "/repo/manual.pdf",
  } as const;
  const pdf: FilePreviewItem = {
    kind: "pdf",
    name: "manual.pdf",
    uri: "https://expired.test/manual.pdf?token=1#page=3",
    cacheKey: 't3-pdf:file:["environment","","/repo/manual.pdf","rev-old-1"]',
    actionsSource: {
      name: "manual.pdf",
      mimeType: "application/pdf",
      environmentId,
      resource,
    },
  };

  const container = document.createElement("div");
  const root = createRoot(container);
  const onRequestClose = vi.fn();
  try {
    await act(async () => {
      root.render(<IosFilePreviewModal source={pdf} onRequestClose={onRequestClose} />);
    });

    expect(harness.nativeControls.downloadFile).toHaveBeenCalledTimes(1);
    expect(harness.nativeControls.downloadFile.mock.calls[0]?.[0]).toBe(
      "https://expired.test/manual.pdf?token=1#page=3",
    );

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    expect(retry).toBeDefined();
    await act(async () => retry.click());

    expect(harness.refreshAssetUrlWithMetadata).toHaveBeenCalledOnce();
    expect(harness.nativeControls.downloadFile).toHaveBeenCalledTimes(2);
    expect(harness.nativeControls.downloadFile.mock.calls[1]?.[0]).toBe(
      "https://fresh.test/files-tab-manual.pdf?token=2#page=3",
    );
    expect(harness.nativeControls.downloadFile.mock.calls[1]?.[4]).toContain("rev-fresh-files-2");
  } finally {
    harness.refreshAssetUrlWithMetadata.mockReset();
    await act(async () => root.unmount());
  }
});
