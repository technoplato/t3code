import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { applyMessageMomentsStreamEvent, EMPTY_MESSAGE_MOMENTS_MAP } from "../provenance.ts";
import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createProvenanceEnvironmentAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const lookup = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:provenance:lookup",
    tag: WS_METHODS.provenanceLookup,
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
  });

  const files = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:provenance:files",
    tag: WS_METHODS.provenanceFiles,
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
  });

  const messageMoments = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:provenance:messageMoments",
    tag: WS_METHODS.provenanceMessageMoments,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
  });

  const messageMomentsLive = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:provenance:messageMomentsLive",
    tag: WS_METHODS.provenanceSubscribeMessageMoments,
    idleTtlMs: 60_000,
    transform: (stream) =>
      stream.pipe(
        Stream.scan(() => EMPTY_MESSAGE_MOMENTS_MAP, applyMessageMomentsStreamEvent),
        Stream.drop(1),
      ),
  });

  return {
    lookup,
    files,
    messageMoments,
    messageMomentsLive,
  };
}
