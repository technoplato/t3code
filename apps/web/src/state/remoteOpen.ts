import { useAtomValue } from "@effect/atom-react";
import {
  createRemoteOpenEnvironmentAtoms,
  toPaletteRemoteOpenDevices,
} from "@t3tools/client-runtime/state/remote-open";
import type { CurrentThreadPaletteRemoteDevice } from "@t3tools/client-runtime/state/thread-command-palette-actions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { getBackgroundActivityClientId } from "../lib/backgroundActivityReporter";

export const remoteOpenEnvironment = createRemoteOpenEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_DEVICES: ReadonlyArray<CurrentThreadPaletteRemoteDevice> = [];
const EMPTY_DEVICES_ATOM = Atom.make(
  AsyncResult.success({ devices: [] as ReadonlyArray<never> }),
).pipe(Atom.withLabel("web-remote-open-devices:empty"));

export function useRemoteOpenDevices(
  environmentId: EnvironmentId | null,
): ReadonlyArray<CurrentThreadPaletteRemoteDevice> {
  const result = useAtomValue(
    environmentId === null
      ? EMPTY_DEVICES_ATOM
      : remoteOpenEnvironment.devicesAtom({ environmentId, input: {} }),
  );
  if (!AsyncResult.isSuccess(result)) return EMPTY_DEVICES;
  return toPaletteRemoteOpenDevices(result.value.devices, getBackgroundActivityClientId());
}
