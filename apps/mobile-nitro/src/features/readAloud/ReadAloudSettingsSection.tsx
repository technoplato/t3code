import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  getCloudSpeechKeys,
  getSpeechSynthesisModels,
  removeSpeechSynthesisModel,
  setCloudSpeechKey,
} from "@t3tools/client-runtime/voice-input";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  CloudSpeechSynthesisProvider,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
  READ_ALOUD_LABELS,
  READ_ALOUD_SPEEDS,
  type ReadAloudSettings,
  type SpeechSynthesisCatalog,
} from "@t3tools/contracts/readAloud";
import { CLOUD_SPEECH_PROVIDER_NAMES, type CloudSpeechKeys } from "@t3tools/contracts/speech";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";
import { View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesLoadedAtom } from "../../state/preferences.ts";
import { environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { systemSpeechSynthesizer, type SystemVoice } from "../../ui/SpeechSynthesizer.ts";
import { chooseOption, confirmAlert, promptSecret } from "../../ui/uikit.ts";
import { ActionRow, SETTINGS_SECTION_GAP, TextBlock, ToggleRow } from "../settings/controls.tsx";
import { readAloudController } from "./playback.ts";
import {
  sortSystemVoices,
  speechModelActionError,
  speechSourceErrorFor,
  speechSourceKey,
  type SpeechModelAction,
  type SpeechSourceError,
} from "./readAloudSettings.logic.ts";
import { saveNitroReadAloudSettings, useNitroReadAloudSettings } from "./readAloudSync.ts";

const NO_CONNECTION_ATOM = Atom.make(Option.none<PreparedConnection>());

/** Read Aloud settings section inside Settings -> Voice on mobile-nitro. */
export function ReadAloudSettingsSection() {
  const m = useMessages();
  const formattingLocale = useFormattingLocale();
  const speedFormat = new Intl.NumberFormat(formattingLocale);
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const settings = useNitroReadAloudSettings();
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const prepared = Option.getOrNull(
    useAtomValue(
      settings.environmentId
        ? environmentSession.preparedConnectionValueAtom(settings.environmentId)
        : NO_CONNECTION_ATOM,
    ),
  );
  const canManage = useEnvironmentScope(settings.environmentId, AuthSettingsWriteScope);

  const [catalogVersion, setCatalogVersion] = useState(0);
  const catalogKey = speechSourceKey(settings);
  const [catalogState, setCatalogState] = useState<{
    readonly key: string;
    readonly version: number;
    readonly catalog: SpeechSynthesisCatalog;
    readonly failed: boolean;
    readonly keys: CloudSpeechKeys | null;
  }>({
    key: "",
    version: -1,
    catalog: EMPTY_SPEECH_SYNTHESIS_CATALOG,
    failed: false,
    keys: null,
  });
  const [sourceError, setSourceError] = useState<SpeechSourceError | null>(null);
  const setError = (message: string) => setSourceError({ source: catalogKey, message });
  const error = speechSourceErrorFor(sourceError, settings);
  const [systemVoices, setSystemVoices] = useState<ReadonlyArray<SystemVoice>>([]);
  const [installing, setInstalling] = useState<string | null>(null);

  const state = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
    readAloudController.getSnapshot,
  );

  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id === "preview") readAloudController.stop();
    },
    [],
  );

  const readsWithSystem = settings.provider === "system";
  useEffect(() => {
    if (!readsWithSystem) return;
    let mounted = true;
    void systemSpeechSynthesizer()
      .getVoices()
      .then(
        (voices) => {
          if (mounted) setSystemVoices(voices);
        },
        () => {},
      );
    return () => {
      mounted = false;
    };
  }, [readsWithSystem]);

  const remote = settings.provider !== "off" && !readsWithSystem;
  useEffect(() => {
    if (!remote || !prepared || !settings.environmentId) return;
    const abort = new AbortController();
    const keys =
      settings.provider === "local"
        ? null
        : runSpeech(getCloudSpeechKeys(prepared), abort.signal).catch(() => null);
    void Promise.all([
      runSpeech(getSpeechSynthesisModels(prepared, settings.provider), abort.signal),
      keys,
    ]).then(
      ([catalog, fetchedKeys]) => {
        if (!abort.signal.aborted) {
          setCatalogState({
            key: catalogKey,
            version: catalogVersion,
            catalog,
            failed: false,
            keys: fetchedKeys,
          });
        }
      },
      () => {
        if (!abort.signal.aborted) {
          setCatalogState({
            key: catalogKey,
            version: catalogVersion,
            catalog: EMPTY_SPEECH_SYNTHESIS_CATALOG,
            failed: true,
            keys: null,
          });
        }
      },
    );
    return () => abort.abort();
  }, [remote, prepared, settings.environmentId, settings.provider, catalogKey, catalogVersion]);

  const catalog =
    catalogState.key === catalogKey ? catalogState.catalog : EMPTY_SPEECH_SYNTHESIS_CATALOG;
  const catalogError =
    catalogState.key === catalogKey && catalogState.version === catalogVersion
      ? catalogState.failed
        ? m(
            msg(
              "Could not load speech models. Check the environment connection and speech server setup.",
            ),
          )
        : catalog.error || ""
      : "";
  const model = settings.model || catalog.defaultModel;
  const selectedModel = catalog.models.find((entry) => entry.id === model);
  const install = settings.provider === "local" ? selectedModel?.install : undefined;
  const installKey = JSON.stringify([settings.environmentId, selectedModel?.id]);
  const downloading =
    installing === installKey || install?.state === "downloading" || install?.state === "verifying";
  const refreshing = catalogState.version !== catalogVersion;

  useEffect(() => {
    if (!downloading || refreshing) return;
    const timer = setTimeout(() => setCatalogVersion((value) => value + 1), 1_000);
    return () => clearTimeout(timer);
  }, [downloading, refreshing]);

  const change = (patch: Partial<ReadAloudSettings>) => {
    readAloudController.stop();
    if (speechSourceKey({ ...settings, ...patch }) !== catalogKey) setSourceError(null);
    saveNitroReadAloudSettings(patch);
  };

  const providerEnvironment = presentations.find(
    (entry) => entry.entry.target.environmentId === settings.environmentId,
  );
  const keyProvider = catalogState.key === catalogKey ? catalog.apiKeyProvider : null;
  const keySaved = keyProvider ? catalogState.keys?.[keyProvider] : undefined;
  const keyWarning =
    keyProvider && keySaved === false
      ? canManage
        ? m(
            msg`${{ environment: providerEnvironment?.entry.target.label ?? m(msg("This environment")) }} has no ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[keyProvider] }} API key. Add one under Speech API key.`,
          )
        : m(
            msg`${{ environment: providerEnvironment?.entry.target.label ?? m(msg("This environment")) }} has no ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[keyProvider] }} API key. Ask an administrator there to add one.`,
          )
      : "";
  const previewError = state.id === "preview" ? (state.error ?? "") : "";

  const openProviderPicker = () => {
    type OptionEntry = {
      readonly title: string;
      readonly selected: boolean;
      readonly apply: () => void;
    };
    const options: OptionEntry[] = [
      {
        title: m(msg({ context: "read aloud disabled" })`Off`),
        selected: settings.provider === "off",
        apply: () => change({ provider: "off", environmentId: null, model: "", voice: "" }),
      },
      {
        title: m(msg("System voices")),
        selected: settings.provider === "system",
        apply: () => change({ provider: "system", environmentId: null, model: "", voice: "" }),
      },
    ];
    for (const entry of presentations) {
      const envId = entry.entry.target.environmentId;
      const envLabel = entry.entry.target.label;
      options.push({
        title: `${envLabel} (${m(msg("Local model"))})`,
        selected: settings.provider === "local" && settings.environmentId === envId,
        apply: () => change({ provider: "local", environmentId: envId, model: "", voice: "" }),
      });
      for (const provider of CloudSpeechSynthesisProvider.literals) {
        options.push({
          title: m(
            msg`${{ provider: READ_ALOUD_LABELS[provider] }} via ${{ environment: envLabel }}`,
          ),
          selected: settings.provider === provider && settings.environmentId === envId,
          apply: () => {
            if (settings.provider === provider && settings.environmentId === envId) return;
            void confirmAlert({
              title: m(msg`Read replies aloud with ${{ name: READ_ALOUD_LABELS[provider] }}?`),
              message: m(
                msg`Replies you play are sent to ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[provider] }} through ${{ environment: envLabel }}, which bills its API key. The key is shared with dictation.`,
              ),
              confirmTitle: m(msg`Use ${{ provider: READ_ALOUD_LABELS[provider] }}`),
            }).then((confirmed) => {
              if (confirmed) change({ provider, environmentId: envId, model: "", voice: "" });
            });
          },
        });
      }
    }
    void chooseOption(
      m(msg("Speech provider")),
      options.map((entry) => ({ title: entry.title, selected: entry.selected })),
    ).then((index) => {
      options[index]?.apply();
    });
  };

  const openModelPicker = () => {
    if (catalog.models.length === 0) return;
    void chooseOption(
      m(msg({ context: "text-to-speech model setting" })`Model`),
      catalog.models.map((entry) => ({
        title: entry.name,
        selected: entry.id === model,
      })),
    ).then((index) => {
      const chosen = catalog.models[index];
      if (chosen && chosen.id !== model) {
        change({ model: chosen.id, voice: "" });
      }
    });
  };

  const voiceChoices = readsWithSystem
    ? sortSystemVoices(
        systemVoices,
        settings.language === "auto" ? formattingLocale : settings.language,
      ).map((voice) => ({ id: voice.identifier, name: voice.name }))
    : (selectedModel?.voices ?? []).map((voice) => ({
        id: voice,
        name: selectedModel?.voiceNames?.[voice] ?? voice,
      }));
  const voice = voiceChoices.find((entry) => entry.id === settings.voice);

  const openVoicePicker = () => {
    const choices = [
      { id: "", name: m(msg({ context: "default voice" })`Default`) },
      ...voiceChoices,
    ];
    // A voice another device has is read here with the default one.
    const selected = voice?.id ?? "";
    void chooseOption(
      m(msg({ context: "the speaker voice used to read text aloud" })`Voice`),
      choices.map((entry) => ({ title: entry.name, selected: entry.id === selected })),
    ).then((index) => {
      const chosen = choices[index];
      if (chosen !== undefined && chosen.id !== settings.voice) change({ voice: chosen.id });
    });
  };

  const openSpeedPicker = () => {
    void chooseOption(
      m(msg("Speed")),
      READ_ALOUD_SPEEDS.map((speed) => ({
        title: m(msg`${{ speed: speedFormat.format(speed) }}×`),
        selected: speed === settings.speed,
      })),
    ).then((index) => {
      const speed = READ_ALOUD_SPEEDS[index];
      if (speed !== undefined && speed !== settings.speed) {
        change({ speed });
      }
    });
  };

  const changeInstall = (action: SpeechModelAction) => {
    if (!prepared || !selectedModel) return;
    if (action === "download") setInstalling(installKey);
    setError("");
    void runSpeech(
      action === "download"
        ? downloadSpeechSynthesisModel(prepared, selectedModel.id)
        : action === "cancel"
          ? cancelSpeechSynthesisModelDownload(prepared, selectedModel.id)
          : removeSpeechSynthesisModel(prepared, selectedModel.id),
    )
      .catch((cause) => setError(speechModelActionError(action, cause, m)))
      .finally(() => {
        if (action === "download") {
          setInstalling((current) => (current === installKey ? null : current));
        }
        setCatalogVersion((value) => value + 1);
      });
  };

  const saveApiKey = () => {
    if (!prepared || !keyProvider) return;
    void promptSecret({
      title: m(msg("Read-aloud API key")),
      message: keySaved
        ? m(msg("A key is already saved. Saving another replaces it for dictation too."))
        : undefined,
      placeholder: m(msg("Read-aloud API key")),
      confirmText: m(msg("Save key")),
    }).then((value) => {
      const trimmed = value?.trim();
      if (!trimmed) return;
      setError("");
      void runSpeech(setCloudSpeechKey(prepared, keyProvider, trimmed)).then(
        () => setCatalogVersion((current) => current + 1),
        () => setError(m(msg("Could not save the API key."))),
      );
    });
  };

  const removeApiKey = () => {
    if (!prepared || !keyProvider) return;
    void confirmAlert({
      title: m(msg`Remove the ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[keyProvider] }} key?`),
      message: m(
        msg`Everyone using ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[keyProvider] }} for dictation or read aloud on ${{ environment: providerEnvironment?.entry.target.label ?? m(msg("this environment")) }} will lose access.`,
      ),
      confirmTitle: m(msg("Remove key")),
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setError("");
      void runSpeech(setCloudSpeechKey(prepared, keyProvider, null)).then(
        () => setCatalogVersion((current) => current + 1),
        () => setError(m(msg("Could not remove the API key."))),
      );
    });
  };

  const providerDetail =
    settings.provider === "local"
      ? (providerEnvironment?.entry.target.label ?? m(msg("Unavailable environment")))
      : settings.provider === "off"
        ? m(msg({ context: "read aloud disabled" })`Off`)
        : settings.provider === "system"
          ? m(msg("System voices"))
          : m(
              msg`${{ provider: READ_ALOUD_LABELS[settings.provider] }} via ${{ environment: providerEnvironment?.entry.target.label ?? m(msg("unavailable environment")) }}`,
            );

  const installProgress =
    install?.downloaded === undefined || install.size === 0
      ? 0
      : Math.round((install.downloaded / install.size) * 100);
  const previewing = state.id === "preview" && state.status !== "error";
  const combinedError = error || keyWarning || catalogError || previewError;

  return (
    <View layout={{ gap: SETTINGS_SECTION_GAP }}>
      <GroupedSection
        title={m(msg("Read aloud"))}
        footer={m(
          msg(
            "Hosted providers receive response text through your selected environment, use API billing, and share keys with dictation. A local model runs on that environment. Playback stops when you leave the thread.",
          ),
        )}
      >
        <GroupedRow
          icon={Platform.OS === "ios" ? "speaker.wave.2" : "waveform"}
          title={m(msg("Speech provider"))}
          detail={providerDetail}
          chevron
          onPress={openProviderPicker}
        />
        {settings.provider !== "off" ? (
          <>
            {remote && catalog.supportsModelSelection && catalog.models.length > 0 ? (
              <GroupedRow
                title={m(msg({ context: "text-to-speech model setting" })`Model`)}
                detail={selectedModel?.name || model || m(msg("Choose a model"))}
                chevron
                onPress={openModelPicker}
              />
            ) : null}
            {readsWithSystem ||
            (catalog.supportsVoiceSelection && catalog.models.length > 0) ? (
              <GroupedRow
                title={m(msg({ context: "the speaker voice used to read text aloud" })`Voice`)}
                detail={
                  voice?.name ||
                  (readsWithSystem ? "" : settings.voice) ||
                  m(msg({ context: "default voice" })`Default`)
                }
                chevron
                onPress={openVoicePicker}
              />
            ) : null}
            <GroupedRow
              title={m(msg("Speed"))}
              detail={m(msg`${{ speed: speedFormat.format(settings.speed) }}×`)}
              chevron
              onPress={openSpeedPicker}
            />
            <ToggleRow
              title={m(msg("Auto-read replies"))}
              value={settings.autoReadReplies}
              disabled={!preferencesLoaded}
              onChange={(autoReadReplies) => change({ autoReadReplies })}
            />
            <ToggleRow
              title={m(msg("Background playback"))}
              value={settings.backgroundPlayback}
              disabled={!preferencesLoaded}
              onChange={(backgroundPlayback) => change({ backgroundPlayback })}
            />
            <ToggleRow
              title={m(msg("Skip code blocks"))}
              value={settings.skipCodeBlocks}
              disabled={!preferencesLoaded}
              onChange={(skipCodeBlocks) => change({ skipCodeBlocks })}
            />
            <ActionRow
              icon={previewing ? "stop.fill" : "play.fill"}
              title={previewing ? m(msg("Stop preview")) : m(msg("Play preview"))}
              onPress={() => {
                if (previewing) {
                  readAloudController.stop();
                } else {
                  void readAloudController.start(
                    "preview",
                    m(msg("This is T3 Code. Your agent’s response is ready to read aloud.")),
                    settings,
                  );
                }
              }}
            />
          </>
        ) : null}
      </GroupedSection>

      {install && prepared && selectedModel ? (
        <GroupedSection
          title={m(msg("Local model"))}
          footer={m(
            msg("Runs on the selected environment, so replies are read without leaving it."),
          )}
        >
          {downloading ? (
            <ActionRow
              icon="xmark.circle"
              title={m(msg`Cancel ${{ name: selectedModel.name }} download`)}
              line={
                install.state === "verifying"
                  ? m(msg("Verifying…"))
                  : m(msg`${{ percent: installProgress }}% downloaded`)
              }
              disabled={!canManage}
              onPress={() => changeInstall("cancel")}
            />
          ) : install.state === "installed" ? (
            <ActionRow
              icon="trash"
              title={m(msg`Remove ${{ name: selectedModel.name }}`)}
              line={m(msg("Installed"))}
              destructive
              disabled={!canManage}
              onPress={() => changeInstall("remove")}
            />
          ) : (
            <ActionRow
              icon="arrow.down.circle"
              title={m(msg`Download ${{ name: selectedModel.name }}`)}
              line={m(msg`${{ size: Math.round(install.size / 1024 / 1024) }} MB`)}
              disabled={!canManage}
              onPress={() => changeInstall("download")}
            />
          )}
        </GroupedSection>
      ) : null}

      {keyProvider && prepared && canManage ? (
        <GroupedSection
          title={m(msg("Speech API key"))}
          footer={
            keySaved
              ? m(msg("A key is already saved. Saving another replaces it for dictation too."))
              : undefined
          }
        >
          <ActionRow icon="key" title={m(msg("Save key"))} onPress={saveApiKey} />
          {keySaved ? (
            <ActionRow
              icon="trash"
              title={m(msg("Remove shared API key"))}
              destructive
              onPress={removeApiKey}
            />
          ) : null}
        </GroupedSection>
      ) : null}

      {combinedError ? <TextBlock tone="danger" lines={[combinedError]} /> : null}
    </View>
  );
}
