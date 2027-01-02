import { toggleCaptainFold, type CaptainPreview } from "@t3tools/client-runtime/state/captain";
import { toggleThreadGroupCollapse } from "@t3tools/client-runtime/state/thread-groups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { foldableCaptainAtom } from "../../state/threads";
import type { SidebarSection } from "../Sidebar.logic";

const COLLAPSED_GROUPS_KEY = "t3code:sidebar:collapsed-groups";
const CollapsedGroupIds = Schema.Array(Schema.String);
const NO_COLLAPSED_GROUPS: ReadonlyArray<string> = [];

const readToggled = (): ReadonlySet<string> =>
  new Set(readLocalStorageValue(COLLAPSED_GROUPS_KEY, NO_COLLAPSED_GROUPS, CollapsedGroupIds));

const writeToggled = (update: (toggled: ReadonlyArray<string>) => ReadonlyArray<string>) =>
  writeLocalStorageValue(COLLAPSED_GROUPS_KEY, update, NO_COLLAPSED_GROUPS, CollapsedGroupIds);

/** The thread groups and captains toggled away from how they start. */
export const toggledSidebarGroupsAtom = Atom.make<ReadonlySet<string>>((get) => {
  get.addFinalizer(
    subscribeLocalStorageKey(COLLAPSED_GROUPS_KEY, () => get.setSelf(readToggled())),
  );
  return readToggled();
}).pipe(Atom.withLabel("sidebar-toggled-groups"));

export const toggleSidebarGroup = (section: SidebarSection, groupId: string) =>
  writeToggled((toggled) => toggleThreadGroupCollapse(toggled, section, groupId));

export const toggleSidebarCaptain = (captain: ScopedThreadRef, preview: CaptainPreview) =>
  writeToggled((toggled) => toggleCaptainFold(toggled, captain, preview));

/** Folds or unfolds the threads of the captain a thread belongs to. False with none to fold. */
export function toggleOpenCaptain(threadRef: ScopedThreadRef): boolean {
  const captain = appAtomRegistry.get(foldableCaptainAtom(threadRef));
  if (captain === null) return false;
  toggleSidebarCaptain(captain.ref, captain.preview);
  return true;
}
