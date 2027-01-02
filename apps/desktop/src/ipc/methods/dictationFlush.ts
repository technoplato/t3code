import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopDictationFlush from "../../app/DesktopDictationFlush.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const setReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FLUSH_ACTIVE_DICTATION_READY_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.dictationFlush.setReady")(function* (ready, event) {
    if (!event) return;
    const dictationFlush = yield* DesktopDictationFlush.DesktopDictationFlush;
    yield* dictationFlush.setRendererReady(ready, event.sender.id);
  }),
});

export const complete = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FLUSH_ACTIVE_DICTATION_COMPLETE_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.dictationFlush.complete")(function* (requestId, event) {
    if (!event) return;
    const dictationFlush = yield* DesktopDictationFlush.DesktopDictationFlush;
    yield* dictationFlush.complete(requestId, event.sender.id);
  }),
});
