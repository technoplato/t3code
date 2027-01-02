import { useAtomValue } from "@effect/atom-react";
import {
  createTandemListenEnvironmentAtoms,
  deriveTandemListenThreadState,
  EMPTY_TANDEM_LISTEN_STATUS,
  resolveTandemListenStatus,
  type TandemListenThreadViewState,
} from "@t3tools/client-runtime/tandem-listen";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { TandemListenStreamEvent } from "@t3tools/contracts/tandemListen";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const tandemListenEnvironment = createTandemListenEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_EVENT_ATOM = Atom.make(
  AsyncResult.success<TandemListenStreamEvent>({
    type: "snapshot",
    status: EMPTY_TANDEM_LISTEN_STATUS,
  }),
).pipe(Atom.withLabel("web-tandem-listen-events:empty"));

const EMPTY_SERVER_SETTINGS_ATOM = Atom.make(DEFAULT_SERVER_SETTINGS).pipe(
  Atom.withLabel("web-tandem-listen-settings:empty"),
);

export function useTandemListenState(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): {
  readonly state: TandemListenThreadViewState;
  readonly latestEvent: TandemListenStreamEvent | null;
  readonly autoSend: boolean;
} {
  const serverSettings =
    useAtomValue(
      environmentId === null
        ? EMPTY_SERVER_SETTINGS_ATOM
        : serverEnvironment.settingsValueAtom(environmentId),
    ) ?? DEFAULT_SERVER_SETTINGS;
  const tandemListenEnabled = serverSettings.tandemListenEnabled;
  const tandemListenAutoSend = serverSettings.tandemListenAutoSend;
  const eventResult = useAtomValue(
    environmentId === null
      ? EMPTY_EVENT_ATOM
      : tandemListenEnvironment.eventsAtom({ environmentId, input: {} }),
  );
  const status = resolveTandemListenStatus(eventResult);
  const state = deriveTandemListenThreadState({
    status,
    threadId,
    enabled: tandemListenEnabled,
  });
  const latestEvent = AsyncResult.isSuccess(eventResult) ? eventResult.value : null;
  return { state, latestEvent, autoSend: tandemListenAutoSend };
}
