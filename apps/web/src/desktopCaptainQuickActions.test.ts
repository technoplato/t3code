import {
  buildCaptainQuickActions,
  type CaptainQuickAction,
} from "@t3tools/client-runtime/captain-quick-actions";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { startDesktopCaptainQuickActions } from "./desktopCaptainQuickActions";

const ENV_ID = EnvironmentId.make("a0dbf765-2746-4963-b6a6-1b6d112c00ed");

function makeFiveCaptains() {
  return buildCaptainQuickActions([
    {
      environmentId: ENV_ID,
      id: ThreadId.make("mcp:launch:chief01"),
      title: "captain of captains",
      captainKind: "chief",
      threadSearch: { activityAt: 100, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-t3"),
      title: "captain t3",
      subtitle: "t3code",
      threadSearch: { activityAt: 500, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-tandem"),
      title: "captain tandem",
      threadSearch: { activityAt: 400, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-silvia"),
      title: "captain silvia",
      threadSearch: { activityAt: 300, opens: null },
    },
    {
      environmentId: ENV_ID,
      id: ThreadId.make("thread-death"),
      title: "captain death",
      threadSearch: { activityAt: 200, opens: null },
    },
  ]);
}

describe("startDesktopCaptainQuickActions", () => {
  it("syncs all active captains to DesktopBridge without a 4-item cap and dedupes unchanged lists", async () => {
    const registry = AtomRegistry.make();
    const captainsAtom = Atom.make<ReadonlyArray<CaptainQuickAction>>([]);
    const setCaptainQuickActions = vi.fn(async () => undefined);

    const dispose = startDesktopCaptainQuickActions(registry, {
      bridge: { setCaptainQuickActions },
      captainsAtom,
    });

    expect(setCaptainQuickActions).toHaveBeenCalledTimes(1);
    expect(setCaptainQuickActions).toHaveBeenLastCalledWith([]);

    const five = makeFiveCaptains();
    registry.set(captainsAtom, five);
    expect(setCaptainQuickActions).toHaveBeenCalledTimes(2);
    expect(setCaptainQuickActions).toHaveBeenLastCalledWith(five);

    // Semantically identical copy does not send a duplicate IPC call.
    registry.set(captainsAtom, [...five]);
    expect(setCaptainQuickActions).toHaveBeenCalledTimes(2);

    // Clearing captains (e.g. Captain Mode turned off) pushes an empty list.
    registry.set(captainsAtom, []);
    expect(setCaptainQuickActions).toHaveBeenCalledTimes(3);
    expect(setCaptainQuickActions).toHaveBeenLastCalledWith([]);

    dispose();
    registry.set(captainsAtom, five);
    expect(setCaptainQuickActions).toHaveBeenCalledTimes(3);
    registry.dispose();
  });

  it("is a no-op when DesktopBridge does not expose setCaptainQuickActions", () => {
    const registry = AtomRegistry.make();
    const captainsAtom = Atom.make<ReadonlyArray<CaptainQuickAction>>(makeFiveCaptains());
    const dispose = startDesktopCaptainQuickActions(registry, {
      bridge: {},
      captainsAtom,
    });
    dispose();
    registry.dispose();
  });
});
