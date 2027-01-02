import { WS_METHODS } from "@t3tools/contracts/rpc";

import {
  createEnvironmentRpcQueryAtomFamily,
  type EnvironmentAtomRuntime,
} from "./runtime.ts";

export function createProvenanceEnvironmentAtoms(runtime: EnvironmentAtomRuntime) {
  const lookup = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:provenance:lookup",
    tag: WS_METHODS.provenanceLookup,
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
  });

  return {
    lookup,
  };
}
