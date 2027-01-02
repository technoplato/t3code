import {
  NO_FOLDABLE_CAPTAIN_ATOM,
  toggleCaptainFold as toggleFold,
  type CaptainPreview,
} from "@t3tools/client-runtime/state/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { preferencesAtom, readPreferences, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { foldableCaptainAtom } from "./threads.ts";

// Its own atom, so a change to another preference does not build a new set for every captain.
const toggledGroupIdsAtom = Atom.make((get) => get(preferencesAtom).threadListToggledGroups);

/** The thread groups and captains toggled away from how they start. */
export const toggledGroupsAtom = Atom.make(
  (get): ReadonlySet<string> => new Set(get(toggledGroupIdsAtom)),
);

export function toggleCaptainFold(captain: ScopedThreadRef, preview: CaptainPreview): void {
  void savePreferences({
    threadListToggledGroups: toggleFold(
      readPreferences().threadListToggledGroups,
      captain,
      preview,
    ),
  });
}

/** Whether a thread belongs to a captain whose card has threads to fold. */
export const useCanFoldCaptain = (threadRef: ScopedThreadRef | null): boolean =>
  useAtomValue(
    threadRef ? foldableCaptainAtom(threadRef) : NO_FOLDABLE_CAPTAIN_ATOM,
    (captain) => captain !== null,
  );

export function toggleOpenCaptain(threadRef: ScopedThreadRef): void {
  const captain = appAtomRegistry.get(foldableCaptainAtom(threadRef));
  if (captain !== null) toggleCaptainFold(captain.ref, captain.preview);
}
