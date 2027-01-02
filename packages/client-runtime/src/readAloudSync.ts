import {
  AuthSettingsWriteScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  resolveSyncedReadAloudSettings,
  stampReadAloudSettings,
  type ResolvedReadAloudSettings,
} from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "./connection/model.ts";
import {
  enableReadAloudSettings,
  toggleReadAloudSettings,
  type ActiveReadAloudProvider,
} from "./readAloud.ts";

/** One copy of the read-aloud choice: this device's, or a connected environment's. */
export interface ReadAloudCopy {
  readonly settings: ReadAloudSettings | null;
  readonly updatedAt: number;
}

export interface ReadAloudSyncTarget extends ReadAloudCopy {
  readonly environmentId: EnvironmentId;
  /** Counts the environment's connections, so a write that a drop lost is sent again. */
  readonly generation: number;
  readonly canWrite: boolean;
}

/** The connected environments' copies, in catalog order. */
export function createReadAloudSyncTargetsAtom(sources: {
  readonly catalogValueAtom: Atom.Atom<{ readonly entries: ReadonlyMap<EnvironmentId, unknown> }>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, unknown>>;
  readonly settingsValueAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<Pick<ServerSettings, "readAloud" | "readAloudUpdatedAt"> | null>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
}): Atom.Atom<ReadonlyArray<ReadAloudSyncTarget>> {
  return Atom.make((get) =>
    [...get(sources.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
      const connection = AsyncResult.getOrElse(get(sources.stateAtom(environmentId)), () => null);
      const settings = get(sources.settingsValueAtom(environmentId));
      if (connection?.phase !== "connected" || settings === null) return [];
      const result = get(sources.sessionStateAtom(environmentId));
      const session = AsyncResult.getOrElse(result, () => null);
      return [
        {
          environmentId,
          generation: connection.generation,
          canWrite:
            result._tag !== "Failure" &&
            session !== null &&
            sessionGrantsScope(session, AuthSettingsWriteScope),
          settings: settings.readAloud,
          updatedAt: settings.readAloudUpdatedAt,
        },
      ];
    }),
  ).pipe(Atom.withLabel("read-aloud-sync-targets"));
}

/**
 * Keeps one read-aloud choice on this device and every connected environment; the newest save
 * wins. Each client supplies where its own copy lives.
 */
export function createReadAloudSettingsSync(options: {
  /** This device's copy, or null until it has loaded. */
  readonly readLocal: () => ReadAloudCopy | null;
  /** Settles once `readLocal` returns the copy, or once saving it failed. */
  readonly writeLocal: (copy: ResolvedReadAloudSettings) => Promise<unknown>;
  readonly readTargets: () => ReadonlyArray<ReadAloudSyncTarget>;
  /** Whether the environment took the copy. */
  readonly writeTarget: (
    environmentId: EnvironmentId,
    copy: ResolvedReadAloudSettings,
  ) => Promise<boolean>;
  /** Called when read aloud goes off, here or on another device. */
  readonly onOff: () => void;
  /** Each calls its listener when this device's copy or the targets change. */
  readonly changes: ReadonlyArray<(listener: () => void) => () => void>;
}) {
  // A save that `readLocal` does not return yet, so a second one right after builds on it.
  let unsaved: ResolvedReadAloudSettings | null = null;
  let rememberedProvider: ActiveReadAloudProvider | null = null;
  let wasOff: boolean | undefined;
  // What each environment was last sent, in flight or taken. A failed write leaves it, so the
  // next change or connection sends again.
  const sent = new Map<EnvironmentId, string>();

  const local = () => {
    const saved = options.readLocal();
    return unsaved !== null && unsaved.updatedAt > (saved?.updatedAt ?? 0) ? unsaved : saved;
  };
  const resolve = () => {
    const resolved = resolveSyncedReadAloudSettings({
      local: local(),
      synced: options.readTargets(),
    });
    if (resolved.settings.provider !== "off") rememberedProvider = resolved.settings.provider;
    return resolved;
  };
  const push = (copy: ResolvedReadAloudSettings) => {
    for (const target of options.readTargets()) {
      if (!target.canWrite) continue;
      if (target.settings !== null && target.updatedAt >= copy.updatedAt) continue;
      const { environmentId } = target;
      const key = `${target.generation}:${copy.updatedAt}`;
      if (sent.get(environmentId) === key) continue;
      sent.set(environmentId, key);
      const failed = () => {
        if (sent.get(environmentId) === key) sent.delete(environmentId);
      };
      void options.writeTarget(environmentId, copy).then((taken) => {
        if (!taken) failed();
      }, failed);
    }
  };
  const save = (patch: Partial<ReadAloudSettings>): ResolvedReadAloudSettings => {
    const current = resolve();
    const copy = stampReadAloudSettings({ ...current.settings, ...patch }, current.updatedAt);
    if (copy.settings.provider !== "off") rememberedProvider = copy.settings.provider;
    unsaved = copy;
    const settled = () => {
      if (unsaved === copy) unsaved = null;
    };
    void options.writeLocal(copy).then(settled, settled);
    push(copy);
    return copy;
  };
  const reconcile = () => {
    const saved = local();
    if (saved === null) return;
    const resolved = resolve();
    const off = resolved.settings.provider === "off";
    if (off && wasOff === false) options.onOff();
    wasOff = off;
    if (
      resolved.source === "synced" &&
      (resolved.updatedAt > saved.updatedAt || !Equal.equals(resolved.settings, saved.settings))
    ) {
      void options.writeLocal(resolved).catch(() => {});
    }
    // Defaults nobody chose stay unsent.
    if (
      resolved.updatedAt > 0 ||
      resolved.source === "synced" ||
      !Equal.equals(resolved.settings, DEFAULT_READ_ALOUD_SETTINGS)
    ) {
      push(resolved);
    }
  };
  return {
    read: resolve,
    save,
    /** Turns read aloud off, or back on with the provider it last had. */
    toggle(): ResolvedReadAloudSettings {
      const next = toggleReadAloudSettings(resolve().settings, rememberedProvider);
      if (next.provider === "off") options.onOff();
      return save(next);
    },
    /** The settings to read with now, turning read aloud on first if it was off. */
    enable(): ReadAloudSettings {
      const { settings } = resolve();
      return settings.provider === "off"
        ? save(enableReadAloudSettings(settings, rememberedProvider)).settings
        : settings;
    },
    start(): () => void {
      const unsubscribes = options.changes.map((subscribe) => subscribe(reconcile));
      reconcile();
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
  };
}
