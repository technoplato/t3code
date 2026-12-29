import { useAtomValue } from "@effect/atom-react";
import type { ThreadThinkingPreference } from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

interface MobileThreadThinkingState {
  readonly overrideByThreadKey: Readonly<Record<string, ThinkingVisibility>>;
  readonly disclosureEpochByThreadKey: Readonly<Record<string, number>>;
  readonly globalDisclosureEpoch: number;
}

const INITIAL_STATE: MobileThreadThinkingState = {
  overrideByThreadKey: {},
  disclosureEpochByThreadKey: {},
  globalDisclosureEpoch: 0,
};

export const mobileThreadThinkingAtom = Atom.make<MobileThreadThinkingState>(INITIAL_STATE).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-thinking"),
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

export function setMobileThreadThinkingVisibility(
  threadKey: string,
  visibility: ThinkingVisibility,
  globalVisibility: ThinkingVisibility,
): void {
  appAtomRegistry.update(mobileThreadThinkingAtom, (state) => ({
    ...state,
    overrideByThreadKey:
      visibility === globalVisibility
        ? omitKey(state.overrideByThreadKey, threadKey)
        : state.overrideByThreadKey[threadKey] === visibility
          ? state.overrideByThreadKey
          : { ...state.overrideByThreadKey, [threadKey]: visibility },
    disclosureEpochByThreadKey: bumpThreadEpoch(state.disclosureEpochByThreadKey, threadKey),
  }));
}

export function resetMobileThreadThinkingVisibility(threadKey: string): void {
  appAtomRegistry.update(mobileThreadThinkingAtom, (state) => ({
    ...state,
    overrideByThreadKey: omitKey(state.overrideByThreadKey, threadKey),
    disclosureEpochByThreadKey: bumpThreadEpoch(state.disclosureEpochByThreadKey, threadKey),
  }));
}

export function markMobileGlobalThinkingChange(activeThreadKey?: string | null): void {
  appAtomRegistry.update(mobileThreadThinkingAtom, (state) => ({
    ...state,
    overrideByThreadKey: activeThreadKey
      ? omitKey(state.overrideByThreadKey, activeThreadKey)
      : state.overrideByThreadKey,
    globalDisclosureEpoch: state.globalDisclosureEpoch + 1,
  }));
}

export function useMobileThreadThinkingPreference(
  threadKey: string | null,
): ThreadThinkingPreference {
  const state = useAtomValue(mobileThreadThinkingAtom);
  const override = threadKey === null ? undefined : state.overrideByThreadKey[threadKey];
  return override === undefined ? { _tag: "inherit" } : { _tag: "override", visibility: override };
}

export function useMobileThreadThinkingDisclosureEpoch(threadKey: string | null): number {
  const state = useAtomValue(mobileThreadThinkingAtom);
  return (
    state.globalDisclosureEpoch +
    (threadKey === null ? 0 : (state.disclosureEpochByThreadKey[threadKey] ?? 0))
  );
}
