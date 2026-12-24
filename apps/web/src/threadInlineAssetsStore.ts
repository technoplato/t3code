import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadInlineAssetsPreference } from "@t3tools/client-runtime/work-log/thinking-visibility";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { updateClientSettings } from "./hooks/useSettings";
import { resolveStorage } from "./lib/storage";

const THREAD_INLINE_ASSETS_STORAGE_KEY = "t3code:thread-inline-assets:v1";

interface ThreadInlineAssetsStoreState {
  overrideByThreadKey: Record<string, boolean>;
  disclosureEpochByThreadKey: Record<string, number>;
  globalDisclosureEpoch: number;
  setThreadInlineAssetsExpanded: (
    ref: ScopedThreadRef,
    expanded: boolean,
    globalDefault: boolean,
  ) => void;
  resetThreadInlineAssetsExpanded: (ref: ScopedThreadRef) => void;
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

function normalizePersistedOverrides(raw: unknown): Record<string, boolean> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const next: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "boolean") {
      next[key] = value;
    }
  }
  return next;
}

export const useThreadInlineAssetsStore = create<ThreadInlineAssetsStoreState>()(
  persist(
    (set) => ({
      overrideByThreadKey: {},
      disclosureEpochByThreadKey: {},
      globalDisclosureEpoch: 0,
      setThreadInlineAssetsExpanded: (ref, expanded, globalDefault) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const nextOverrides =
            expanded === globalDefault
              ? omitKey(state.overrideByThreadKey, threadKey)
              : state.overrideByThreadKey[threadKey] === expanded
                ? state.overrideByThreadKey
                : { ...state.overrideByThreadKey, [threadKey]: expanded };
          return {
            overrideByThreadKey: nextOverrides,
            disclosureEpochByThreadKey: bumpThreadEpoch(
              state.disclosureEpochByThreadKey,
              threadKey,
            ),
          };
        }),
      resetThreadInlineAssetsExpanded: (ref) =>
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
      name: THREAD_INLINE_ASSETS_STORAGE_KEY,
      version: 1,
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

export function useThreadInlineAssetsPreference(
  ref: ScopedThreadRef | null,
): ThreadInlineAssetsPreference {
  const threadKey = ref ? scopedThreadKey(ref) : null;
  const override = useThreadInlineAssetsStore((state) =>
    threadKey === null ? undefined : state.overrideByThreadKey[threadKey],
  );
  return override === undefined ? { _tag: "inherit" } : { _tag: "override", expanded: override };
}

export function setGlobalInlineAssetsExpanded(
  expanded: boolean,
  activeThreadRef?: ScopedThreadRef | null,
): void {
  useThreadInlineAssetsStore.getState().markGlobalChange(activeThreadRef);
  updateClientSettings({ expandInlineAssetsByDefault: expanded });
}
