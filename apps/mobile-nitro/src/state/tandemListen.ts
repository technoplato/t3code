import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createTandemListenEnvironmentAtoms,
  deriveTandemListenThreadState,
  EMPTY_TANDEM_LISTEN_STATUS,
  resolveTandemListenStatus,
  type TandemListenThreadViewState,
} from "@t3tools/client-runtime/tandem-listen";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { TandemListenStreamEvent } from "@t3tools/contracts/tandemListen";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import { preferencesAtom } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

export const tandemListenEnvironment = createTandemListenEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_EVENT_ATOM = Atom.make(
  AsyncResult.success<TandemListenStreamEvent>({
    type: "snapshot",
    status: EMPTY_TANDEM_LISTEN_STATUS,
  }),
).pipe(Atom.withLabel("nitro-tandem-listen-events:empty"));

const EMPTY_SERVER_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("nitro-tandem-listen-settings:empty"),
);

export async function syncNitroTandemListenSettingToServers(patch: {
  readonly tandemListenEnabled?: boolean;
  readonly tandemListenAutoSend?: boolean;
}): Promise<void> {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (!catalog) return;
  await Promise.all(
    [...catalog.entries.keys()].map((environmentId) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch } },
        { reportFailure: false },
      ),
    ),
  );
}

export function useTandemListenState(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): {
  readonly state: TandemListenThreadViewState;
  readonly latestEvent: TandemListenStreamEvent | null;
  readonly autoSend: boolean;
} {
  const prefEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.tandemListenEnabled);
  const prefAutoSend = useAtomValue(preferencesAtom, (prefs) => prefs.tandemListenAutoSend);
  const serverSettings = useAtomValue(
    environmentId === null
      ? EMPTY_SERVER_SETTINGS_ATOM
      : serverEnvironment.settingsValueAtom(environmentId),
  );
  const tandemListenEnabled = serverSettings?.tandemListenEnabled ?? prefEnabled;
  const tandemListenAutoSend = serverSettings?.tandemListenAutoSend ?? prefAutoSend;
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
