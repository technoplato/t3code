import type { RefObject } from "react";

import { readComposerDraft, setComposerDraftText } from "../../state/composerDrafts.ts";

export type DraftSelection = { readonly start: number; readonly end: number };

interface DraftLoader {
  /** The draft in the editor: the thread's, or that of a queued message being edited. */
  readonly draftKey: string;
  readonly replace: (text: string, start?: number, end?: number) => void;
  readonly selection: RefObject<DraftSelection | null>;
  readonly editor: RefObject<{
    readonly readDocument: () =>
      | { readonly text: string; readonly selectionStart: number; readonly selectionEnd: number }
      | null
      | undefined;
  } | null>;
}

// Dictation can outlive the composer that started it and finish in a reopened thread.
export const draftLoaders = new Map<string, DraftLoader>();

/** The thread's composer, unless it is showing another draft, such as a queued message's. */
function loaderShowing(draftKey: string): DraftLoader | undefined {
  const loader = draftLoaders.get(draftKey);
  return loader?.draftKey === draftKey ? loader : undefined;
}

/** The editor's text is newer than the saved draft while the user is typing. */
export function readLiveDraftText(draftKey: string): string {
  return (
    loaderShowing(draftKey)?.editor.current?.readDocument()?.text ??
    readComposerDraft(draftKey).text
  );
}

/** A mounted editor keeps its own text, so writing only the saved draft would be overwritten. */
export function commitLiveDraftText(
  draftKey: string,
  text: string,
  selection: DraftSelection,
): void {
  const loader = loaderShowing(draftKey);
  if (loader) loader.replace(text, selection.start, selection.end);
  else setComposerDraftText(draftKey, text);
}
