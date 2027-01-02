import { useAtomValue } from "@effect/atom-react";
import {
  addAppQuickActionSlot,
  MAX_MOBILE_QUICK_ACTIONS,
  moveAppQuickActionSlot,
  quickActionEntryKey,
  removeAppQuickActionSlot,
  resolveEditableQuickActions,
  type EditableQuickActionEntry,
} from "@t3tools/client-runtime/captain-quick-actions";
import type { AppQuickActionBuiltinId } from "@t3tools/contracts/settings";
import { stampAppQuickActionsUpdatedAt } from "@t3tools/shared/serverSettings";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";

import {
  configuredDesktopQuickActionsStateAtom,
  desktopCaptainQuickActionsAtom,
} from "../../desktopCaptainQuickActions";
import { Button } from "../ui/button";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const BUILTIN_LABELS: Readonly<Record<AppQuickActionBuiltinId, string | Msg>> = {
  "new-task": msg("New chat"),
  usage: msg("Show quota"),
  recents: msg("Show recents"),
  "unread-notifications": msg("Unread notifications"),
};

function quickActionLabel(
  entry: EditableQuickActionEntry,
  m: ReturnType<typeof useMessages>,
): string {
  if (entry.kind === "builtin") {
    return m(BUILTIN_LABELS[entry.id]);
  }
  if (entry.kind === "unresolved-captain") {
    return m(msg("Captain"));
  }
  return entry.captain.title.trim() || m(msg("Captain"));
}

function quickActionSubtitle(
  entry: EditableQuickActionEntry,
  m: ReturnType<typeof useMessages>,
): string | undefined {
  if (entry.kind === "builtin") return undefined;
  if (entry.kind === "unresolved-captain") return m(msg("Offline or unavailable"));
  const title = entry.captain.title.trim();
  if (entry.captain.subtitle && entry.captain.subtitle !== title) {
    return entry.captain.subtitle;
  }
  return entry.captain.captainKind === "chief" ? m(msg("Chief of captains")) : undefined;
}

function isHiddenBeyondMobileSlots(entry: EditableQuickActionEntry): boolean {
  return (
    entry.kind === "builtin" && (entry.id === "recents" || entry.id === "unread-notifications")
  );
}

export function AppQuickActionsSettings() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const canWrite = useScopedSettingsWriteAllowed();
  const captains = useAtomValue(desktopCaptainQuickActionsAtom);
  const configuredState = useAtomValue(configuredDesktopQuickActionsStateAtom);
  const configuredSlots = settings.appQuickActions;
  const latestUpdatedAt = Math.max(settings.appQuickActionsUpdatedAt, configuredState.updatedAt);
  const { isCustom, activeEntries, availableEntries } = resolveEditableQuickActions({
    captains,
    configuredSlots,
  });

  const saveSlots = (nextSlots: typeof configuredSlots) => {
    updateSettings({
      appQuickActions: [...nextSlots],
      appQuickActionsUpdatedAt: stampAppQuickActionsUpdatedAt(latestUpdatedAt),
    });
  };

  return (
    <SettingsRow
      serverScoped
      {...setting("app-quick-actions")}
      settingKeys={["appQuickActions"]}
      description={
        <T>
          Choose which captains and shortcuts appear when long-pressing the mobile app icon (first 4
          slots). The desktop Dock always shows New chat, Show quota, and all active captains.
        </T>
      }
      resetAction={
        isCustom ? (
          <SettingResetButton
            ariaLabel={gt`Reset app icon quick actions to default`}
            onClick={() => saveSlots([])}
          />
        ) : null
      }
    >
      <div className="mt-2 mb-2 space-y-3">
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {activeEntries.map((entry, index) => {
            const label = quickActionLabel(entry, m);
            const subtitle = quickActionSubtitle(entry, m);
            const slotStatus =
              index === 0
                ? gt`Slot ${{ position: index + 1 }} · closest to icon`
                : index < MAX_MOBILE_QUICK_ACTIONS
                  ? gt`Slot ${{ position: index + 1 }}`
                  : isHiddenBeyondMobileSlots(entry)
                    ? gt`Not shown on mobile`
                    : gt`Desktop Dock only`;
            return (
              <div
                key={quickActionEntryKey(entry)}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground" dir="auto">
                    {label}
                  </div>
                  <div className="truncate text-xs text-muted-foreground" dir="auto">
                    {subtitle ? gt`${{ subtitle }} · ${{ slot: slotStatus }}` : slotStatus}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canWrite || index === 0}
                    aria-label={gt`Move ${{ action: label }} up`}
                    onClick={() =>
                      saveSlots(moveAppQuickActionSlot(configuredSlots, captains, index, -1))
                    }
                  >
                    <ArrowUpIcon aria-hidden className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canWrite || index === activeEntries.length - 1}
                    aria-label={gt`Move ${{ action: label }} down`}
                    onClick={() =>
                      saveSlots(moveAppQuickActionSlot(configuredSlots, captains, index, 1))
                    }
                  >
                    <ArrowDownIcon aria-hidden className="size-3.5" />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canWrite || activeEntries.length <= 1}
                    aria-label={gt`Remove ${{ action: label }}`}
                    onClick={() =>
                      saveSlots(removeAppQuickActionSlot(configuredSlots, captains, index))
                    }
                  >
                    <XIcon aria-hidden className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        {availableEntries.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {availableEntries.map((entry) => {
              const label = quickActionLabel(entry, m);
              return (
                <Button
                  key={quickActionEntryKey(entry)}
                  size="xs"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => saveSlots(addAppQuickActionSlot(configuredSlots, captains, entry))}
                >
                  <PlusIcon aria-hidden className="size-3" />
                  <span dir="auto">{label}</span>
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>
    </SettingsRow>
  );
}
