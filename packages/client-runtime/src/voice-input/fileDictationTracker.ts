// oxlint-disable effecttsgo/global-console -- Recorder callbacks run outside an Effect runtime.
import type { VoiceInputPersistenceHooks } from "./controller.ts";
import type { AudioDestination } from "./destination.ts";
import {
  createPendingDictationRecord,
  markPendingDictationDelivered,
  markPendingDictationDiscarded,
  transitionPendingDictationRecord,
  type PendingDictationAudioFormat,
  type PendingDictationRecord,
  type PendingDictationStore,
} from "./recovery.ts";

export interface FileDictationTrackerOptions {
  readonly store: PendingDictationStore;
  readonly newId: () => string;
  /** What the journal stores for a recorder's file, which must survive the app's folder moving. */
  readonly audioRefFor: (uri: string) => string;
  readonly audioFormatFor: (uri: string) => PendingDictationAudioFormat;
  readonly getDestination: () => AudioDestination;
  /** Resolves once the drafts are on disk. Rejects when they could not be saved. */
  readonly flushDrafts: () => Promise<void>;
  /** A dictation this session gave up is ready for recovery. */
  readonly onReleased: () => void;
}

export interface FileDictationTracker {
  readonly persistence: VoiceInputPersistenceHooks;
  /** For `recoverPendingDictations`: null while the live session still owns the record. */
  readonly claim: (id: string) => Promise<(() => void) | null>;
}

/** Journals dictations on clients whose recorder writes the audio file itself. */
export function createFileDictationTracker(
  options: FileDictationTrackerOptions,
): FileDictationTracker {
  const { store } = options;
  let active: PendingDictationRecord | null = null;
  // Recovery owns this one now, but dismissing the error it left still deletes it.
  let released: PendingDictationRecord | null = null;
  const owned = new Set<string>();

  const save = (record: PendingDictationRecord) =>
    store.save(record).catch((error: unknown) => {
      console.warn("[dictation] could not save the recording for recovery", error);
    });

  const release = (record: PendingDictationRecord, saved: Promise<unknown>) =>
    saved.then(() => {
      owned.delete(record.id);
      options.onReleased();
    });

  const remove = async (record: PendingDictationRecord) => {
    // Marked first, so an app killed partway deletes the rest next time and adds no text.
    await save(transitionPendingDictationRecord(record, { state: "committed" }));
    try {
      await store.deleteAudio(record.audioRef);
      await store.remove(record.id);
    } catch (error) {
      console.warn("[dictation] could not delete a finished recording", error);
    } finally {
      owned.delete(record.id);
    }
  };

  const create = (
    event: Parameters<NonNullable<VoiceInputPersistenceHooks["onRecordingStarted"]>>[0],
    uri: string,
  ) => {
    const record = createPendingDictationRecord({
      id: options.newId(),
      ownerKey: event.draft.ownerKey,
      draft: event.draft,
      audioRef: options.audioRefFor(uri),
      audioFormat: options.audioFormatFor(uri),
      locale: event.locale,
      destination: options.getDestination(),
    });
    owned.add(record.id);
    return record;
  };

  return {
    claim: async (id) => (owned.has(id) ? null : () => {}),
    persistence: {
      onRecordingStarted: (event) => {
        released = null;
        active = event.uri ? create(event, event.uri) : null;
        if (active) void save(active);
      },
      onPartialTranscript: ({ partialText }) => {
        if (!active) return;
        active = transitionPendingDictationRecord(active, { partialText });
        void save(active);
      },
      onRecordingFinalized: (event) => {
        active ??= event.uri ? create(event, event.uri) : null;
        if (!active) return;
        active = transitionPendingDictationRecord(active, {
          state: "pending_transcribe",
          audioRef: event.uri ? options.audioRefFor(event.uri) : undefined,
          locale: event.locale,
          partialText: event.partialText,
        });
        void save(active);
      },
      onCommitComplete: async ({ transcript }) => {
        const record = active;
        active = null;
        if (!record) return true;
        markPendingDictationDelivered(record.id);
        const committing = transitionPendingDictationRecord(record, {
          state: "pending_transcribe",
          finalText: transcript,
          commitUnconfirmed: true,
        });
        const saved = save(committing);
        try {
          await options.flushDrafts();
        } catch (error) {
          console.warn("[dictation] the draft is not saved yet, so its recording stays", error);
          await release(committing, saved);
          return false;
        }
        await remove(committing);
        return true;
      },
      onDiscard: ({ keepForRecovery, retained }) => {
        if (keepForRecovery) {
          if (!active) return;
          active = transitionPendingDictationRecord(active, { state: "pending_transcribe" });
          const saved = save(active);
          if (retained) return;
          released = active;
          active = null;
          void release(released, saved);
          return;
        }
        const record = active ?? released;
        active = null;
        released = null;
        if (!record) return;
        markPendingDictationDiscarded(record.id);
        void remove(record);
      },
    },
  };
}
