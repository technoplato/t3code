import type { ThreadArtifactFilter } from "@t3tools/client-runtime/thread-artifacts";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface ThreadArtifactsDialogRequest {
  readonly threadRef: ScopedThreadRef;
  readonly initialFilter?: ThreadArtifactFilter;
}

/** Which thread the filterable Artifacts & Media browser dialog is open for. */
export const threadArtifactsDialogAtom = Atom.make<ThreadArtifactsDialogRequest | null>(null).pipe(
  Atom.keepAlive,
);

export function openThreadArtifactsDialog(
  threadRef: ScopedThreadRef,
  initialFilter: ThreadArtifactFilter = "all",
): void {
  appAtomRegistry.set(threadArtifactsDialogAtom, {
    threadRef,
    initialFilter,
  });
}

export function closeThreadArtifactsDialog(): void {
  appAtomRegistry.set(threadArtifactsDialogAtom, null);
}
