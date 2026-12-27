import { describe, expect, it } from "vite-plus/test";

import { newThreadChooserStep, pickedProjectThread, startsFresh } from "./new-thread-chooser";

const chooser = { name: "NewTaskProject", params: { startFresh: true } };
const home = { name: "Home" };
const thread = { name: "Thread", params: { threadId: "open" } };

describe("New chat on the app icon and the New Thread shortcut", () => {
  it("asks for the project first, over whatever thread is open", () => {
    expect(newThreadChooserStep([])).toEqual({ kind: "navigate", route: chooser });
    expect(newThreadChooserStep([home, thread])).toEqual({ kind: "navigate", route: chooser });
  });

  it("puts the chooser in the place of an open sheet and keeps the thread beneath", () => {
    expect(newThreadChooserStep([home, thread, { name: "ThreadSearch" }])).toEqual({
      kind: "reset",
      routes: [home, thread, chooser],
    });
  });

  it("does not open a second chooser, but replaces one that serves a draft or a share", () => {
    expect(newThreadChooserStep([home, chooser])).toEqual({ kind: "stay" });
    for (const params of [
      { startFresh: true, draftId: "draft" },
      { startFresh: true, incomingShareId: "share" },
      {},
    ]) {
      expect(newThreadChooserStep([home, { name: "NewTaskProject", params }])).toEqual({
        kind: "reset",
        routes: [home, chooser],
      });
    }
  });

  it("starts a new thread in the project he picked", () => {
    const project = { environmentId: "mac-mini", id: "picked" };
    const newRequestId = () => "new-request";
    expect(pickedProjectThread({ project, startFresh: true, newRequestId })).toEqual({
      name: "Thread",
      params: {
        draft: { requestId: "new-request", environmentId: "mac-mini", projectId: "picked" },
      },
    });
    expect(
      pickedProjectThread({ project, startFresh: false, newRequestId }).params.draft,
    ).not.toHaveProperty("requestId");
  });

  it("reads the fresh start from a link and from the app", () => {
    expect([true, "1", ["1"]].map(startsFresh)).toEqual([true, true, true]);
    expect([undefined, false, "0", []].map(startsFresh)).toEqual([false, false, false, false]);
  });
});
