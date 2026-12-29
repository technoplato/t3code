import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createNativeFileDragHandlers,
  resolveNativeFileDragMode,
  toAbsoluteDragHttpUrl,
} from "./useNativeFileDrag";

function makeFakeDragEvent() {
  const store = new Map<string, string>();
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return propagationStopped;
    },
    dataTransfer: {
      effectAllowed: "uninitialized" as DataTransfer["effectAllowed"],
      setData: (format: string, data: string) => {
        store.set(format, data);
      },
      getData: (format: string) => store.get(format) ?? "",
    },
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    },
  };
}

describe("useNativeFileDrag controller", () => {
  it("selects local-desktop, remote-desktop, browser, and disabled modes accurately", () => {
    const bridge = {
      startFileDrag: async () => true,
      prepareMediaDrag: async () => true,
      startMediaDrag: async () => true,
    };

    expect(
      resolveNativeFileDragMode({
        environmentId: EnvironmentId.make("env-local"),
        hostEnvironmentId: "env-local",
        canOperate: true,
        canReadFiles: true,
        isDesktopOs: true,
        desktopBridge: bridge,
      }),
    ).toBe("local-desktop");

    expect(
      resolveNativeFileDragMode({
        environmentId: EnvironmentId.make("env-remote"),
        hostEnvironmentId: "env-local",
        canOperate: false,
        canReadFiles: true,
        isDesktopOs: true,
        desktopBridge: bridge,
      }),
    ).toBe("remote-desktop");

    expect(
      resolveNativeFileDragMode({
        environmentId: EnvironmentId.make("env-remote"),
        hostEnvironmentId: null,
        canOperate: false,
        canReadFiles: true,
        isDesktopOs: false,
        desktopBridge: undefined,
      }),
    ).toBe("browser");

    expect(
      resolveNativeFileDragMode({
        environmentId: EnvironmentId.make("env-local"),
        hostEnvironmentId: "env-local",
        canOperate: true,
        canReadFiles: true,
        isDesktopOs: true,
        desktopBridge: bridge,
        disabled: true,
      }),
    ).toBe("disabled");
  });

  it("uses desktopBridge.startFileDrag directly on local host desktop and strips :line:col", async () => {
    const startFileDrag = vi.fn(async () => true);
    const mintSignedUrl = vi.fn(async () => "https://unused.example/file.pdf");
    const onUnavailableError = vi.fn();

    const handlers = createNativeFileDragHandlers({
      mode: "local-desktop",
      environmentId: EnvironmentId.make("env-local"),
      resolvePath: async () => "/Users/blackflag/Records/silvia-b14-update-summary.pdf:14:2",
      mintSignedUrl,
      desktopBridge: { startFileDrag },
      cacheKey: "local-1",
      cache: new Map(),
      fileName: "silvia-b14-update-summary.pdf",
      pathHint: "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      unavailableMessage: "The file is unavailable on this computer.",
      onUnavailableError,
    });

    expect(handlers.draggable).toBe(true);
    expect(handlers.onPointerDown).toBeUndefined();

    const event = makeFakeDragEvent();
    handlers.onDragStart?.(event);
    expect(event.defaultPrevented).toBe(true);
    expect(event.propagationStopped).toBe(true);

    await vi.waitFor(() => {
      expect(startFileDrag).toHaveBeenCalledWith({
        environmentId: "env-local",
        path: "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      });
    });
    expect(mintSignedUrl).not.toHaveBeenCalled();
    expect(onUnavailableError).not.toHaveBeenCalled();
  });

  it("pre-stages remote-environment file pills on Electron Desktop via prepareMediaDrag + startMediaDrag with single mint", async () => {
    const prepareMediaDrag = vi.fn(async () => true);
    const startMediaDrag = vi.fn(async () => true);
    const startFileDrag = vi.fn(async () => false);
    const mintSignedUrl = vi.fn(
      async () => "https://remote-m5.tailnet.ts.net/_t3_assets/signed-silvia-b14",
    );
    const onUnavailableError = vi.fn();

    const handlers = createNativeFileDragHandlers({
      mode: "remote-desktop",
      environmentId: EnvironmentId.make("env-remote"),
      resolvePath: async () => "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      mintSignedUrl,
      desktopBridge: { prepareMediaDrag, startMediaDrag, startFileDrag },
      cacheKey: "remote-1",
      cache: new Map(),
      fileName: "silvia-b14-update-summary.pdf",
      pathHint: "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      unavailableMessage: "The file is unavailable on this computer.",
      onUnavailableError,
    });

    expect(handlers.draggable).toBe(true);
    expect(mintSignedUrl).not.toHaveBeenCalled();

    handlers.onPointerDown?.({ button: 0 });
    await vi.waitFor(() => {
      expect(prepareMediaDrag).toHaveBeenCalledWith({
        url: "https://remote-m5.tailnet.ts.net/_t3_assets/signed-silvia-b14",
        filename: "silvia-b14-update-summary.pdf",
        mimeType: "application/pdf",
      });
    });

    const event = makeFakeDragEvent();
    handlers.onDragStart?.(event);
    expect(event.defaultPrevented).toBe(true);

    await vi.waitFor(() => {
      expect(startMediaDrag).toHaveBeenCalledWith({
        url: "https://remote-m5.tailnet.ts.net/_t3_assets/signed-silvia-b14",
        filename: "silvia-b14-update-summary.pdf",
        mimeType: "application/pdf",
      });
    });
    expect(mintSignedUrl).toHaveBeenCalledTimes(1);
    expect(startFileDrag).not.toHaveBeenCalled();
    expect(onUnavailableError).not.toHaveBeenCalled();
  });

  it("populates HTML5 DownloadURL + text/uri-list in a web browser without preventing default drag", async () => {
    const mintSignedUrl = vi.fn(async () =>
      toAbsoluteDragHttpUrl("/_t3_assets/signed-silvia-b14", "https://app.t3.codes/threads/1"),
    );

    const handlers = createNativeFileDragHandlers({
      mode: "browser",
      environmentId: EnvironmentId.make("env-remote"),
      resolvePath: async () => "docs/silvia-b14-update-summary.pdf",
      mintSignedUrl,
      desktopBridge: undefined,
      cacheKey: "browser-1",
      cache: new Map(),
      fileName: "silvia-b14-update-summary.pdf",
      pathHint: "docs/silvia-b14-update-summary.pdf",
      unavailableMessage: "The file is unavailable on this computer.",
      onUnavailableError: () => undefined,
    });

    handlers.onPointerDown?.({ button: 0 });
    await vi.waitFor(() => {
      expect(mintSignedUrl).toHaveBeenCalledTimes(1);
    });

    const event = makeFakeDragEvent();
    handlers.onDragStart?.(event);
    expect(event.defaultPrevented).toBe(false);
    expect(event.dataTransfer.effectAllowed).toBe("copy");
    expect(event.dataTransfer.getData("DownloadURL")).toBe(
      "application/pdf:silvia-b14-update-summary.pdf:https://app.t3.codes/_t3_assets/signed-silvia-b14",
    );
    expect(event.dataTransfer.getData("text/uri-list")).toBe(
      "https://app.t3.codes/_t3_assets/signed-silvia-b14",
    );
    expect(event.dataTransfer.getData("text/plain")).toBe(
      "https://app.t3.codes/_t3_assets/signed-silvia-b14",
    );
  });

  it("aborts startMediaDrag without reporting an error when pointer is released mid-resolution", async () => {
    let releaseListener: (() => void) | undefined;
    let resolveMint: ((url: string | null) => void) | undefined;
    const startMediaDrag = vi.fn(async () => true);
    const onUnavailableError = vi.fn();

    const handlers = createNativeFileDragHandlers({
      mode: "remote-desktop",
      environmentId: EnvironmentId.make("env-remote"),
      resolvePath: async () => "/Users/blackflag/Records/silvia-b14-update-summary.pdf",
      mintSignedUrl: () =>
        new Promise<string | null>((resolve) => {
          resolveMint = resolve;
        }),
      desktopBridge: { startMediaDrag },
      cacheKey: "remote-release",
      cache: new Map(),
      fileName: "silvia-b14-update-summary.pdf",
      subscribeRelease: (onRelease) => {
        releaseListener = onRelease;
        return () => {
          releaseListener = undefined;
        };
      },
      unavailableMessage: "The file is unavailable on this computer.",
      onUnavailableError,
    });

    const event = makeFakeDragEvent();
    handlers.onDragStart?.(event);
    releaseListener?.();
    resolveMint?.("https://remote-m5.tailnet.ts.net/_t3_assets/signed-silvia-b14");
    await Promise.resolve();
    await Promise.resolve();

    expect(startMediaDrag).not.toHaveBeenCalled();
    expect(onUnavailableError).not.toHaveBeenCalled();
  });
});
