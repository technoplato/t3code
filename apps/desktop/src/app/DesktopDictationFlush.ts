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
    readonly setRendererReady: (ready: boolean, senderId: number) => Effect.Effect<void>;
    /** Ignored unless it comes from the page the request went to. */
    readonly complete: (requestId: string, senderId: number) => Effect.Effect<void>;
    readonly flushActiveDictation: Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopDictationFlush") {}

const { logInfo, logWarning } = makeComponentLogger("desktop-dictation-flush");

export const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const readySenders = new Set<number>();
  const watchedSenders = new Set<number>();
  const pending = new Map<
    string,
    { readonly senderId: number; readonly done: Deferred.Deferred<void> }
  >();
  let requestSeq = 0;

  const reachableContents = electronWindow.appWindows.pipe(
    Effect.map((windows) =>
      windows
        .filter((window) => !window.isDestroyed() && !window.webContents.isDestroyed())
        .map((window) => window.webContents),
    ),
  );

  // The page that said it was ready is gone, so neither it nor its unanswered requests count.
  const forgetSender = (senderId: number) => {
    readySenders.delete(senderId);
    for (const request of pending.values()) {
      if (request.senderId === senderId) Deferred.doneUnsafe(request.done, Effect.void);
    }
  };

  const watchSender = (contents: Electron.WebContents) => {
    const senderId = contents.id;
    if (watchedSenders.has(senderId)) return;
    watchedSenders.add(senderId);
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) forgetSender(senderId);
    });
    contents.on("render-process-gone", () => forgetSender(senderId));
    contents.once("destroyed", () => {
      watchedSenders.delete(senderId);
      forgetSender(senderId);
    });
  };

  return DesktopDictationFlush.of({
    setRendererReady: Effect.fn("DesktopDictationFlush.setRendererReady")(
      function* (ready, senderId) {
        if (!ready) {
          readySenders.delete(senderId);
          return;
        }
        const contents = (yield* reachableContents).find(({ id }) => id === senderId);
        if (!contents) return;
        watchSender(contents);
        readySenders.add(senderId);
      },
    ),

    complete: Effect.fn("DesktopDictationFlush.complete")(function* (requestId, senderId) {
      const request = pending.get(requestId);
      if (!request || request.senderId !== senderId) return;
      yield* Deferred.succeed(request.done, undefined);
    }),

    flushActiveDictation: Effect.gen(function* () {
      const targets = (yield* reachableContents).filter(({ id }) => readySenders.has(id));
      if (targets.length === 0) return;

      const waits: Effect.Effect<void>[] = [];
      for (const target of targets) {
        const requestId = `dictation-flush-${++requestSeq}`;
        const done = yield* Deferred.make<void>();
        pending.set(requestId, { senderId: target.id, done });
        const sent = yield* Effect.sync(() =>
          target.send(FLUSH_ACTIVE_DICTATION_CHANNEL, requestId),
        ).pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            logWarning("failed to request active dictation flush from renderer", {
              requestId,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
        const forget = Effect.sync(() => pending.delete(requestId));
        if (sent) waits.push(Deferred.await(done).pipe(Effect.ensuring(forget)));
        else yield* forget;
      }
      if (waits.length === 0) return;

      const result = yield* Effect.all(waits, { concurrency: "unbounded" }).pipe(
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
          if (!target.isDestroyed()) target.session.flushStorageData();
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
