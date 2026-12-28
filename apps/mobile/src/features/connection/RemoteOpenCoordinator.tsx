import { useAtomValue } from "@effect/atom-react";
import { shouldHandleRemoteOpenEvent } from "@t3tools/client-runtime/state/remote-open";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";

import { getCurrentMobileClientId } from "../../connection/background-activity";
import { environmentPresentations } from "../../state/presentation";
import { remoteOpenEnvironment } from "../../state/remoteOpen";

function EnvironmentRemoteOpenWatcher(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventResult = useAtomValue(
    remoteOpenEnvironment.eventsAtom({ environmentId: props.environmentId, input: {} }),
  );
  const latestEvent = AsyncResult.isSuccess(eventResult) ? eventResult.value : null;

  const handleEvent = useEffectEvent((event: typeof latestEvent) => {
    const clientId = getCurrentMobileClientId();
    if (!shouldHandleRemoteOpenEvent(event, clientId, seenEventIdsRef.current)) return;
    props.onOpenThread(event.environmentId, event.threadId);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to server-pushed remote-open events and navigates when targeted
  useEffect(() => {
    handleEvent(latestEvent);
  }, [latestEvent]);

  return null;
}

export function RemoteOpenCoordinator(props: {
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const connectedIds = [...presentations.entries()].flatMap(([environmentId, presentation]) =>
    presentation.connection.phase === "connected" ? [environmentId] : [],
  );

  return (
    <>
      {connectedIds.map((environmentId) => (
        <EnvironmentRemoteOpenWatcher
          key={environmentId}
          environmentId={environmentId}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </>
  );
}
