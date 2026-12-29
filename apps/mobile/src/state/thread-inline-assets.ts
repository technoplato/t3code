import { useAtomValue } from "@effect/atom-react";
import type { ThreadInlineAssetsPreference } from "@t3tools/client-runtime/work-log/thinking-visibility";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

interface MobileThreadInlineAssetsState {
  readonly overrideByThreadKey: Readonly<Record<string, boolean>>;
  readonly disclosureEpochByThreadKey: Readonly<Record<string, number>>;
  readonly globalDisclosureEpoch: number;
}

const INITIAL_STATE: MobileThreadInlineAssetsState = {
  overrideByThreadKey: {},
  disclosureEpochByThreadKey: {},
  globalDisclosureEpoch: 0,
};

export const mobileThreadInlineAssetsAtom = Atom.make<MobileThreadInlineAssetsState>(
  INITIAL_STATE,
).pipe(Atom.keepAlive, Atom.withLabel("mobile:thread-inline-assets"));

function omitKey<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

function bumpThreadEpoch(
  epochs: Readonly<Record<string, number>>,
  threadKey: string,
): Readonly<Record<string, number>> {
  return {
    ...epochs,
    [threadKey]: (epochs[threadKey] ?? 0) + 1,
  };
}

export function setMobileThreadInlineAssetsExpanded(
  threadKey: string,
  expanded: boolean,
  globalExpanded: boolean,
): void {
  appAtomRegistry.update(mobileThreadInlineAssetsAtom, (state) => ({
    ...state,
    overrideByThreadKey:
      expanded === globalExpanded
        ? omitKey(state.overrideByThreadKey, threadKey)
        : state.overrideByThreadKey[threadKey] === expanded
          ? state.overrideByThreadKey
          : { ...state.overrideByThreadKey, [threadKey]: expanded },
    disclosureEpochByThreadKey: bumpThreadEpoch(state.disclosureEpochByThreadKey, threadKey),
  }));
}

export function resetMobileThreadInlineAssetsExpanded(threadKey: string): void {
  appAtomRegistry.update(mobileThreadInlineAssetsAtom, (state) => ({
    ...state,
    overrideByThreadKey: omitKey(state.overrideByThreadKey, threadKey),
    disclosureEpochByThreadKey: bumpThreadEpoch(state.disclosureEpochByThreadKey, threadKey),
  }));
}

export function markMobileGlobalInlineAssetsChange(activeThreadKey?: string | null): void {
  appAtomRegistry.update(mobileThreadInlineAssetsAtom, (state) => ({
    ...state,
    overrideByThreadKey: activeThreadKey
      ? omitKey(state.overrideByThreadKey, activeThreadKey)
      : state.overrideByThreadKey,
    globalDisclosureEpoch: state.globalDisclosureEpoch + 1,
  }));
}

export function useMobileThreadInlineAssetsPreference(
  threadKey: string | null,
): ThreadInlineAssetsPreference {
  const state = useAtomValue(mobileThreadInlineAssetsAtom);
  const override = threadKey === null ? undefined : state.overrideByThreadKey[threadKey];
  return override === undefined ? { _tag: "inherit" } : { _tag: "override", expanded: override };
}

export function useMobileThreadInlineAssetsDisclosureEpoch(threadKey: string | null): number {
  const state = useAtomValue(mobileThreadInlineAssetsAtom);
  return (
    state.globalDisclosureEpoch +
    (threadKey === null ? 0 : (state.disclosureEpochByThreadKey[threadKey] ?? 0))
  );
}
