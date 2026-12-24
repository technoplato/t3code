import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  decodeStoredThinkingVisibility,
  type ThreadThinkingPreference,
} from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThinkingVisibility } from "@t3tools/contracts/settings";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { updateClientSettings } from "./hooks/useSettings";
import { resolveStorage } from "./lib/storage";

const THREAD_THINKING_STORAGE_KEY = "t3code:thread-thinking:v1";

interface ThreadThinkingStoreState {
  overrideByThreadKey: Record<string, ThinkingVisibility>;
  disclosureEpochByThreadKey: Record<string, number>;
  globalDisclosureEpoch: number;
  setThreadThinkingVisibility: (
    ref: ScopedThreadRef,
    visibility: ThinkingVisibility,
    globalDefault: ThinkingVisibility,
  ) => void;
  resetThreadThinkingVisibility: (ref: ScopedThreadRef) => void;
  markGlobalChange: (activeThreadRef?: ScopedThreadRef | null) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

function bumpThreadEpoch(
  epochs: Record<string, number>,
  threadKey: string,
): Record<string, number> {
  return {
    ...epochs,
    [threadKey]: (epochs[threadKey] ?? 0) + 1,
  };
}

function normalizePersistedOverrides(raw: unknown): Record<string, ThinkingVisibility> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const next: Record<string, ThinkingVisibility> = {};
  for (const [key, value] of Object.entries(raw)) {
    const decoded = decodeStoredThinkingVisibility(value);
    if (decoded !== undefined) {
      next[key] = decoded;
    }
  }
  return next;
}

export const useThreadThinkingStore = create<ThreadThinkingStoreState>()(
  persist(
    (set) => ({
      overrideByThreadKey: {},
      disclosureEpochByThreadKey: {},
      globalDisclosureEpoch: 0,
      setThreadThinkingVisibility: (ref, visibility, globalDefault) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const nextOverrides =
            visibility === globalDefault
              ? omitKey(state.overrideByThreadKey, threadKey)
              : state.overrideByThreadKey[threadKey] === visibility
                ? state.overrideByThreadKey
                : { ...state.overrideByThreadKey, [threadKey]: visibility };
          return {
            overrideByThreadKey: nextOverrides,
            disclosureEpochByThreadKey: bumpThreadEpoch(
              state.disclosureEpochByThreadKey,
              threadKey,
            ),
          };
        }),
      resetThreadThinkingVisibility: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          return {
            overrideByThreadKey: omitKey(state.overrideByThreadKey, threadKey),
            disclosureEpochByThreadKey: bumpThreadEpoch(
              state.disclosureEpochByThreadKey,
              threadKey,
            ),
          };
        }),
      markGlobalChange: (activeThreadRef) =>
        set((state) => {
          const activeKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
          return {
            overrideByThreadKey:
              activeKey === null
                ? state.overrideByThreadKey
                : omitKey(state.overrideByThreadKey, activeKey),
            globalDisclosureEpoch: state.globalDisclosureEpoch + 1,
          };
        }),
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const overrideByThreadKey = omitKey(state.overrideByThreadKey, threadKey);
          const disclosureEpochByThreadKey = omitKey(state.disclosureEpochByThreadKey, threadKey);
          if (
            overrideByThreadKey === state.overrideByThreadKey &&
            disclosureEpochByThreadKey === state.disclosureEpochByThreadKey
          ) {
            return state;
          }
          return { overrideByThreadKey, disclosureEpochByThreadKey };
        }),
    }),
    {
      name: THREAD_THINKING_STORAGE_KEY,
      version: 2,
      migrate: (persistedState) => {
        const record =
          typeof persistedState === "object" && persistedState !== null
            ? (persistedState as { overrideByThreadKey?: unknown })
            : {};
        return {
          overrideByThreadKey: normalizePersistedOverrides(record.overrideByThreadKey),
        };
      },
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        overrideByThreadKey: state.overrideByThreadKey,
      }),
    },
  ),
);

export function useThreadThinkingPreference(ref: ScopedThreadRef | null): ThreadThinkingPreference {
  const threadKey = ref ? scopedThreadKey(ref) : null;
  const override = useThreadThinkingStore((state) =>
    threadKey === null ? undefined : state.overrideByThreadKey[threadKey],
  );
  return override === undefined ? { _tag: "inherit" } : { _tag: "override", visibility: override };
}

export function useThreadThinkingDisclosureEpoch(ref: ScopedThreadRef | null): number {
  const threadKey = ref ? scopedThreadKey(ref) : null;
  return useThreadThinkingStore(
    (state) =>
      state.globalDisclosureEpoch +
      (threadKey === null ? 0 : (state.disclosureEpochByThreadKey[threadKey] ?? 0)),
  );
}

export function setGlobalThinkingVisibility(
  visibility: ThinkingVisibility,
  activeThreadRef?: ScopedThreadRef | null,
): void {
  useThreadThinkingStore.getState().markGlobalChange(activeThreadRef);
  updateClientSettings({
    thinkingVisibility: visibility,
    expandThinkingByDefault: visibility === "expanded",
  });
}
