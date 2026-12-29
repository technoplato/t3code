import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface ThreadShareDialogRequest {
  readonly threadRef: ScopedThreadRef;
  readonly messageId?: MessageId | null;
  readonly initialTab?: "share" | "manage";
}

/** Which thread (and optional anchored message) the self-hosted share dialog is open for. */
export const threadShareDialogAtom = Atom.make<ThreadShareDialogRequest | null>(null).pipe(
  Atom.keepAlive,
);

export function openThreadShareDialog(
  threadRef: ScopedThreadRef,
  messageId: MessageId | null = null,
): void {
  appAtomRegistry.set(threadShareDialogAtom, {
    threadRef,
    messageId,
    initialTab: "share",
  });
}

export function openThreadShareManager(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(threadShareDialogAtom, {
    threadRef,
    messageId: null,
    initialTab: "manage",
  });
}
