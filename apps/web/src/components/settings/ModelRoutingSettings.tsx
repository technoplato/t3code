import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_EXCLUDED_ROUTING_PATTERNS,
  DEFAULT_MODEL_ROUTING_SETTINGS,
  type ModelRoutingActionInput,
  type ModelRoutingSettings as ModelRoutingSettingsValue,
  type ModelRoutingStatus,
  type ModelRoutingStrategy,
} from "@t3tools/contracts/modelRouting";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { KNOWN_MODEL_FAMILIES } from "@t3tools/shared/modelRouting";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { ArrowUpCircleIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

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

function parsePatternsInput(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function ModelRoutingSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly routing: ModelRoutingSettingsValue;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly onUpdateSettings: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const statusResult = useAtomValue(
    serverEnvironment.getModelRoutingStatus({
      environmentId: props.environmentId,
      input: {},
    }),
  );
  const runRoutingAction = useAtomCommand(serverEnvironment.runModelRoutingAction, {
    reportFailure: false,
  });
  const [latestActionStatus, setLatestActionStatus] = useState<ModelRoutingStatus | null>(null);
  const [busyAction, setBusyAction] = useState<ModelRoutingActionInput["action"] | null>(null);

  const routing = props.routing ?? DEFAULT_MODEL_ROUTING_SETTINGS;
  const disabled = props.readOnly || !props.canWriteSettings;
  const status = latestActionStatus ?? AsyncResult.getOrElse(statusResult, () => null);
  const familyStatusById = new Map(
    (status?.families ?? []).map((family) => [family.familyId, family] as const),
  );

  const updateRouting = (patch: Partial<ModelRoutingSettingsValue>) => {
    props.onUpdateSettings({ modelRouting: patch });
  };

  const toggleFamily = (familyId: string, enabled: boolean) => {
    const current = new Set(routing.enabledModelFamilies);
    if (enabled) current.add(familyId);
    else current.delete(familyId);
    const ordered = KNOWN_MODEL_FAMILIES.map((family) => family.familyId).filter((id) =>
      current.has(id),
    );
    updateRouting({ enabledModelFamilies: ordered });
  };

  const triggerAction = async (input: ModelRoutingActionInput) => {
    if (disabled || busyAction !== null) return;
    setBusyAction(input.action);
    try {
      const result = await runRoutingAction({
        environmentId: props.environmentId,
        input,
      });
      if (result._tag !== "Success") {
        toastManager.add({
          type: "error",
          title: gt`Model routing action failed`,
        });
        return;
      }
      setLatestActionStatus(result.value.status);
      if (input.action === "scanLocalCreditLanes") {
        toastManager.add({
          type: "success",
          title:
            result.value.addedCreditLaneIds.length > 0
              ? gt`Added ${{ count: result.value.addedCreditLaneIds.length }} API credit lane(s)`
              : gt`API credit lanes are up to date`,
        });
      } else if (input.action === "reconcileSota") {
        toastManager.add({
          type: "success",
          title:
            result.value.upgradedSelections > 0
              ? gt`Updated ${{ count: result.value.upgradedSelections }} default model selection(s) to latest SOTA`
              : gt`All curated model families are already on the latest SOTA`,
        });
      } else {
        toastManager.add({
          type: "success",
          title: gt`Cleared routing cooldowns`,
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const strategyLabel = (strategy: ModelRoutingStrategy) =>
    strategy === "earliest_reset_first"
      ? gt`Soonest expiring allotment first`
      : gt`Most remaining quota first`;

  return (
    <SettingsSection
      {...searchableSetting("model-routing")}
      description={gt`Bundle signed-in Google and Anthropic accounts into one model picker. Routes complementary API credits first, then drains soonest-expiring allotments and automatically fails over on limits.`}
    >
      <SettingsRow
        title={gt`Unified model picker & automatic routing`}
        description={gt`Hide per-account tabs in the picker so you select Google or Anthropic models and thinking levels directly while T3 routes accounts under the hood.`}
        control={
          <Switch
            checked={routing.enabled}
            disabled={disabled}
            onCheckedChange={(checked) => updateRouting({ enabled: Boolean(checked) })}
            aria-label={gt`Unified model picker and automatic routing`}
          />
        }
      />

      {routing.enabled ? (
        <>
          <SettingsRow
            title={gt`Subscription routing order`}
            description={gt`Choose which signed-in account takes the next turn inside a provider pool.`}
            control={
              <Select
                value={routing.strategy}
                disabled={disabled}
                onValueChange={(value) => {
                  if (value === "earliest_reset_first" || value === "most_remaining") {
                    updateRouting({ strategy: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-64"
                  aria-label={gt`Subscription routing order`}
                >
                  <SelectValue>{strategyLabel(routing.strategy)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="earliest_reset_first">
                    {strategyLabel("earliest_reset_first")}
                  </SelectItem>
                  <SelectItem hideIndicator value="most_remaining">
                    {strategyLabel("most_remaining")}
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />

          <SettingsRow
            title={gt`Use complementary Claude API credits first`}
            description={gt`Prefer accounts marked as API credits before spending Claude subscription allotments.`}
            control={
              <Switch
                checked={routing.preferApiCreditsFirst}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  updateRouting({ preferApiCreditsFirst: Boolean(checked) })
                }
                aria-label={gt`Use complementary Claude API credits first`}
              />
            }
          />

          <SettingsRow
            title={gt`Automatic failover on quota or credit limits`}
            description={gt`When a run hits a usage limit or exhausts API credits, automatically continue on the next eligible account in the pool.`}
            control={
              <Switch
                checked={routing.autoFailoverOnLimit}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  updateRouting({ autoFailoverOnLimit: Boolean(checked) })
                }
                aria-label={gt`Automatic failover on quota or credit limits`}
              />
            }
          />

          <SettingsRow
            title={gt`Curated state-of-the-art models only`}
            description={gt`Show only the enabled Google and Anthropic model families by default. Search still finds every advertised model.`}
            control={
              <Switch
                checked={routing.curatedModelsOnly}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  updateRouting({ curatedModelsOnly: Boolean(checked) })
                }
                aria-label={gt`Curated state-of-the-art models only`}
              />
            }
          />

          <SettingsRow
            title={gt`Auto-increment SOTA models on boot`}
            description={gt`Check advertised models on startup and automatically advance each family and saved default to newer state-of-the-art versions.`}
            control={
              <Switch
                checked={routing.autoIncrementSotaOnBoot}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  updateRouting({ autoIncrementSotaOnBoot: Boolean(checked) })
                }
                aria-label={gt`Auto-increment SOTA models on boot`}
              />
            }
          />

          <SettingsRow
            title={gt`Curated model families`}
            description={gt`Choose which Google and Anthropic families appear in the unified picker.`}
          >
            <div className="grid gap-2 sm:grid-cols-2">
              {KNOWN_MODEL_FAMILIES.map((family) => {
                const enabled = routing.enabledModelFamilies.includes(family.familyId);
                const live = familyStatusById.get(family.familyId);
                return (
                  <div
                    key={family.familyId}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                        <span className="text-xs font-normal text-muted-foreground">
                          {family.groupLabel}
                        </span>
                        <span>{family.label}</span>
                      </div>
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {live?.modelSlug ?? gt`Not advertised yet`}
                        {live && live.totalInstanceCount > 0
                          ? ` · ${live.availableInstanceCount}/${live.totalInstanceCount}`
                          : ""}
                      </p>
                    </div>
                    <Switch
                      checked={enabled}
                      disabled={disabled}
                      onCheckedChange={(checked) => toggleFamily(family.familyId, Boolean(checked))}
                      aria-label={gt`${{ group: family.groupLabel }} ${{ model: family.label }}`}
                    />
                  </div>
                );
              })}
            </div>
          </SettingsRow>

          <SettingsRow
            title={gt`Excluded accounts & credentials`}
            description={gt`Comma-separated account IDs or credential tokens never admitted into automatic routing pools (Claude IE stays excluded by default).`}
            control={
              <DraftInput
                size="sm"
                className="w-full sm:w-64"
                disabled={disabled}
                value={routing.excludedInstancePatterns.join(", ")}
                placeholder={DEFAULT_EXCLUDED_ROUTING_PATTERNS.join(", ")}
                aria-label={gt`Excluded accounts and credentials`}
                onCommit={(value) => {
                  const next = parsePatternsInput(value);
                  updateRouting({ excludedInstancePatterns: next });
                }}
              />
            }
          />

          <SettingsRow
            title={gt`Live routing pools`}
            description={gt`Accounts are evaluated in this priority order under the hood.`}
          >
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void triggerAction({ action: "scanLocalCreditLanes" })}
                >
                  <RefreshCwIcon
                    className={cn(busyAction === "scanLocalCreditLanes" && "animate-spin")}
                  />
                  <T>Scan local API credits</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void triggerAction({ action: "reconcileSota" })}
                >
                  <ArrowUpCircleIcon />
                  <T>Check latest SOTA</T>
                </Button>
                {(status?.cooldowns.length ?? 0) > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled || busyAction !== null}
                    onClick={() => void triggerAction({ action: "clearCooldown" })}
                  >
                    <RotateCcwIcon />
                    <T>
                      Clear cooldowns (<Var>{status?.cooldowns.length ?? 0}</Var>)
                    </T>
                  </Button>
                ) : null}
              </div>

              {status && status.members.length > 0 ? (
                <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-muted/15">
                  {status.members.map((member) => {
                    const resetIn = formatResetCountdown(member.weeklyResetsAt);
                    const cooldownIn = formatResetCountdown(member.cooldownUntil);
                    return (
                      <div
                        key={member.instanceId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              member.excluded
                                ? "bg-muted-foreground/40"
                                : member.ready
                                  ? "bg-success"
                                  : "bg-warning",
                            )}
                          />
                          <span className="truncate font-medium text-foreground">
                            {member.displayName}
                          </span>
                          <Badge variant="outline" size="sm">
                            {member.tier === "credits"
                              ? gt`API credits`
                              : member.tier === "excluded"
                                ? gt`Excluded`
                                : gt`Subscription`}
                          </Badge>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-muted-foreground tabular-nums">
                          {cooldownIn ? (
                            <span className="text-warning">
                              {gt`Cooldown ${{ time: cooldownIn }}`}
                            </span>
                          ) : member.tier === "credits" ? (
                            <span className={member.ready ? undefined : "text-warning"}>
                              {member.ready ? gt`Ready` : gt`Spent`}
                            </span>
                          ) : (
                            <>
                              {member.remainingPercent !== null ? (
                                <span>{gt`${{ percent: member.remainingPercent }}% left`}</span>
                              ) : null}
                              {resetIn ? <span>{gt`resets in ${{ time: resetIn }}`}</span> : null}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </SettingsRow>
        </>
      ) : null}
    </SettingsSection>
  );
}
