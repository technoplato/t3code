import {
  createPendingDictationRecord,
  encodePendingDictationJournalJson,
  resetPendingDictationRecoveryForTests,
} from "@t3tools/client-runtime/voice-input";
import * as Atom from "effect/reactivity/Atom";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const disk = vi.hoisted(() => ({
  journal: undefined as string | undefined,
  recordings: new Set<string>(),
  drafts: new Map<string, string>(),
  readable: true,
  log: [] as string[],
}));
const voice = vi.hoisted(() => ({
  listRecordings: async () => [...disk.recordings],
  deleteRecording: (path: string) => {
    disk.log.push("delete audio");
    disk.recordings.delete(path.slice(path.lastIndexOf("/") + 1));
  },
  hasOnDeviceSpeech: async () => true,
  preferredLocales: () => ["en-US"],
  prepareAppleSpeech: async (locale: string) => locale,
  transcribeWithAppleSpeech: async () => "ship it",
}));

vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
vi.mock("../../i18n/messages.ts", () => ({ m: (message: string) => message }));
vi.mock("../../platform/deviceSignals.ts", () => ({ onAppStateChange: () => () => {} }));
vi.mock("../../platform/startupTrace.ts", () => ({ whenLaunchSettled: async () => {} }));
vi.mock("../../platform/native.ts", () => ({
  randomUUID: () => "id",
  t3Platform: () => ({
    readDocumentFile: async () => {
      if (!disk.readable) throw new Error("locked");
      return disk.journal;
    },
    writeDocumentFile: async (_name: string, contents: string) => {
      disk.journal = contents;
    },
  }),
}));
vi.mock("../../state/composerDrafts.ts", () => ({
  readComposerDraft: (key: string) => ({ text: disk.drafts.get(key) ?? "", records: [] }),
  setComposerDraftText: (key: string, text: string) => void disk.drafts.set(key, text),
  saveComposerDraftsNow: async () => void disk.log.push("save draft"),
  waitForComposerDraftsLoaded: async () => {},
}));
vi.mock("../../state/environments.ts", () => ({ environmentPresentations: {} }));
vi.mock("../../state/voice.ts", () => ({
  getNativeVoice: () => voice,
  voiceGrantAtom: Atom.make(null),
  voiceRouteAtom: Atom.make(null),
}));
vi.mock("../../ui/uikit.ts", () => ({ showToast: () => () => {} }));
vi.mock("./voiceGrantStorage.ts", () => ({ readVoiceGrant: async () => null }));

import { draftLoaders } from "../thread/draftLoaders.ts";
import { installPendingDictationRecovery, nitroPendingDictationStore } from "./pendingDictations.ts";

const OWNER = "env:thread";
const saved = createPendingDictationRecord({
  id: "take",
  ownerKey: OWNER,
  draft: { ownerKey: OWNER, text: "Notes:", selection: { start: 6, end: 6 } },
  audioRef: "/containers/OLD/Documents/pending-dictations/take.caf",
  audioFormat: "caf-pcm16",
  locale: "en-US",
  destination: { kind: "device" },
});

/** A composer on screen whose editor is ahead of the saved draft. */
function mountComposer(draftKey: string, text: string) {
  const editor = { text };
  draftLoaders.set(OWNER, {
    draftKey,
    replace: (next) => {
      editor.text = next;
      disk.drafts.set(draftKey, next);
    },
    selection: { current: null },
    editor: {
      current: {
        readDocument: () => ({
          text: editor.text,
          selectionStart: editor.text.length,
          selectionEnd: editor.text.length,
        }),
      },
    },
  });
  return editor;
}

async function recover() {
  const uninstall = installPendingDictationRecovery();
  try {
    await vi.waitFor(async () => expect(await nitroPendingDictationStore.list()).toEqual([]));
  } finally {
    uninstall();
  }
}

beforeEach(() => {
  resetPendingDictationRecoveryForTests();
  draftLoaders.clear();
  disk.journal = encodePendingDictationJournalJson([saved]);
  disk.recordings = new Set(["take.caf", "orphan.caf"]);
  disk.drafts = new Map([[OWNER, "Notes:"]]);
  disk.readable = true;
  disk.log = [];
});

it("puts a recovered dictation into the open composer and saves it before deleting", async () => {
  const editor = mountComposer(OWNER, "Notes: still typing");
  await recover();
  expect(editor.text).toBe("Notes: still typing ship it");
  expect(disk.drafts.get(OWNER)).toBe(editor.text);
  // The first deletion is the sweep's orphan.
  expect(disk.log).toEqual(["delete audio", "save draft", "delete audio"]);
  expect(disk.recordings.size).toBe(0);
});

it("leaves a queued message being edited alone and uses the thread's saved draft", async () => {
  const editor = mountComposer(`${OWNER}~queued-edit~run`, "Queued message");
  await recover();
  expect(editor.text).toBe("Queued message");
  expect(disk.drafts.get(OWNER)).toBe("Notes: ship it");
});

it("does not overwrite saved dictations it could not read", async () => {
  disk.readable = false;
  const before = disk.journal;
  await expect(nitroPendingDictationStore.save({ ...saved, id: "next" })).rejects.toThrow("locked");
  expect(disk.journal).toBe(before);
  disk.readable = true;
  await nitroPendingDictationStore.save({ ...saved, id: "next" });
  expect((await nitroPendingDictationStore.list()).map(({ id }) => id)).toEqual(["take", "next"]);
});
