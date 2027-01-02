import {
  VoiceTranscriptionError,
  createPendingDictationRecord,
  encodePendingDictationRecordJson,
  resetPendingDictationRecoveryForTests,
  type PendingDictationRecord,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  documents: "file:///containers/NEW/Documents",
}));
const drafts = vi.hoisted(() => new Map<string, string>());
const mocks = vi.hoisted(() => ({ grant: null as unknown }));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-file-system", () => {
  const join = (parts: ReadonlyArray<string | { uri: string }>) =>
    parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class File {
    readonly uri: string;
    constructor(...parts: ReadonlyArray<string | { uri: string }>) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get exists() {
      return disk.files.has(this.uri);
    }
    get size() {
      return disk.files.get(this.uri)?.length ?? 0;
    }
    async text() {
      return disk.files.get(this.uri)!;
    }
    delete() {
      disk.files.delete(this.uri);
    }
  }
  class Directory {
    readonly uri: string;
    constructor(...parts: ReadonlyArray<string | { uri: string }>) {
      this.uri = join(parts);
    }
    create() {}
    list() {
      return [...disk.files.keys()]
        .filter((uri) => uri.startsWith(`${this.uri}/`))
        .map((uri) => new File(uri));
    }
  }
  return {
    File,
    Directory,
    Paths: {
      get document() {
        return disk.documents;
      },
    },
  };
});
vi.mock("../../lib/atomic-file", () => ({
  writeFileAtomically: async (file: { uri: string }, contents: string) => {
    disk.files.set(file.uri, contents);
  },
}));
vi.mock("../../lib/appState", () => ({ subscribeAppActive: () => () => {} }));
vi.mock("../../lib/launchSettled", () => ({ whenLaunchSettled: async () => {} }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "id" }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: () => Atom.make({ connection: { phase: "offline" } }),
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({
  flushComposerDrafts: async () => {},
  waitForComposerDraftsLoaded: async () => {},
  getComposerDraftSnapshot: (key: string) => ({ text: drafts.get(key) ?? "" }),
  setComposerDraftText: (key: string, text: string) => void drafts.set(key, text),
}));
vi.mock("./voiceDestination", () => ({
  voiceGrantAtom: Atom.make(null),
  voiceRouteAtom: Atom.make<{ transcriber: VoiceTranscriber | null } | null>(null).pipe(
    Atom.keepAlive,
  ),
}));
vi.mock("./voiceGrantStorage", () => ({ readVoiceGrant: async () => mocks.grant }));

import { appAtomRegistry } from "../../state/atom-registry";
import {
  installPendingDictationRecovery,
  mobilePendingDictationStore,
  pendingDictationAudioRef,
} from "./pendingDictations";
import { voiceRouteAtom } from "./voiceDestination";

const OWNER = "env:thread";
const folder = () => `${disk.documents}/pending-dictations`;
const environment = { kind: "environment", environmentId: EnvironmentId.make("env") } as const;

function saveDictation(overrides: Partial<PendingDictationRecord> = {}) {
  const record: PendingDictationRecord = {
    ...createPendingDictationRecord({
      id: "take",
      ownerKey: OWNER,
      draft: { ownerKey: OWNER, text: "", selection: { start: 0, end: 0 } },
      audioRef: "take.caf",
      audioFormat: "caf-pcm16",
      locale: "en-US",
      destination: { kind: "device" },
    }),
    ...overrides,
  };
  disk.files.set(`${folder()}/take.json`, encodePendingDictationRecordJson(record));
  disk.files.set(`${folder()}/take.caf`, "audio");
}

const fakeTranscriber = () => {
  const transcribe = vi.fn(async (_uri: string) => "ship it");
  const prepare = vi.fn<VoiceTranscriber["prepare"]>(async () => ({ locale: "en-US", transcribe }));
  return { prepare, transcribe };
};

function setRoute(transcriber: VoiceTranscriber | null) {
  (appAtomRegistry.set as (atom: unknown, value: unknown) => void)(voiceRouteAtom, { transcriber });
}

async function recoverWith(local: VoiceTranscriber | null, done: () => void | Promise<void>) {
  const uninstall = installPendingDictationRecovery(Atom.make(local));
  try {
    await vi.waitFor(done);
  } finally {
    uninstall();
  }
}

beforeEach(() => {
  resetPendingDictationRecoveryForTests();
  disk.files.clear();
  drafts.clear();
  mocks.grant = null;
});

it.each([
  "take.caf",
  "file:///containers/OLD/Documents/pending-dictations/take.caf",
  "/containers/OLD/Documents/pending-dictations/take.caf",
])("finds %s after a reinstall moved the app's folder", async (audioRef) => {
  saveDictation({ audioRef });
  const local = fakeTranscriber();
  await recoverWith(local, () => expect(disk.files.size).toBe(0));
  expect(local.transcribe.mock.calls[0]?.[0]).toBe(`${folder()}/take.caf`);
  expect(drafts.get(OWNER)).toBe("ship it");
});

it("saves only the file name, unless another recorder keeps its files elsewhere", () => {
  expect(pendingDictationAudioRef(`${folder()}/take.caf`)).toBe("take.caf");
  expect(pendingDictationAudioRef("file:///cache/Audio/old.m4a")).toBe(
    "file:///cache/Audio/old.m4a",
  );
});

it("never uploads a recording made for on-device transcription", async () => {
  saveDictation({ partialText: "ship" });
  const cloud = fakeTranscriber();
  mocks.grant = { id: "grant", destination: environment };
  setRoute(cloud);
  await recoverWith(null, () => expect(drafts.get(OWNER)).toBe("ship"));
  expect(cloud.prepare).not.toHaveBeenCalled();
  expect(disk.files.has(`${folder()}/take.caf`)).toBe(true);

  const local = fakeTranscriber();
  await recoverWith(local, () => expect(disk.files.size).toBe(0));
  expect(cloud.prepare).not.toHaveBeenCalled();
  expect(drafts.get(OWNER)).toBe("ship it");
});

it("keeps a recording whose language has no model, without using up its attempts", async () => {
  saveDictation();
  const local = fakeTranscriber();
  local.prepare.mockRejectedValue(
    new VoiceTranscriptionError({ code: "unsupported-locale", message: "No model" }),
  );
  await recoverWith(local, async () =>
    expect(await mobilePendingDictationStore.list()).toMatchObject([
      { attemptCount: 0, state: "pending_transcribe" },
    ]),
  );
  expect(disk.files.has(`${folder()}/take.caf`)).toBe(true);
});

it("sweeps recordings and manifests nothing can use", async () => {
  saveDictation({ destination: environment });
  disk.files.set(`${folder()}/orphan.caf`, "audio");
  disk.files.set(`${folder()}/take.json.3.tmp`, "{");
  disk.files.set(`${folder()}/broken.json`, "{");
  await recoverWith(null, () =>
    expect([...disk.files.keys()].toSorted()).toEqual([
      `${folder()}/take.caf`,
      `${folder()}/take.json`,
    ]),
  );
});

it("sweeps nothing once a newer version of the app has saved a dictation", async () => {
  saveDictation();
  disk.files.set(`${folder()}/newer.json`, JSON.stringify({ schemaVersion: 2 }));
  disk.files.set(`${folder()}/newer.caf`, "audio");
  await recoverWith(fakeTranscriber(), () => expect(drafts.get(OWNER)).toBe("ship it"));
  expect(disk.files.has(`${folder()}/newer.caf`)).toBe(true);
  expect(disk.files.has(`${folder()}/newer.json`)).toBe(true);
});
