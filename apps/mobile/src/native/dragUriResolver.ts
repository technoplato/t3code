import { requireOptionalNativeModule } from "expo";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

export type MobileLazyDragUriResolver = (target: string) => Promise<string | null>;

interface RequestDragUriPayload {
  readonly requestId: string;
  readonly resolverId: string;
  readonly target: string;
}

interface T3NativeControlsDragModule {
  readonly addListener?: (
    eventName: "requestDragUri",
    listener: (event: RequestDragUriPayload) => void,
  ) => { remove(): void };
  readonly completeDragUriRequest?: (
    requestId: string,
    uri: string | null,
    errorMessage: string | null,
  ) => Promise<void>;
}

const nativeControls =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<T3NativeControlsDragModule>("T3NativeControls")
    : null;

const resolvers = new Map<string, MobileLazyDragUriResolver>();
let subscription: { remove(): void } | null = null;

function ensureListenerInstalled(): void {
  if (subscription !== null || typeof nativeControls?.addListener !== "function") {
    return;
  }
  subscription = nativeControls.addListener("requestDragUri", (event) => {
    const complete = nativeControls?.completeDragUriRequest;
    if (typeof complete !== "function") return;
    const resolver = resolvers.get(event.resolverId);
    if (!resolver) {
      void complete(event.requestId, null, "Drag resolver is no longer mounted.");
      return;
    }
    void resolver(event.target)
      .then(
        (uri) =>
          complete(
            event.requestId,
            uri && uri.trim().length > 0 ? uri.trim() : null,
            uri ? null : "Unable to mint asset URL for drag.",
          ),
        (error: unknown) =>
          complete(
            event.requestId,
            null,
            error instanceof Error ? error.message : "Unable to resolve drag URL.",
          ),
      )
      .catch(() => undefined);
  });
}

export function registerMobileDragUriResolver(
  resolverId: string,
  resolver: MobileLazyDragUriResolver,
): () => void {
  ensureListenerInstalled();
  resolvers.set(resolverId, resolver);
  return () => {
    if (resolvers.get(resolverId) === resolver) {
      resolvers.delete(resolverId);
    }
    if (resolvers.size === 0 && subscription !== null) {
      subscription.remove();
      subscription = null;
    }
  };
}

export function useMobileDragUriResolver(
  resolver: MobileLazyDragUriResolver | null | undefined,
): string | null {
  const id = useId();
  const resolverRef = useRef(resolver);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registered native callback pointing at the latest render's resolver without re-subscribing
  useLayoutEffect(() => {
    resolverRef.current = resolver;
  });
  const enabled = Platform.OS === "ios" && resolver != null && nativeControls !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers and tears down the native drag URI resolver for the lifetime of this surface
  useEffect(() => {
    if (!enabled) return;
    return registerMobileDragUriResolver(id, async (target) => {
      const current = resolverRef.current;
      return current ? await current(target) : null;
    });
  }, [enabled, id]);
  return enabled ? id : null;
}
