import { createProvenanceEnvironmentAtoms } from "@t3tools/client-runtime/state/provenance";

import { connectionAtomRuntime } from "../connection/runtime";

export const provenanceEnvironment = createProvenanceEnvironmentAtoms(connectionAtomRuntime);
