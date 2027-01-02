import {
  isSpeechModelBusyError,
  speechModelDownloadErrorDetail,
} from "@t3tools/client-runtime/voice-input";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { SystemVoice } from "../../ui/SpeechSynthesizer.ts";

export type SpeechModelAction = "download" | "cancel" | "remove";

/** An error and the speech source it happened on, so it shows for that source alone. */
export interface SpeechSourceError {
  readonly source: string;
  readonly message: string;
}

export function speechSourceKey(
  settings: Pick<ReadAloudSettings, "environmentId" | "provider">,
): string {
  return JSON.stringify([settings.environmentId, settings.provider]);
}

/**
 * What to show of `error` while `settings` are selected. Reloading the catalog, which a download
 * does every second, keeps it; selecting another source, here or on another device, does not.
 */
export function speechSourceErrorFor(
  error: SpeechSourceError | null,
  settings: Pick<ReadAloudSettings, "environmentId" | "provider">,
): string {
  return error?.source === speechSourceKey(settings) ? error.message : "";
}

export function speechModelActionError(
  action: SpeechModelAction,
  cause: unknown,
  m: MessageResolver,
): string {
  if (isSpeechModelBusyError(cause)) {
    return m(
      msg(
        "Only one model can be downloaded or changed at a time. Wait for the current one to finish, then try again.",
      ),
    );
  }
  if (action !== "download") return m(msg("Could not change the model. Try again."));
  return (
    speechModelDownloadErrorDetail(cause) ??
    m(msg("Could not download the model. Check the environment’s connection and disk space."))
  );
}

/** Installed voices by name, those of `language` first: phones come with over a hundred. */
export function sortSystemVoices(
  voices: ReadonlyArray<SystemVoice>,
  language: string,
): ReadonlyArray<SystemVoice> {
  const base = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];
  const rank = (voice: SystemVoice) =>
    voice.language.toLowerCase() === language.toLowerCase()
      ? 0
      : base(voice.language) === base(language)
        ? 1
        : 2;
  return voices.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}
