import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import {
  registerCommandPaletteRebindHandler,
  useCommandPaletteMount,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { useThemeEditorStore } from "../components/settings/themeEditorStore";
import { makeThreadFixture } from "../test-fixtures";
import { installCommandPaletteCommands } from "./commandPaletteCommands";

const MCP_CAPTAIN_ID = ThreadId.make(
  "mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529",
);

const keybindings = compileResolvedKeybindingsConfig([
  { key: "mod+k", command: "commandPalette.toggle" },
  { key: "mod+shift+n", command: "window.new" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle" },
  { key: "mod+u", command: "usage.open" },
  { key: "mod+shift+1", command: `captain.open.${MCP_CAPTAIN_ID}`, when: "!terminalFocus" },
]);

function MountedPalette() {
  useCommandPaletteMount();
  return null;
}

function setup() {
  registerCommandPaletteRebindHandler(null);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useThemeEditorStore.setState(useThemeEditorStore.getInitialState(), true);
}

describe("command palette shortcuts", () => {
  it("open the palette while it is mounted, keep it open on second Cmd+K to rebind, and close on unmount", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const onRebind = vi.fn();
    registerCommandPaletteRebindHandler(onRebind);
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(() => registerCommandPaletteRebindHandler(null));
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);
    expect(onRebind).not.toHaveBeenCalled();

    // Pressing Ctrl+K again while open in command mode never dismisses; it triggers rebind.
    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);
    expect(onRebind).toHaveBeenCalledTimes(1);

    const repeatEvent = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeatEvent);
    expect(repeatEvent.defaultPrevented).toBe(true);
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await screen.rerender(<div />);
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("opens a new window on window.new shortcut", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(() => openSpy.mockRestore());
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}{Shift>}n{/Shift}{/Control}");
    expect(openSpy).toHaveBeenCalledOnce();
  });

  it("jumps directly to a mapped captain thread on its captain.open.* shortcut", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const captainThread = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: MCP_CAPTAIN_ID,
      title: "Captain T3",
      captain: { promotedAt: "2026-12-30T00:00:00.000Z", kind: "project" },
    });
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, {
        keybindings: () => keybindings,
        readThreads: () => [captainThread as never],
      }),
    );

    await userEvent.keyboard("{Control>}{Shift>}1{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(
        `/local/${encodeURIComponent(MCP_CAPTAIN_ID)}`,
      ),
    );
  });
});
