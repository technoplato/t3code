import { useAtomValue } from "@effect/atom-react";
import { shouldHandleRemoteOpenEvent } from "@t3tools/client-runtime/state/remote-open";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";

import { currentNitroClientId } from "../../connection/backgroundActivity.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { remoteOpenEnvironment } from "../../state/remoteOpen.ts";

function EnvironmentRemoteOpenWatcher(props: { readonly environmentId: EnvironmentId }) {
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventResult = useAtomValue(
    remoteOpenEnvironment.eventsAtom({ environmentId: props.environmentId, input: {} }),
  );
  const latestEvent = AsyncResult.isSuccess(eventResult) ? eventResult.value : null;

  const handleEvent = useEffectEvent((event: typeof latestEvent) => {
    const clientId = currentNitroClientId();
    if (!shouldHandleRemoteOpenEvent(event, clientId, seenEventIdsRef.current)) return;
    openAppLink({
      kind: "thread",
      environmentId: event.environmentId,
      threadId: event.threadId,
    });
  });

  useEffect(() => {
    handleEvent(latestEvent);
  }, [latestEvent]);

  return null;
}

export function RemoteOpenCoordinator() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedIds = [...presentations.entries()].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" ? [environmentId] : [],
  );

  return (
    <>
      {connectedIds.map((environmentId) => (
        <EnvironmentRemoteOpenWatcher key={environmentId} environmentId={environmentId} />
      ))}
    </>
  );
}
