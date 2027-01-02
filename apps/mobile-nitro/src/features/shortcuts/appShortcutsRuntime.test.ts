import {
  buildCaptainQuickActions,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AppQuickActionSlot } from "@t3tools/contracts/settings";
import type { AppShortcutItem } from "app-t3platform";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AppLink } from "../../navigation/appLinks.ts";
import { createAppShortcutsController } from "./appShortcutsController.ts";

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");

describe("createAppShortcutsController (mobile-nitro)", () => {
  it("holds initial empty publish until hydrated, publishes active captains closest to the icon, dedupes, and routes taps", () => {
    vi.useFakeTimers();
    const registry = AtomRegistry.make();
    const captainsAtom = Atom.make<ReadonlyArray<CaptainQuickAction>>([]);
    const configuredSlotsAtom = Atom.make<ReadonlyArray<AppQuickActionSlot>>([]);
    const readyAtom = Atom.make(false);
    const unreadCountAtom = Atom.make(0);
    let shortcutListener: ((href: string) => void) | undefined;
    const setAppShortcuts = vi.fn<(items: AppShortcutItem[]) => void>();
    const openLink = vi.fn<(link: AppLink) => void>();

    try {
      const controller = createAppShortcutsController({
        platform: {
          setAppShortcutListener: (listener) => {
            shortcutListener = listener;
          },
          setAppShortcuts,
        },
        openLink,
        registry,
        captainsAtom,
        configuredSlotsAtom,
        unreadCountAtom,
        readyAtom,
      });
      expect(setAppShortcuts).not.toHaveBeenCalled();

      // Tapping an encoded mcp:launch:* captain shortcut routes cleanly to the thread.
      shortcutListener?.(`/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`);
      expect(openLink).toHaveBeenCalledWith({
        kind: "thread",
        environmentId: ENV_ID,
        threadId: "mcp:launch:chief01",
      });

      // Forced republish before hydration (e.g. initial language sync) must NOT write fallbacks.
      controller.republish();
      expect(setAppShortcuts).not.toHaveBeenCalled();

      // Cold-start timer fires while still unhydrated: must NOT flash fallback shortcuts over saved ones.
      vi.advanceTimersByTime(800);
      controller.republish();
      expect(setAppShortcuts).not.toHaveBeenCalled();

      // Once hydrated with 0 captains, publishes the 4 fallback actions once.
      registry.set(readyAtom, true);
      expect(setAppShortcuts).toHaveBeenCalledTimes(1);
      expect(setAppShortcuts.mock.calls[0]?.[0]?.map((i) => i.id)).toEqual([
        "new-task",
        "usage",
        "recents",
        "unread-notifications",
      ]);

      const captains = buildCaptainQuickActions([
        {
          environmentId: ENV_ID,
          id: ThreadId.make("mcp:launch:chief01"),
          title: "captain of captains",
          captainKind: "chief",
        },
        {
          environmentId: ENV_ID,
          id: ThreadId.make("thread-t3"),
          title: "captain t3",
          subtitle: "t3code",
        },
      ]);
      registry.set(captainsAtom, captains);
      expect(setAppShortcuts).toHaveBeenCalledTimes(2);
      expect(setAppShortcuts.mock.calls[1]?.[0]?.map((i) => i.id)).toEqual([
        `thread:/threads/${ENV_ID}/mcp%3Alaunch%3Achief01`,
        `thread:/threads/${ENV_ID}/thread-t3`,
        "new-task",
        "usage",
      ]);

      // Identical list and unread updates pushed off the 4-item cap do not republish redundantly.
      registry.set(captainsAtom, [...captains]);
      registry.set(unreadCountAtom, 3);
      expect(setAppShortcuts).toHaveBeenCalledTimes(2);

      // Language change forces republish.
      controller.republish();
      expect(setAppShortcuts).toHaveBeenCalledTimes(3);

      // Updating configuredSlotsAtom republishes immediately with exact user slots (not padded to 4).
      registry.set(configuredSlotsAtom, [
        { kind: "captain", threadId: ThreadId.make("thread-t3"), environmentId: ENV_ID },
        { kind: "builtin", id: "usage" },
      ]);
      expect(setAppShortcuts).toHaveBeenCalledTimes(4);
      expect(setAppShortcuts.mock.calls[3]?.[0]?.map((i) => i.id)).toEqual([
        `thread:/threads/${ENV_ID}/thread-t3`,
        "usage",
      ]);

      controller.dispose();
      expect(shortcutListener).toBeUndefined();
      registry.set(captainsAtom, []);
      expect(setAppShortcuts).toHaveBeenCalledTimes(4);
    } finally {
      registry.dispose();
      vi.useRealTimers();
    }
  });

  it("holds cold-start publish when configuredSlots hydrate before captains so utilities never flash", () => {
    vi.useFakeTimers();
    const registry = AtomRegistry.make();
    const captainsAtom = Atom.make<ReadonlyArray<CaptainQuickAction>>([]);
    const configuredSlotsAtom = Atom.make<ReadonlyArray<AppQuickActionSlot>>([
      { kind: "captain", threadId: ThreadId.make("thread-t3"), environmentId: ENV_ID },
      { kind: "builtin", id: "usage" },
    ]);
    const unreadCountAtom = Atom.make(0);
    const readyAtom = Atom.make(false);
    const setAppShortcuts = vi.fn<(items: ReadonlyArray<{ readonly id: string }>) => void>();

    try {
      const controller = createAppShortcutsController({
        platform: { setAppShortcutListener: vi.fn(), setAppShortcuts },
        openLink: vi.fn(),
        registry,
        captainsAtom,
        configuredSlotsAtom,
        unreadCountAtom,
        readyAtom,
      });

      // Cold-start timer fires while configuredSlots is present but captains are still unhydrated.
      vi.advanceTimersByTime(800);
      controller.republish();
      expect(setAppShortcuts).not.toHaveBeenCalled();

      // Once captains hydrate, publish exact configured slots without flashing utilities first.
      registry.set(
        captainsAtom,
        buildCaptainQuickActions([
          { environmentId: ENV_ID, id: ThreadId.make("thread-t3"), title: "captain one" },
        ]),
      );
      expect(setAppShortcuts).toHaveBeenCalledTimes(1);
      expect(setAppShortcuts.mock.calls[0]?.[0]?.map((i) => i.id)).toEqual([
        `thread:/threads/${ENV_ID}/thread-t3`,
        "usage",
      ]);

      controller.dispose();
    } finally {
      registry.dispose();
      vi.useRealTimers();
    }
  });
});
