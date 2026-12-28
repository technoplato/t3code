import type { RemoteOpenDevice, RemoteOpenThreadEvent } from "@t3tools/contracts/remoteOpen";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { CurrentThreadPaletteRemoteDevice } from "./threadCommandPaletteActions.ts";

const MAX_SEEN_REMOTE_OPEN_EVENT_IDS = 64;

export function createRemoteOpenEnvironmentAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const devicesAtom = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "remote-open-devices",
    tag: WS_METHODS.remoteOpenListDevices,
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
  });

  const openThread = createEnvironmentRpcCommand(runtime, {
    label: "remote-open-thread",
    tag: WS_METHODS.remoteOpenThread,
  });

  const eventsAtom = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "remote-open-events",
    tag: WS_METHODS.subscribeRemoteOpenEvents,
    idleTtlMs: 30_000,
  });

  return {
    devicesAtom,
    openThread,
    eventsAtom,
  };
}

export function toPaletteRemoteOpenDevices(
  devices: ReadonlyArray<RemoteOpenDevice>,
  currentClientId: string | null | undefined,
): ReadonlyArray<CurrentThreadPaletteRemoteDevice> {
  return devices.map((device) => ({
    id: device.id,
    label: device.label,
    platform: device.platform,
    connected: device.connected,
    status: device.status,
    aliases: device.aliases,
    isCurrent:
      typeof currentClientId === "string" &&
      currentClientId.length > 0 &&
      device.connectedClientIds.includes(currentClientId),
  }));
}

export function shouldHandleRemoteOpenEvent(
  event: RemoteOpenThreadEvent | null | undefined,
  currentClientId: string | null | undefined,
  seenEventIds: Set<string>,
): event is RemoteOpenThreadEvent {
  if (!event || !currentClientId) return false;
  if (!event.targetClientIds.includes(currentClientId)) return false;
  if (seenEventIds.has(event.id)) return false;
  seenEventIds.add(event.id);
  if (seenEventIds.size > MAX_SEEN_REMOTE_OPEN_EVENT_IDS) {
    const oldest = seenEventIds.values().next().value;
    if (oldest !== undefined) seenEventIds.delete(oldest);
  }
  return true;
}
