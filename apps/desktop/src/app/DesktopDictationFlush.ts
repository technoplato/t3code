import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type * as Electron from "electron";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { FLUSH_ACTIVE_DICTATION_CHANNEL } from "../ipc/channels.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

/** Bounded grace window before quitting so active dictation flushes and auto-transcribes into drafts. */
export const DICTATION_FLUSH_TIMEOUT = Duration.seconds(6);

export class DesktopDictationFlush extends Context.Service<
  DesktopDictationFlush,
  {
    readonly setRendererReady: (ready: boolean, senderId?: number) => Effect.Effect<void>;
    readonly complete: (requestId: string) => Effect.Effect<void>;
    readonly flushActiveDictation: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopDictationFlush") {}

const { logInfo, logWarning } = makeComponentLogger("desktop-dictation-flush");

export const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const readySenders = new Set<number>();
  const pending = new Map<string, Deferred.Deferred<void>>();
  let requestSeq = 0;

  const resolveRequest = (requestId: string) => {
    const deferred = pending.get(requestId);
    if (!deferred) return Effect.void;
    pending.delete(requestId);
    return Deferred.succeed(deferred, undefined).pipe(Effect.asVoid);
  };

  return DesktopDictationFlush.of({
    setRendererReady: Effect.fn("DesktopDictationFlush.setRendererReady")(
      function* (ready, senderId) {
        if (senderId === undefined) return;
        yield* Effect.sync(() => {
          if (ready) readySenders.add(senderId);
          else readySenders.delete(senderId);
        });
      },
    ),

    complete: Effect.fn("DesktopDictationFlush.complete")(function* (requestId) {
      yield* resolveRequest(requestId);
    }),

    flushActiveDictation: Effect.gen(function* () {
      const windows = yield* electronWindow.appWindows;
      const targets: Electron.BrowserWindow[] = [];
      for (const candidate of windows) {
        if (candidate.isDestroyed() || candidate.webContents.isDestroyed()) continue;
        if (readySenders.has(candidate.webContents.id)) {
          targets.push(candidate);
        }
      }
      if (targets.length === 0) return;

      const waitEffects: Effect.Effect<void>[] = [];
      for (const target of targets) {
        const requestId = `dictation-flush-${++requestSeq}`;
        const deferred = yield* Deferred.make<void>();
        pending.set(requestId, deferred);

        const cleanupListeners: Array<() => void> = [];
        const onWindowGone = () => {
          readySenders.delete(target.webContents.id);
          pending.delete(requestId);
          Deferred.doneUnsafe(deferred, Effect.void);
        };
        const sent = yield* Effect.sync(() => {
          if (target.isDestroyed() || target.webContents.isDestroyed()) {
            return false;
          }
          target.once("closed", onWindowGone);
          target.webContents.once("destroyed", onWindowGone);
          target.webContents.once("render-process-gone", onWindowGone);
          cleanupListeners.push(() => {
            if (!target.isDestroyed()) {
              target.removeListener("closed", onWindowGone);
            }
            if (!target.webContents.isDestroyed()) {
              target.webContents.removeListener("destroyed", onWindowGone);
              target.webContents.removeListener("render-process-gone", onWindowGone);
            }
          });
          target.webContents.send(FLUSH_ACTIVE_DICTATION_CHANNEL, requestId);
          return true;
        }).pipe(
          Effect.catchCause((cause) =>
            logWarning("failed to request active dictation flush from renderer", {
              requestId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );

        if (!sent) {
          pending.delete(requestId);
          for (const detach of cleanupListeners) detach();
          continue;
        }

        waitEffects.push(
          Deferred.await(deferred).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                pending.delete(requestId);
                for (const detach of cleanupListeners) detach();
              }),
            ),
          ),
        );
      }

      if (waitEffects.length === 0) return;

      const result = yield* Effect.all(waitEffects, { concurrency: "unbounded" }).pipe(
        Effect.asVoid,
        Effect.timeoutOption(DICTATION_FLUSH_TIMEOUT),
      );
      if (Option.isNone(result)) {
        yield* logWarning("timed out waiting for active dictation flush before quit", {
          timeoutMs: Duration.toMillis(DICTATION_FLUSH_TIMEOUT),
        });
      } else {
        yield* logInfo("active dictation flush completed before quit");
      }

      // Ensure IndexedDB and localStorage writes committed during the flush hit disk before exit.
      for (const target of targets) {
        yield* Effect.sync(() => {
          if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
            target.webContents.session.flushStorageData();
          }
        }).pipe(Effect.ignoreCause);
      }
    }).pipe(Effect.withSpan("desktop.dictationFlush.flushActiveDictation")),
  });
});

export const layer = Layer.effect(DesktopDictationFlush, make);

export const layerNoop = Layer.succeed(DesktopDictationFlush, {
  setRendererReady: Effect.fn("DesktopDictationFlush.setRendererReady")(function* () {}),
  complete: Effect.fn("DesktopDictationFlush.complete")(function* () {}),
  flushActiveDictation: Effect.void,
});
