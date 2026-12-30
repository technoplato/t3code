import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { ActionRow, ChoiceRow, FieldRow, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";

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

export function ModelRoutingNitroSection(props: { readonly environment: SettingsTarget }) {
  const m = useMessages();
  const theme = useTheme();
  const environmentId = props.environment.environmentId;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const routing: ModelRoutingSettings =
    props.environment.serverConfig.settings?.modelRouting ?? DEFAULT_MODEL_ROUTING_SETTINGS;

  const statusResult = useAtomValue(
    serverEnvironment.getModelRoutingStatus({ environmentId, input: {} }),
  );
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

  const status = actionStatus ?? AsyncResult.getOrElse(statusResult, () => null);
  const familyById = new Map(
    (status?.families ?? []).map((family) => [family.familyId, family] as const),
  );
  const disabled = !canWriteSettings;

  const patchRouting = (patch: Partial<ModelRoutingSettings>) => {
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { modelRouting: patch } } },
      { reportFailure: false },
    );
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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.runModelRoutingAction,
      { environmentId, input },
      { reportFailure: false },
    );
    setBusyAction(null);
    if (result._tag !== "Success") {
      await showAlert(m(msg("Model routing")), m(msg("Could not complete this routing action.")));
      return;
    }
    setActionStatus(result.value.status);
    if (input.action === "scanLocalCreditLanes") {
      await showAlert(
        m(msg("API credit lanes")),
        result.value.addedCreditLaneIds.length > 0
          ? m(msg`Added ${{ count: result.value.addedCreditLaneIds.length }} API credit lane(s).`)
          : m(msg("API credit lanes are already up to date.")),
      );
    } else if (input.action === "reconcileSota") {
      await showAlert(
        m(msg("Latest SOTA models")),
        result.value.upgradedSelections > 0
          ? m(msg`Updated ${{ count: result.value.upgradedSelections }} default selection(s).`)
          : m(msg("All curated families are already on the latest SOTA.")),
      );
    }
  };

  return (
    <View layout={{ gap: 16 }}>
      <GroupedSection
        title={m(msg`${{ environment: props.environment.label }} · Model routing`)}
        separated
        footer={m(
          msg(
            "Bundles Google and Anthropic logins into one model picker. Uses complementary API credits first, drains soonest-expiring allotments, and always excludes Claude IE credentials.",
          ),
        )}
      >
        <ToggleRow
          title={m(msg("Unified model picker & routing"))}
          description={m(
            msg("Select models and thinking levels directly while accounts route automatically"),
          )}
          value={routing.enabled}
          disabled={disabled}
          onChange={(value) => patchRouting({ enabled: value })}
        />
        {routing.enabled ? (
          <>
            <ToggleRow
              title={m(msg("Use Claude API credits first"))}
              description={m(
                msg("Spend complementary API credit lanes before subscription quotas"),
              )}
              value={routing.preferApiCreditsFirst}
              disabled={disabled}
              onChange={(value) => patchRouting({ preferApiCreditsFirst: value })}
            />
            <ToggleRow
              title={m(msg("Auto-failover on limits"))}
              description={m(
                msg("Continue on the next eligible account when quota or credits run out"),
              )}
              value={routing.autoFailoverOnLimit}
              disabled={disabled}
              onChange={(value) => patchRouting({ autoFailoverOnLimit: value })}
            />
            <ToggleRow
              title={m(msg("Curated SOTA models only"))}
              description={m(
                msg("Show enabled model families by default; search still finds all models"),
              )}
              value={routing.curatedModelsOnly}
              disabled={disabled}
              onChange={(value) => patchRouting({ curatedModelsOnly: value })}
            />
            <ToggleRow
              title={m(msg("Auto-increment SOTA on boot"))}
              description={m(
                msg("Advance families and defaults automatically when newer releases ship"),
              )}
              value={routing.autoIncrementSotaOnBoot}
              disabled={disabled}
              onChange={(value) => patchRouting({ autoIncrementSotaOnBoot: value })}
            />
          </>
        ) : null}
      </GroupedSection>

      {routing.enabled ? (
        <>
          <GroupedSection title={m(msg("Subscription routing order"))} separated>
            <ChoiceRow
              title={m(msg("Soonest expiring allotment first"))}
              description={m(msg("Drain accounts whose quota resets soonest before later ones"))}
              selected={routing.strategy === "earliest_reset_first"}
              disabled={disabled}
              onPress={() => setStrategy("earliest_reset_first")}
            />
            <ChoiceRow
              title={m(msg("Most remaining quota first"))}
              description={m(msg("Prefer accounts with the largest percentage remaining"))}
              selected={routing.strategy === "most_remaining"}
              disabled={disabled}
              onPress={() => setStrategy("most_remaining")}
            />
          </GroupedSection>

          <GroupedSection title={m(msg("Curated model families"))} separated>
            {KNOWN_MODEL_FAMILIES.map((family) => {
              const live = familyById.get(family.familyId);
              const subtitle = live?.modelSlug
                ? live.totalInstanceCount > 0
                  ? `${live.modelSlug} · ${live.availableInstanceCount}/${live.totalInstanceCount}`
                  : live.modelSlug
                : m(msg("Not advertised yet"));
              return (
                <ToggleRow
                  key={family.familyId}
                  title={`${family.groupLabel} · ${family.label}`}
                  description={subtitle}
                  value={routing.enabledModelFamilies.includes(family.familyId)}
                  disabled={disabled}
                  onChange={(value) => toggleFamily(family.familyId, value)}
                />
              );
            })}
          </GroupedSection>

          <GroupedSection
            title={m(msg("Excluded accounts & credentials"))}
            separated
            footer={m(
              msg(
                "Comma-separated account IDs or credential tokens never admitted into automatic routing pools (Claude IE stays excluded by default).",
              ),
            )}
          >
            <FieldRow
              key={`excluded-patterns:${savedExcludedPatternsText}`}
              placeholder={DEFAULT_EXCLUDED_ROUTING_PATTERNS.join(", ")}
              defaultValue={savedExcludedPatternsText}
              verbatim
              disabled={disabled}
              onChange={(text) => setPatternsDraft({ over: savedExcludedPatternsText, text })}
            />
            {excludedPatternsDirty ? (
              <ActionRow
                icon="checkmark.circle"
                title={m(msg("Save excluded accounts"))}
                disabled={disabled}
                onPress={() => commitExcludedPatterns(excludedPatternsValue)}
              />
            ) : null}
          </GroupedSection>

          <GroupedSection title={m(msg("Routing pool actions"))} separated>
            <ActionRow
              icon="arrow.clockwise"
              title={m(msg("Scan local API credit lanes"))}
              line={m(msg("Import non-IE Claude API credit lanes from this host"))}
              disabled={disabled || busyAction !== null}
              busy={busyAction === "scanLocalCreditLanes"}
              spinner
              onPress={() => void triggerAction({ action: "scanLocalCreditLanes" })}
            />
            <ActionRow
              icon="arrow.up.circle"
              title={m(msg("Check latest SOTA models"))}
              line={m(msg("Refresh catalogs and advance saved defaults to newer releases"))}
              disabled={disabled || busyAction !== null}
              busy={busyAction === "reconcileSota"}
              spinner
              onPress={() => void triggerAction({ action: "reconcileSota" })}
            />
            {(status?.cooldowns.length ?? 0) > 0 ? (
              <ActionRow
                icon="arrow.uturn.backward"
                title={m(
                  msg`Clear routing cooldowns (${{ count: status?.cooldowns.length ?? 0 }})`,
                )}
                disabled={disabled || busyAction !== null}
                busy={busyAction === "clearCooldown"}
                spinner
                onPress={() => void triggerAction({ action: "clearCooldown" })}
              />
            ) : null}
            {status && status.members.length > 0 ? (
              <View
                layout={{
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 10,
                  paddingBottom: 10,
                  gap: 6,
                }}
              >
                {status.members.map((member) => {
                  const resetIn = formatResetCountdown(member.weeklyResetsAt);
                  const cooldownIn = formatResetCountdown(member.cooldownUntil);
                  const detail = cooldownIn
                    ? m(msg`Cooldown ${{ time: cooldownIn }}`)
                    : member.tier === "credits"
                      ? member.ready
                        ? m(msg("API credits"))
                        : m(msg("Spent"))
                      : member.tier === "excluded"
                        ? m(msg("Excluded"))
                        : [
                            member.remainingPercent !== null ? `${member.remainingPercent}%` : null,
                            resetIn ? m(msg`resets ${{ time: resetIn }}`) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || m(msg("Subscription"));
                  return (
                    <View
                      key={member.instanceId}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text
                        fontSize={13}
                        color={theme.foreground}
                        numberOfLines={1}
                        layout={{ flexShrink: 1 }}
                      >
                        {member.displayName}
                      </Text>
                      <Text fontSize={13} color={theme.muted} numberOfLines={1}>
                        {detail}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </GroupedSection>
        </>
      ) : null}
    </View>
  );
}
