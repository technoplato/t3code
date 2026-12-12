import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { View } from "react-native";

// RN Modals move native window focus and close the keyboard. Keep composer menus in-window.
type Entries = ReadonlyMap<number, ReactNode>;

interface OverlayPortalStore {
  readonly set: (key: number, node: ReactNode) => void;
  readonly delete: (key: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Entries;
}

function createOverlayPortalStore(): OverlayPortalStore {
  const entries = new Map<number, ReactNode>();
  const listeners = new Set<() => void>();
  let snapshot: Entries = new Map();

  const emit = () => {
    snapshot = new Map(entries);
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    set(key, node) {
      entries.set(key, node);
      emit();
    },
    delete(key) {
      entries.delete(key);
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
  };
}

let nextKey = 0;

function allocateKey() {
  return nextKey++;
}

const defaultStore = createOverlayPortalStore();
const OverlayPortalStoreContext = createContext<OverlayPortalStore>(defaultStore);

export function OverlayPortalProvider(props: { readonly children: ReactNode }) {
  const [store] = useState(createOverlayPortalStore);
  return (
    <OverlayPortalStoreContext.Provider value={store}>
      {props.children}
    </OverlayPortalStoreContext.Provider>
  );
}

export function OverlayPortal(props: { readonly children: ReactNode }) {
  const store = use(OverlayPortalStoreContext);
  const [key] = useState(allocateKey);

  // RN has no createPortal, so projecting into the out-of-tree host has to
  // happen after commit. No dependency array: re-project after every render so
  // the host always shows the current content (menus re-render while open —
  // drill-in, theme).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- projects children into the out-of-tree overlay host store after every commit
  useEffect(() => {
    store.set(key, props.children);
  });

  // Removal is unmount-only: deleting on every re-projection would move the
  // entry to the end of the map and restack it above overlays opened later.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes this entry from the overlay host store on unmount
  useEffect(
    () => () => {
      store.delete(key);
    },
    [key, store],
  );

  return null;
}

export function OverlayPortalHost() {
  const store = use(OverlayPortalStoreContext);
  const current = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  if (current.size === 0) {
    return null;
  }
  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      {[...current.entries()].map(([key, node]) => (
        <View key={key} pointerEvents="box-none" className="absolute inset-0">
          {node}
        </View>
      ))}
    </View>
  );
}
