import { toggleCaptainFold, type CaptainPreview } from "@t3tools/client-runtime/state/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import { useAtomCommand } from "./use-atom-command";

const NO_TOGGLED_GROUPS: readonly string[] = [];

// Its own atom, so a change to another preference does not build a new set for every captain.
const toggledGroupIdsAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences)
    ? (preferences.value.threadListToggledGroups ?? NO_TOGGLED_GROUPS)
    : NO_TOGGLED_GROUPS;
}).pipe(Atom.withLabel("mobile-toggled-group-ids"));

/** The thread groups and captains toggled away from how they start. */
export const toggledGroupsAtom = Atom.make(
  (get): ReadonlySet<string> => new Set(get(toggledGroupIdsAtom)),
).pipe(Atom.withLabel("mobile-toggled-groups"));

/** Folds or unfolds the threads on a captain's card. */
export function useToggleCaptainFold() {
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (captain: ScopedThreadRef, preview: CaptainPreview) => {
    void savePreferences({
      transform: (current) => ({
        threadListToggledGroups: toggleCaptainFold(
          current.threadListToggledGroups ?? NO_TOGGLED_GROUPS,
          captain,
          preview,
        ),
      }),
    });
  };
}
