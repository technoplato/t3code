import { useAtomValue } from "@effect/atom-react";
import { shouldHandleRemoteOpenEvent } from "@t3tools/client-runtime/state/remote-open";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";

import { getBackgroundActivityClientId } from "../lib/backgroundActivityReporter";
import { environmentPresentations } from "../state/presentation";
import { remoteOpenEnvironment } from "../state/remoteOpen";
import { buildThreadRouteParams } from "../threadRoutes";

function EnvironmentRemoteOpenWatcher(props: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventResult = useAtomValue(
    remoteOpenEnvironment.eventsAtom({ environmentId: props.environmentId, input: {} }),
  );
  const latestEvent = AsyncResult.isSuccess(eventResult) ? eventResult.value : null;

  const handleEvent = useEffectEvent((event: typeof latestEvent) => {
    const clientId = getBackgroundActivityClientId();
    if (!shouldHandleRemoteOpenEvent(event, clientId, seenEventIdsRef.current)) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: event.environmentId,
        threadId: event.threadId,
      }),
    }).catch(() => undefined);
    void window.desktopBridge?.revealWindow().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to server-pushed remote-open events and navigates the router when targeted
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
