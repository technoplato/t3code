import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopBridge,
  DesktopPrepareMediaDragInput,
  DesktopStartMediaDragInput,
} from "@t3tools/contracts/ipc";
import { markdownTree } from "~/markdown/wordsHast";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ChatMarkdownAssetImage, ChatMarkdownImage, markdownImageCopy } from "./ChatMarkdownMedia";

// Every evaluation of the URL query is one mint: the first read, then one per refresh.
const assetQuery = vi.hoisted(() => ({ mints: 0 }));
vi.mock(import("~/state/assets"), async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const createUrl = Atom.family((_key: string) =>
    Atom.make(() => {
      assetQuery.mints += 1;
      return AsyncResult.success({
        relativeUrl:
          "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        expiresAt: Number.MAX_SAFE_INTEGER,
      });
    }).pipe(Atom.keepAlive),
  );
  const actual = await original();
  return {
    ...actual,
    assetEnvironment: {
      ...actual.assetEnvironment,
      createUrl: (target: { readonly input: unknown }) => createUrl(JSON.stringify(target.input)),
    },
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const { Option } = await import("effect");
  const { PrimaryConnectionTarget } = await import("@t3tools/client-runtime/connection");
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const target = new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("environment-1"),
    label: "Local",
    httpBaseUrl: "http://localhost:1",
    wsBaseUrl: "ws://localhost:1",
  });
  const prepared: PreparedConnection = {
    environmentId: target.environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: target.wsBaseUrl,
    httpAuthorization: null,
    target,
  };
  return {
    ...(await original()),
    usePreparedConnection: () => Option.some(prepared),
  };
});
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));

describe("ChatMarkdownAssetImage", () => {
  it("does not re-mint an unchanged workspace image's URL on remount", async () => {
    assetQuery.mints = 0;
    const image = (
      <ChatMarkdownAssetImage
        environmentId={EnvironmentId.make("environment-1")}
        resource={{
          _tag: "workspace-file",
          threadId: ThreadId.make("thread-1"),
          path: "docs/diagram.png",
        }}
        alt="diagram"
        workspaceMutationId="mutation-1"
      />
    );

    {
      await using screen = await render(image);
      await expect.element(screen.getByRole("img", { name: "diagram" })).toBeInTheDocument();
    }
    // The first mount at a known revision re-mints the cached URL once.
    expect(assetQuery.mints).toBe(2);

    await using screen = await render(<ChatMarkdownAssetImage {...image.props} />);
    await expect.element(screen.getByRole("img", { name: "diagram" })).toBeInTheDocument();
    expect(assetQuery.mints).toBe(2);
  });

  it("enables native macOS drag-out on rendered markdown GIFs via desktopBridge", async () => {
    const startMediaDrag = vi.fn(
      async (_input: DesktopStartMediaDragInput): Promise<boolean> => true,
    );
    const prepareMediaDrag = vi.fn(
      async (_input: DesktopPrepareMediaDragInput): Promise<boolean> => true,
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const previousBridge = window.desktopBridge;
    window.desktopBridge = {
      ...previousBridge,
      prepareMediaDrag,
      startMediaDrag,
    } as unknown as DesktopBridge;

    try {
      await using screen = await render(
        <ChatMarkdownImage
          src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
          alt="Toy Story 3 — Barbie"
          copyMarkdown="![Toy Story 3 — Barbie](/Users/blackflag/Scribe/media/clips/barbie.gif)"
          standalone={false}
          actionsSource={{
            kind: "image",
            name: "Toy Story 3 — Barbie",
            src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
            reference: {
              kind: "file",
              path: "/Users/blackflag/Scribe/media/clips/barbie.gif",
            },
          }}
        />,
      );

      const img = screen.getByRole("img", { name: "Toy Story 3 — Barbie" }).element();
      expect(img.getAttribute("draggable")).toBe("true");

      const dragEvent = new DragEvent("dragstart", { bubbles: true, cancelable: true });
      img.dispatchEvent(dragEvent);
      expect(dragEvent.defaultPrevented).toBe(true);

      await vi.waitFor(() => {
        expect(startMediaDrag).toHaveBeenCalledTimes(1);
      });
      const call = startMediaDrag.mock.calls[0]?.[0];
      expect(call?.filename).toBe("barbie.gif");
      expect(call?.mimeType).toBe("image/gif");
      expect(call?.bytes).toBeInstanceOf(Uint8Array);
      expect(call?.bytes?.byteLength).toBeGreaterThan(0);
    } finally {
      if (previousBridge === undefined) {
        delete window.desktopBridge;
      } else {
        window.desktopBridge = previousBridge;
      }
    }
  });
});

describe("markdownImageCopy", () => {
  it("copies an image whose path has a space as Markdown that is still that image", () => {
    // Raw HTML <img> and <picture> sources reach the copy with the space unencoded.
    const copied = markdownImageCopy("Shot", "/work/my shot.png", undefined);
    const [block] = markdownTree(copied).children;
    const images =
      block?.type === "element" && block.tagName === "p"
        ? block.children.filter((node) => node.type === "element" && node.tagName === "img")
        : [];
    expect(
      images.map((image) => image.type === "element" && decodeURI(String(image.properties.src))),
    ).toEqual(["/work/my shot.png"]);
  });
});
