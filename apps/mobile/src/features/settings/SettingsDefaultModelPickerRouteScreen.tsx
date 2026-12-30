import { useNavigation } from "@react-navigation/native";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

const AUTO_SETTLE_SETTING_KEYS: ReadonlySet<string> = new Set([
  "sidebarAutoSettleOnMerge",
  "sidebarAutoSettleAfterDays",
  "autoResumeLimitedThreads",
  "snoozeLimitedThreads",
]);

function planDefaultModelWrites(
  targets: readonly ScopedMobileSettingsTarget[],
  projectSelected: boolean,
  patch: ServerSettingsPatch,
) {
  const capable = targets.filter((target) => supportsSharedSettingsSync(target.environment));
  const others = targets.filter((target) => !supportsSharedSettingsSync(target.environment));
  const othersPatch = Object.fromEntries(
    Object.entries(patch).filter(([key]) => !AUTO_SETTLE_SETTING_KEYS.has(key)),
  ) as ServerSettingsPatch;
  return [
    ...planMobileScopedSettingsPatch(capable, projectSelected, patch),
    ...(Object.keys(othersPatch).length > 0
      ? planMobileScopedSettingsPatch(others, projectSelected, othersPatch)
      : []),
  ];
}

export function SettingsDefaultModelPickerRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const reference = targets[0] ?? null;
  const canWrite =
    targets.length > 0 &&
    targets.every(
      (target) =>
        writableEnvironments.has(target.environment.environmentId) &&
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
    );

  const config = useEnvironmentServerConfig(reference?.environment.environmentId ?? null);
  const projectId = projectSelected ? (reference?.projectId ?? null) : null;
  const selectedModel = reference?.settings.defaultModelSelection ?? null;
  const models = buildModelOptions(config, selectedModel, undefined, projectId);
  const providerGroups = groupByProvider(models);

  if (!reference || !config) {
    return (
      <SettingsScreen title={gt`Default model`}>
        <Text className="p-5 text-base text-foreground-muted">
          {gt`Use the filter above to select a connected environment.`}
        </Text>
      </SettingsScreen>
    );
  }

  const applyPatch = (patch: ServerSettingsPatch) => {
    if (!canWrite) return;
    const writes = planDefaultModelWrites(targets, projectSelected, patch);
    if (writes.length > 0) {
      void writeSettings(targets, writes);
    }
  };

  const setModel = (next: ModelSelection) => {
    applyPatch({ defaultModelSelection: next });
  };

  return (
    <ThreadSettingsPickerScreen
      environmentId={reference.environment.environmentId}
      projectId={projectId}
      cwd={null}
      providerGroups={providerGroups}
      selectedModel={selectedModel}
      prompt=""
      onPromptChange={() => {}}
      onSelectModel={(option) => setModel(option.selection)}
      onUpdateOptionSelections={(options) => {
        const base = selectedModel ?? models[0]?.selection ?? null;
        if (!base) return;
        setModel(
          options.length > 0
            ? { ...base, options }
            : { instanceId: base.instanceId, model: base.model },
        );
      }}
      runtimeMode={reference.settings.defaultRuntimeMode}
      onUpdateRuntimeMode={(runtimeMode) => applyPatch({ defaultRuntimeMode: runtimeMode })}
      onClose={() => navigation.goBack()}
    />
  );
}
