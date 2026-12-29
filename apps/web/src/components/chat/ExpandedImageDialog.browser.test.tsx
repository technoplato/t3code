import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { lazy, Suspense, useState } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import { assetEnvironment } from "~/state/assets";
import { PortalContainerContext } from "../ui/portal-container";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { ZoomableImage } from "./ZoomableImage";

describe("ExpandedImageDialog", () => {
  it("cancels unfinished images when advancing and closing the gallery", async () => {
    const session = cdp();
    // Await the CDP events themselves: on a busy runner they arrive later than waitFor's 1s.
    const requests = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    let requestCount = 0;
    const sent = (event: { requestId: string; request: { url: string } }) => {
      if (event.request.url.includes("/__test-pending/")) {
        requests[requestCount++]?.resolve(event.requestId);
      }
    };
    const cancellations = new Map<string, PromiseWithResolvers<void>>();
    const cancellation = (requestId: string) => {
      const pending = cancellations.get(requestId) ?? Promise.withResolvers<void>();
      cancellations.set(requestId, pending);
      return pending;
    };
    const failed = (event: { requestId: string; canceled?: boolean }) => {
      if (event.canceled) cancellation(event.requestId).resolve();
    };
    session.on("Network.requestWillBeSent", sent);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      const first = { src: "/__test-pending/gallery-one.png", name: "one.png" };
      const images = [first, { src: "/__test-pending/gallery-two.png", name: "two.png" }];
      // A discarded render must not keep the first slide's request alive.
      const Pending = lazy(() => Promise.withResolvers<never>().promise);
      await using screen = await render(
        <Suspense fallback={null}>
          <ZoomableImage {...first} onError={vi.fn()} />
          <Pending />
        </Suspense>,
        // The gallery handles slide navigation without reading or changing the route.
        { router: false },
      );
      await screen.rerender(
        <ExpandedImageDialog preview={{ images, index: 0 }} onClose={vi.fn()} />,
      );
      const firstRequest = await requests[0]!.promise;
      expect(requestCount).toBe(1);
      await userEvent.click(page.getByRole("button", { name: "Next media" }));
      await cancellation(firstRequest).promise;
      const secondRequest = await requests[1]!.promise;
      await screen.unmount();
      await cancellation(secondRequest).promise;
      expect(requestCount).toBe(2);
    } finally {
      session.off("Network.requestWillBeSent", sent);
      session.off("Network.loadingFailed", failed);
      await session.send("Network.disable");
    }
  });

  it("disables Draw on image when the image fails to load", async () => {
    const file = new File(["not an image"], "shot.png", { type: "image/png" });
    const edit = { file, name: "shot.png", mimeType: "image/png", save: vi.fn() };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            { src: "data:image/png;base64,AAAA", name: "shot.png", mimeType: "image/png", edit },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      { router: false },
    );

    await expect.element(screen.getByText(/could not be loaded|Image unavailable/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Draw on image" })).toBeDisabled();
  });

  it("Enter saves after using the canvas following a toolbar click", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async (yOffset: number) => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + yOffset);
      await mouse("mouseMoved", box.left + 40, box.top + yOffset);
      await mouse("mouseReleased", box.left + 40, box.top + yOffset);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    const done = screen.getByRole("button", { name: "Done" });

    for (const yOffset of [12, 36]) await drawStroke(yOffset);

    await userEvent.click(erase);
    await expect.element(erase).toHaveFocus();
    const box = overlay.element().getBoundingClientRect();
    await mouse("mousePressed", box.left + 25, box.top + 36);
    await mouse("mouseReleased", box.left + 25, box.top + 36);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(done).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(done).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toHaveFocus();
  });

  it("undoes and switches tools on non-Latin layouts and keeps Dvorak mappings", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async () => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + 20);
      await mouse("mouseMoved", box.left + 45, box.top + 20);
      await mouse("mouseReleased", box.left + 45, box.top + 20);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const modMask = isMacPlatform(navigator.platform) ? 4 : 2;
    const press = async (key: string, code: string, vk: number, modifiers: number) => {
      await act(async () => {
        await cdp().send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key,
          code,
          modifiers,
          windowsVirtualKeyCode: vk,
        });
        await cdp().send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code,
          modifiers,
          windowsVirtualKeyCode: vk,
        });
      });
    };

    // Russian, Russian CapsLock and Greek layouts report a localized key with physical code KeyZ.
    for (const key of ["я", "Я", "ζ"]) {
      await drawStroke();
      await press(key, "KeyZ", 90, modMask);
      await vi.waitFor(() => expect(strokeCount()).toBe(0));
    }

    // On Dvorak physical KeyZ types ";", so it must not undo; physical Slash types "z" and does.
    await drawStroke();
    await press(";", "KeyZ", 186, modMask);
    expect(strokeCount()).toBe(1);
    await press("z", "Slash", 90, modMask);
    await vi.waitFor(() => expect(strokeCount()).toBe(0));

    // Tool letters follow the layout the same way: Russian types "у" on physical KeyE.
    await press("у", "KeyE", 69, 0);
    await expect
      .element(screen.getByRole("button", { name: "Erase a stroke (E)" }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("picking a color swatch while typing a text label recolors the preview and saved image", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a 2d canvas context");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    let savedFile: File | null = null;
    const save = vi.fn(async (saved: File) => {
      savedFile = saved;
      return { src, file: saved };
    });
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src,
              name: "shot.png",
              mimeType: "image/png",
              edit: { file, name: "shot.png", mimeType: "image/png", save },
            },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a text label (T)" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const box = overlay.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });

    const input = screen.getByRole("textbox", { name: "Text label" });
    await userEvent.type(input, "Bug");
    await userEvent.click(screen.getByRole("radio", { name: "Red" }));
    await userEvent.type(input, " here");
    await vi.waitFor(() => {
      const label = overlay.element().querySelector("text");
      expect(label?.textContent).toBe("Bug here");
      expect(label?.getAttribute("fill")).toBe("#ef4444");
      expect(label?.getAttribute("stroke")).toBe("rgba(0,0,0,0.6)");
    });

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    if (!savedFile) throw new Error("Expected flattened image file");

    const bitmap = await createImageBitmap(savedFile);
    using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
    const decoded = document.createElement("canvas");
    decoded.width = bitmap.width;
    decoded.height = bitmap.height;
    const decodedContext = decoded.getContext("2d");
    if (!decodedContext) throw new Error("Expected a 2d canvas context");
    decodedContext.drawImage(bitmap, 0, 0);
    const { data } = decodedContext.getImageData(0, 0, decoded.width, decoded.height);
    let redPixels = 0;
    let bluePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]!;
      const g = data[index + 1]!;
      const b = data[index + 2]!;
      if (r > 180 && g < 120 && b < 120) redPixels += 1;
      else if (b > 150 && r < 120) bluePixels += 1;
    }
    expect(redPixels).toBeGreaterThan(0);
    expect(bluePixels).toBe(0);
  });

  it("handles image annotation keyboard shortcuts in a thread pop-out", async () => {
    const popoutWindow = window.open("about:blank", "", "popup,width=640,height=480");
    if (popoutWindow === null) throw new Error("expected pop-out window to open");
    using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };

    await using _screen = await render(
      createPortal(
        <OwnerWindowContext value={popoutWindow}>
          <PortalContainerContext value={popoutWindow.document.body}>
            <ExpandedImageDialog
              preview={{
                images: [{ src, name: "shot.png", mimeType: "image/png", edit }],
                index: 0,
              }}
              onClose={vi.fn()}
            />
          </PortalContainerContext>
        </OwnerWindowContext>,
        popoutWindow.document.body,
      ),
      // The dialog renders no links and reads no route.
      { router: false },
    );

    const drawButton = await vi.waitFor(() => {
      const button = popoutWindow.document.querySelector<HTMLButtonElement>(
        'button[aria-label="Draw on image"]:not(:disabled)',
      );
      if (button === null) throw new Error("waiting for enabled Draw on image button");
      return button;
    });
    await act(async () => {
      drawButton.click();
    });

    const overlay = await vi.waitFor(() => {
      const svg = popoutWindow.document.querySelector<SVGSVGElement>(
        'svg[aria-label="Draw on shot.png"]',
      );
      if (svg === null) throw new Error("waiting for annotation overlay");
      return svg;
    });

    const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
    const PopoutPointerEvent = (popoutWindow as typeof window).PointerEvent;
    const press = (key: string, init: KeyboardEventInit = {}) =>
      act(async () => {
        (popoutWindow.document.activeElement ?? popoutWindow.document.body).dispatchEvent(
          new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
        );
      });

    // Tool shortcut `t` switches to Text tool in the pop-out.
    const textTool = popoutWindow.document.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a text label (T)"]',
    );
    if (textTool === null) throw new Error("expected Text tool button");
    expect(textTool.getAttribute("aria-pressed")).toBe("false");
    await press("t");
    expect(textTool.getAttribute("aria-pressed")).toBe("true");

    // Clicking the canvas opens the text label input; Escape cancels only the label.
    const box = overlay.getBoundingClientRect();
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const labelInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (labelInput === null) throw new Error("expected text label input");
    await press("Escape");
    expect(popoutWindow.document.querySelector('input[aria-label="Text label"]')).toBeNull();
    expect(
      popoutWindow.document.querySelector('svg[aria-label="Draw on shot.png"]'),
    ).not.toBeNull();

    // Committing a text label and pressing Mod+Z undoes it in the pop-out.
    const setInputValue = Object.getOwnPropertyDescriptor(
      (popoutWindow as typeof window).HTMLInputElement.prototype,
      "value",
    )?.set;
    if (!setInputValue) throw new Error("expected pop-out HTMLInputElement value setter");
    const PopoutEvent = (popoutWindow as typeof window).Event;
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 2,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const secondInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (secondInput === null) throw new Error("expected second text label input");
    await act(async () => {
      setInputValue.call(secondInput, "Note");
      secondInput.dispatchEvent(new PopoutEvent("input", { bubbles: true }));
    });
    await press("Enter");
    expect(overlay.querySelector("text")?.textContent).toBe("Note");

    const modKey = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    await press("z", modKey);
    expect(overlay.querySelector("text")).toBeNull();
  });

  it("syncs controlled index changes without double-advancing and blocks touch swipe while zoomed", async () => {
    const makePng = (width: number, height: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas.toDataURL("image/png");
    };
    const images = [
      { src: makePng(200, 140), name: "one.png", mimeType: "image/png" },
      { src: makePng(200, 140), name: "two.png", mimeType: "image/png" },
      { src: makePng(200, 140), name: "three.png", mimeType: "image/png" },
    ];
    const onIndexChange = vi.fn();

    function ControlledDialog() {
      const [index, setIndex] = useState(0);
      return (
        <ExpandedImageDialog
          preview={{ images, index }}
          onIndexChange={(next) => {
            onIndexChange(next);
            setIndex(next);
          }}
          onClose={vi.fn()}
        />
      );
    }

    await using _screen = await render(<ControlledDialog />, { router: false });
    await expect.element(page.getByText("one.png (1/3)")).toBeVisible();

    // Advancing once updates controlled parent state to 1 without double-advancing to 2.
    await userEvent.click(page.getByRole("button", { name: "Next media" }));
    expect(onIndexChange).toHaveBeenCalledTimes(1);
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
    await expect.element(page.getByText("two.png (2/3)")).toBeVisible();

    // Zooming in locks touch swipe so panning never accidentally advances slides.
    const zoomRegion = page.getByRole("region", { name: "two.png, zoomable image" });
    await userEvent.click(zoomRegion);
    await expect.element(page.getByText("200% zoom")).toBeVisible();

    const popup = zoomRegion.element().closest('[role="dialog"]')!;
    const touch = (x: number, y: number) =>
      new Touch({ identifier: 1, target: popup, clientX: x, clientY: y });
    await act(async () => {
      popup.dispatchEvent(
        new TouchEvent("touchstart", {
          bubbles: true,
          cancelable: true,
          touches: [touch(240, 180)],
        }),
      );
      popup.dispatchEvent(
        new TouchEvent("touchend", {
          bubbles: true,
          cancelable: true,
          changedTouches: [touch(80, 180)],
        }),
      );
    });
    expect(onIndexChange).toHaveBeenCalledTimes(1);
    await expect.element(page.getByText("two.png (2/3)")).toBeVisible();
  });

  it("announces lazy image loading with role=status instead of role=alert", async () => {
    const environmentId = EnvironmentId.make("env-loading-test");
    const resource = {
      _tag: "attachment" as const,
      attachmentId: "att-loading-test",
    };
    const assetAtom = assetEnvironment.createUrl({ environmentId, input: { resource } });
    await using _screen = await render(
      <RegistryProvider initialValues={[[assetAtom, AsyncResult.initial(true)]]}>
        <ExpandedImageDialog
          preview={{
            images: [
              {
                src: null,
                name: "pending.png",
                mimeType: "image/png",
                actionsSource: {
                  kind: "image",
                  name: "pending.png",
                  src: null,
                  asset: { environmentId, resource },
                },
              },
            ],
            index: 0,
          }}
          onClose={vi.fn()}
        />
      </RegistryProvider>,
      { router: false },
    );

    const status = page.getByRole("status");
    await expect.element(status).toBeVisible();
    await expect.element(status).toHaveTextContent("Loading image…");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});
