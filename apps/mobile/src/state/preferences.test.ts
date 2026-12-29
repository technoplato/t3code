import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { vi } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RegistryContext } from "@effect/atom-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import { createMobilePreferencesState } from "./preferences";
import { useAtomCommand } from "./use-atom-command";
import * as MobilePreferences from "../persistence/mobile-preferences";

function makePreferencesState(
  service: Omit<MobilePreferences.MobilePreferencesStore["Service"], "update"> &
    Partial<Pick<MobilePreferences.MobilePreferencesStore["Service"], "update">>,
) {
  const completeService = MobilePreferences.MobilePreferencesStore.of({
    ...service,
    update:
      service.update ??
      ((transform) =>
        service.load.pipe(
          Effect.flatMap((current) => service.savePatch(transform(current))),
          Effect.mapError((cause) =>
            cause._tag === "MobilePreferencesSaveError"
              ? cause
              : new MobilePreferences.MobilePreferencesSaveError({ cause }),
          ),
        )),
  });
  return createMobilePreferencesState(
    Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, completeService)),
  );
}

describe("mobile preferences state", () => {
  it.effect("keeps both favorites when the React command sends updates before a render", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { modelFavorites: [] };
      const state = makePreferencesState({
        load: Effect.succeed(persisted),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
        update: (transform) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...transform(persisted) };
            return persisted;
          }),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      yield* AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      function useSavePreferences() {
        return useAtomCommand(state.savePreferences, { reportFailure: false });
      }
      const setters: Array<ReturnType<typeof useSavePreferences>> = [];
      function CaptureSetter() {
        setters.push(useSavePreferences());
        return null;
      }
      renderToString(
        createElement(RegistryContext.Provider, { value: registry }, createElement(CaptureSetter)),
      );
      const savePreferences = setters[0]!;
      const provider = ProviderInstanceId.make("codex");
      const first = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "astra" }],
        }),
      });
      const second = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "sol" }],
        }),
      });
      yield* Effect.promise(() => Promise.all([first, second]));

      expect(persisted.modelFavorites).toEqual([
        { provider, model: "astra" },
        { provider, model: "sol" },
      ]);

      yield* Effect.promise(() =>
        savePreferences({
          transform: (current) => ({
            modelFavorites: (current.modelFavorites ?? []).filter(
              (favorite) => favorite.model !== "astra",
            ),
          }),
        }),
      );
      expect(persisted.modelFavorites).toEqual([{ provider, model: "sol" }]);

      expect(persisted.streamingHapticsEnabled).toBeUndefined();
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: true }));
      expect(persisted.streamingHapticsEnabled).toBe(true);
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: false }));
      expect(persisted.streamingHapticsEnabled).toBe(false);

      unmountPreferences();
      registry.dispose();
    }),
  );

  it.effect(
    "keeps confirmedPreferencesViewAtom quiet during optimistic patches and failed saves",
    () =>
      Effect.gen(function* () {
        let persisted: MobilePreferences.Preferences = { notificationsOnlyWhenNeeded: true };
        const saveStarted = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        let failNext = false;
        const state = makePreferencesState({
          load: Effect.succeed(persisted),
          savePatch: (patch) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(saveStarted, undefined);
              yield* Deferred.await(gate);
              if (failNext) {
                return yield* new MobilePreferences.MobilePreferencesSaveError({
                  cause: new Error("disk full"),
                });
              }
              persisted = { ...persisted, ...patch };
              return persisted;
            }),
        });
        const registry = AtomRegistry.make();
        const unmountOptimistic = registry.mount(state.preferencesAtom);
        const unmountConfirmed = registry.mount(state.confirmedPreferencesViewAtom);
        yield* AtomRegistry.getResult(registry, state.confirmedPreferencesViewAtom, {
          suspendOnWaiting: true,
        });

        const confirmedSeen: Array<boolean | undefined> = [];
        const unsub = registry.subscribe(state.confirmedPreferencesViewAtom, (res) => {
          if (AsyncResult.isSuccess(res)) {
            confirmedSeen.push(res.value.notificationsOnlyWhenNeeded);
          }
        });

        const saveFiber = yield* Effect.forkChild(
          state.savePreferences.run(registry, { notificationsOnlyWhenNeeded: false }),
        );
        yield* Deferred.await(saveStarted);
        // Optimistic view already shows false while confirmed view remains true.
        const optimisticMidSave = registry.get(state.preferencesAtom);
        expect(AsyncResult.isSuccess(optimisticMidSave)).toBe(true);
        if (AsyncResult.isSuccess(optimisticMidSave)) {
          expect(optimisticMidSave.value.notificationsOnlyWhenNeeded).toBe(false);
        }
        expect(confirmedSeen).toEqual([]);

        // Fail the save: confirmed view must never emit the unconfirmed optimistic value.
        failNext = true;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.await(saveFiber);
        expect(confirmedSeen).toEqual([]);

        // Succeed a real save: confirmed view emits once with the persisted value.
        failNext = false;
        yield* state.savePreferences.run(registry, { notificationsOnlyWhenNeeded: false });
        expect(confirmedSeen).toEqual([false]);

        unsub();
        unmountConfirmed();
        unmountOptimistic();
        registry.dispose();
      }),
  );
});
