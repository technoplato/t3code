import {
  DEFAULT_EXCLUDED_ROUTING_PATTERNS,
  DEFAULT_MODEL_ROUTING_SETTINGS,
  type ModelRoutingActionInput,
  type ModelRoutingSettings,
  type ModelRoutingStatus,
  type ModelRoutingStrategy,
} from "@t3tools/contracts/modelRouting";
import {
  KNOWN_MODEL_FAMILIES,
  parseExcludedRoutingPatternsInput,
} from "@t3tools/shared/modelRouting";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { SettingsTarget } from "./settings-environment-filter";

function formatResetCountdown(iso: string | null): string | null {
  if (!iso) return null;
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return null;
  const deltaMs = targetMs - Date.now();
  if (deltaMs <= 0) return null;
  const totalMinutes = Math.max(1, Math.round(deltaMs / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.round(totalMinutes / 60);
  if (totalHours < 48) return `${totalHours}h`;
  return `${Math.round(totalHours / 24)}d`;
}

export function ModelRoutingMobileSection(props: {
  readonly environment: SettingsTarget;
  readonly canWriteSettings: boolean;
}) {
  const gt = useGT();
  const environmentId = props.environment.environmentId;
  const routing: ModelRoutingSettings =
    props.environment.serverConfig.settings?.modelRouting ?? DEFAULT_MODEL_ROUTING_SETTINGS;

  const statusQuery = useEnvironmentQuery(
    serverEnvironment.getModelRoutingStatus({ environmentId, input: {} }),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "model routing update");
  const runAction = useAtomCommand(serverEnvironment.runModelRoutingAction, {
    reportFailure: false,
  });
  const [actionStatus, setActionStatus] = useState<ModelRoutingStatus | null>(null);
  const [busyAction, setBusyAction] = useState<ModelRoutingActionInput["action"] | null>(null);
  const savedExcludedPatternsText = routing.excludedInstancePatterns.join(", ");
  const [patternsDraft, setPatternsDraft] = useState<{
    readonly over: string;
    readonly text: string;
  } | null>(null);
  const excludedPatternsValue =
    patternsDraft?.over === savedExcludedPatternsText
      ? patternsDraft.text
      : savedExcludedPatternsText;
  const parsedDraftPatterns = parseExcludedRoutingPatternsInput(excludedPatternsValue);
  const excludedPatternsDirty =
    parsedDraftPatterns.length !== routing.excludedInstancePatterns.length ||
    parsedDraftPatterns.some((entry, index) => entry !== routing.excludedInstancePatterns[index]);

  const status = actionStatus ?? statusQuery.data ?? null;
  const familyById = new Map(
    (status?.families ?? []).map((family) => [family.familyId, family] as const),
  );
  const disabled = !props.canWriteSettings;

  const patchRouting = (patch: Partial<ModelRoutingSettings>) => {
    void updateSettings({
      environmentId,
      input: { patch: { modelRouting: patch } },
    });
  };

  const toggleFamily = (familyId: string, enabled: boolean) => {
    const set = new Set(routing.enabledModelFamilies);
    if (enabled) set.add(familyId);
    else set.delete(familyId);
    const ordered = KNOWN_MODEL_FAMILIES.map((family) => family.familyId).filter((id) =>
      set.has(id),
    );
    patchRouting({ enabledModelFamilies: ordered });
  };

  const setStrategy = (strategy: ModelRoutingStrategy) => {
    patchRouting({ strategy });
  };

  const commitExcludedPatterns = (raw: string) => {
    if (disabled) return;
    const next = parseExcludedRoutingPatternsInput(raw);
    setPatternsDraft(null);
    const unchanged =
      next.length === routing.excludedInstancePatterns.length &&
      next.every((entry, index) => entry === routing.excludedInstancePatterns[index]);
    if (!unchanged) {
      patchRouting({ excludedInstancePatterns: [...next] });
    }
  };

  const triggerAction = async (input: ModelRoutingActionInput) => {
    if (disabled || busyAction !== null) return;
    setBusyAction(input.action);
    const result = await runAction({ environmentId, input });
    setBusyAction(null);
    if (result._tag !== "Success") {
      Dialog.alert(gt`Model routing`, gt`Could not complete this routing action.`);
      return;
    }
    setActionStatus(result.value.status);
    if (input.action === "scanLocalCreditLanes") {
      Dialog.alert(
        gt`API credit lanes`,
        result.value.addedCreditLaneIds.length > 0
          ? gt`Added ${{ count: result.value.addedCreditLaneIds.length }} API credit lane(s).`
          : gt`API credit lanes are already up to date.`,
      );
    } else if (input.action === "reconcileSota") {
      Dialog.alert(
        gt`Latest SOTA models`,
        result.value.upgradedSelections > 0
          ? gt`Updated ${{ count: result.value.upgradedSelections }} default selection(s).`
          : gt`All curated families are already on the latest SOTA.`,
      );
    }
  };

  return (
    <View className="gap-4">
      <SettingsSection
        title={gt`${{ environment: props.environment.label }} · Model routing`}
        footer={gt`Bundles Google and Anthropic logins into one model picker. Uses complementary API credits first, drains soonest-expiring allotments, and always excludes Claude IE credentials.`}
      >
        <SettingsSwitchRow
          label={gt`Unified model picker & routing`}
          subtitle={gt`Select models and thinking levels directly while accounts route automatically`}
          value={routing.enabled}
          disabled={disabled}
          onValueChange={(value) => patchRouting({ enabled: value })}
        />
        {routing.enabled ? (
          <>
            <View className="border-t border-border-subtle">
              <SettingsSwitchRow
                label={gt`Use Claude API credits first`}
                subtitle={gt`Spend complementary API credit lanes before subscription quotas`}
                value={routing.preferApiCreditsFirst}
                disabled={disabled}
                onValueChange={(value) => patchRouting({ preferApiCreditsFirst: value })}
              />
            </View>
            <View className="border-t border-border-subtle">
              <SettingsSwitchRow
                label={gt`Auto-failover on limits`}
                subtitle={gt`Continue on the next eligible account when quota or credits run out`}
                value={routing.autoFailoverOnLimit}
                disabled={disabled}
                onValueChange={(value) => patchRouting({ autoFailoverOnLimit: value })}
              />
            </View>
            <View className="border-t border-border-subtle">
              <SettingsSwitchRow
                label={gt`Curated SOTA models only`}
                subtitle={gt`Show enabled model families by default; search still finds all models`}
                value={routing.curatedModelsOnly}
                disabled={disabled}
                onValueChange={(value) => patchRouting({ curatedModelsOnly: value })}
              />
            </View>
            <View className="border-t border-border-subtle">
              <SettingsSwitchRow
                label={gt`Auto-increment SOTA on boot`}
                subtitle={gt`Advance families and defaults automatically when newer releases ship`}
                value={routing.autoIncrementSotaOnBoot}
                disabled={disabled}
                onValueChange={(value) => patchRouting({ autoIncrementSotaOnBoot: value })}
              />
            </View>
          </>
        ) : null}
      </SettingsSection>

      {routing.enabled ? (
        <>
          <SettingsSection title={gt`Subscription routing order`}>
            <ListChoiceRow
              label={gt`Soonest expiring allotment first`}
              description={gt`Drain accounts whose quota resets soonest before later ones`}
              selected={routing.strategy === "earliest_reset_first"}
              disabled={disabled}
              onPress={() => setStrategy("earliest_reset_first")}
            />
            <ListChoiceRow
              separated
              label={gt`Most remaining quota first`}
              description={gt`Prefer accounts with the largest percentage remaining`}
              selected={routing.strategy === "most_remaining"}
              disabled={disabled}
              onPress={() => setStrategy("most_remaining")}
            />
          </SettingsSection>

          <SettingsSection title={gt`Curated model families`}>
            {KNOWN_MODEL_FAMILIES.map((family, index) => {
              const live = familyById.get(family.familyId);
              const subtitle = live?.modelSlug
                ? live.totalInstanceCount > 0
                  ? `${live.modelSlug} · ${live.availableInstanceCount}/${live.totalInstanceCount}`
                  : live.modelSlug
                : gt`Not advertised yet`;
              return (
                <View
                  key={family.familyId}
                  className={index > 0 ? "border-t border-border-subtle" : undefined}
                >
                  <SettingsSwitchRow
                    label={`${family.groupLabel} · ${family.label}`}
                    subtitle={subtitle}
                    value={routing.enabledModelFamilies.includes(family.familyId)}
                    disabled={disabled}
                    onValueChange={(value) => toggleFamily(family.familyId, value)}
                  />
                </View>
              );
            })}
          </SettingsSection>

          <SettingsSection
            title={gt`Excluded accounts & credentials`}
            footer={gt`Comma-separated account IDs or credential tokens never admitted into automatic routing pools (Claude IE stays excluded by default).`}
          >
            <ListInputRow
              accessibilityLabel={gt`Excluded accounts and credentials`}
              value={excludedPatternsValue}
              placeholder={DEFAULT_EXCLUDED_ROUTING_PATTERNS.join(", ")}
              keyboard="verbatim"
              returnKeyType="done"
              disabled={disabled}
              onChangeText={(text) => setPatternsDraft({ over: savedExcludedPatternsText, text })}
              onSubmit={commitExcludedPatterns}
              onEndEditing={commitExcludedPatterns}
            />
            {excludedPatternsDirty ? (
              <View className="border-t border-border-subtle">
                <ListActionRow
                  label={gt`Save excluded accounts`}
                  disabled={disabled}
                  onPress={() => commitExcludedPatterns(excludedPatternsValue)}
                />
              </View>
            ) : null}
          </SettingsSection>

          <SettingsSection title={gt`Routing pool actions`}>
            <ListActionRow
              label={gt`Scan local API credit lanes`}
              description={gt`Import non-IE Claude API credit lanes from this host`}
              disabled={disabled || busyAction !== null}
              loading={busyAction === "scanLocalCreditLanes"}
              onPress={() => void triggerAction({ action: "scanLocalCreditLanes" })}
            />
            <View className="border-t border-border-subtle">
              <ListActionRow
                label={gt`Check latest SOTA models`}
                description={gt`Refresh catalogs and advance saved defaults to newer releases`}
                disabled={disabled || busyAction !== null}
                loading={busyAction === "reconcileSota"}
                onPress={() => void triggerAction({ action: "reconcileSota" })}
              />
            </View>
            {(status?.cooldowns.length ?? 0) > 0 ? (
              <View className="border-t border-border-subtle">
                <ListActionRow
                  label={gt`Clear routing cooldowns (${{ count: status?.cooldowns.length ?? 0 }})`}
                  disabled={disabled || busyAction !== null}
                  loading={busyAction === "clearCooldown"}
                  onPress={() => void triggerAction({ action: "clearCooldown" })}
                />
              </View>
            ) : null}
            {status && status.members.length > 0 ? (
              <View className="border-t border-border-subtle px-4 py-3 gap-1.5">
                {status.members.map((member) => {
                  const resetIn = formatResetCountdown(member.weeklyResetsAt);
                  const cooldownIn = formatResetCountdown(member.cooldownUntil);
                  let detail: string;
                  if (cooldownIn) {
                    detail = gt`Cooldown ${{ time: cooldownIn }}`;
                  } else if (member.tier === "credits") {
                    detail = member.ready ? gt`API credits` : gt`Spent`;
                  } else if (member.tier === "excluded") {
                    detail = gt`Excluded`;
                  } else {
                    const parts: string[] = [];
                    if (member.remainingPercent !== null) {
                      parts.push(`${member.remainingPercent}%`);
                    }
                    if (resetIn) {
                      parts.push(gt`resets ${{ time: resetIn }}`);
                    }
                    detail = parts.length > 0 ? parts.join(" · ") : gt`Subscription`;
                  }
                  return (
                    <View
                      key={member.instanceId}
                      className="flex-row items-center justify-between gap-2"
                    >
                      <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                        {member.displayName}
                      </Text>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {detail}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </SettingsSection>
        </>
      ) : null}
    </View>
  );
}
