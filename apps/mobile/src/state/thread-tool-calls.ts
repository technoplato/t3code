import { useAtomValue } from "@effect/atom-react";
import type { ThreadToolCallExpansionPreference } from "@t3tools/client-runtime/work-log/thinking-visibility";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

interface MobileThreadToolCallsState {
  readonly overrideByThreadKey: Readonly<Record<string, boolean>>;
  readonly disclosureEpochByThreadKey: Readonly<Record<string, number>>;
  readonly globalDisclosureEpoch: number;
}

const INITIAL_STATE: MobileThreadToolCallsState = {
  overrideByThreadKey: {},
  disclosureEpochByThreadKey: {},
  globalDisclosureEpoch: 0,
};

export const mobileThreadToolCallsAtom = Atom.make<MobileThreadToolCallsState>(INITIAL_STATE).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-tool-calls"),
);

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

export function setMobileThreadToolCallsExpanded(
  threadKey: string,
  expanded: boolean,
  globalExpanded: boolean,
): void {
  appAtomRegistry.update(mobileThreadToolCallsAtom, (state) => ({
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

export function resetMobileThreadToolCallsExpanded(threadKey: string): void {
  appAtomRegistry.update(mobileThreadToolCallsAtom, (state) => ({
    ...state,
    overrideByThreadKey: omitKey(state.overrideByThreadKey, threadKey),
    disclosureEpochByThreadKey: bumpThreadEpoch(state.disclosureEpochByThreadKey, threadKey),
  }));
}

export function markMobileGlobalToolCallsChange(activeThreadKey?: string | null): void {
  appAtomRegistry.update(mobileThreadToolCallsAtom, (state) => ({
    ...state,
    overrideByThreadKey: activeThreadKey
      ? omitKey(state.overrideByThreadKey, activeThreadKey)
      : state.overrideByThreadKey,
    globalDisclosureEpoch: state.globalDisclosureEpoch + 1,
  }));
}

export function useMobileThreadToolCallExpansionPreference(
  threadKey: string | null,
): ThreadToolCallExpansionPreference {
  const state = useAtomValue(mobileThreadToolCallsAtom);
  const override = threadKey === null ? undefined : state.overrideByThreadKey[threadKey];
  return override === undefined ? { _tag: "inherit" } : { _tag: "override", expanded: override };
}

export function useMobileThreadToolCallDisclosureEpoch(threadKey: string | null): number {
  const state = useAtomValue(mobileThreadToolCallsAtom);
  return (
    state.globalDisclosureEpoch +
    (threadKey === null ? 0 : (state.disclosureEpochByThreadKey[threadKey] ?? 0))
  );
}
