import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  GOLD_STANDARD_INTERACTION_MODE,
  GOLD_STANDARD_SLASH_COMMAND,
  interactionModeClient,
} from "@t3tools/client-runtime/interaction-mode.on";
import { T, msg, useGT } from "gt-react";
import { BadgeCheckIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { goldStandardBannerItem } from "./ComposerGoldStandardBanner.on";
import type { InteractionModeUiSeam } from "./interactionModeUi.surface";

const GOLD_COMMAND_DESCRIPTION = msg("Toggle Gold Standard verification mode for this thread");
const GOLD_PALETTE_TITLE = msg("Toggle Gold Standard mode");
const GOLD_ENABLED_TOAST = msg("Gold Standard mode enabled");
const GOLD_DISABLED_TOAST = msg("Gold Standard mode turned off");

export const interactionModeUi: InteractionModeUiSeam = {
  hasExtraModes: true,
  useExtraModeBannerItems: (input) => {
    const banner = goldStandardBannerItem(
      {
        interactionMode: input.interactionMode,
        isRunning: input.isRunning,
        hasAssistantReply: input.hasAssistantReply,
        run: null,
        runStatus: "on",
      },
      input.resolve,
    );
    return banner !== null ? [banner] : [];
  },
  ExtraModeChip: function GoldStandardModeChip(props) {
    const gt = useGT();
    if (
      !interactionModeClient.isExtraInteractionMode(props.interactionMode) ||
      props.onInteractionModeChange === undefined
    ) {
      return null;
    }
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <ComposerControl
              type="button"
              size={props.size}
              className="ps-1.5 text-warning"
              aria-label={gt`Gold Standard mode enabled. Click to turn off.`}
              data-gold-standard-active="true"
              onClick={() =>
                props.onInteractionModeChange?.(
                  interactionModeClient.toggleExtraInteractionMode(props.interactionMode),
                )
              }
            />
          }
        >
          <ComposerControlIcon icon={BadgeCheckIcon} size={props.size} className="text-current" />
          <span
            data-composer-control-label
            className={props.accessDisplay === "icon" ? "sr-only" : undefined}
          >
            <T>Gold Standard</T>
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">
          <T>
            Gold Standard mode: fast clarifying questions, blind multi-model verification, and
            3-route recursive decomposition. Click to turn off.
          </T>
        </TooltipPopup>
      </Tooltip>
    );
  },
  ExtraModePermissionsSection: function GoldStandardPermissionsSection(props) {
    if (props.onInteractionModeChange === undefined) return null;
    const active = interactionModeClient.isExtraInteractionMode(props.interactionMode);
    return (
      <div className="mt-1 border-t border-border/60 pt-2">
        <MenuPrimitive.CheckboxItem
          checked={active}
          onCheckedChange={(checked) =>
            props.onInteractionModeChange?.(checked ? GOLD_STANDARD_INTERACTION_MODE : "default")
          }
          closeOnClick
          className="flex w-full cursor-pointer items-start justify-between gap-2 rounded-md px-1.5 py-1.5 text-left outline-none data-highlighted:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <div className="grid gap-0.5">
            <span className="flex items-center gap-1.5 font-medium text-foreground text-xs">
              <BadgeCheckIcon
                aria-hidden="true"
                className={active ? "size-3.5 text-warning" : "size-3.5 text-muted-foreground"}
              />
              <T>Gold Standard</T>
            </span>
            <span className="text-muted-foreground text-xs leading-4">
              <T>Fast clarifying questions + 3-route blind verification.</T>
            </span>
          </div>
          <span
            aria-hidden="true"
            className={
              active
                ? "mt-0.5 rounded-full bg-warning-surface px-1.5 py-0.5 font-medium text-2xs text-warning"
                : "mt-0.5 rounded-full bg-input/60 px-1.5 py-0.5 text-2xs text-muted-foreground"
            }
          >
            {active ? <T>On</T> : <T>Off</T>}
          </span>
        </MenuPrimitive.CheckboxItem>
      </div>
    );
  },
  ExtraModePermissionsIndicator: function GoldStandardPermissionsIndicator(props) {
    if (
      !interactionModeClient.isExtraInteractionMode(props.interactionMode) ||
      props.onInteractionModeChange === undefined
    ) {
      return null;
    }
    return <BadgeCheckIcon aria-hidden="true" className="size-3 text-warning" />;
  },
  extraModeSlashCommandItems: (resolve) => [
    {
      id: "slash:gold",
      type: "slash-command",
      command: "interaction-mode",
      label: GOLD_STANDARD_SLASH_COMMAND,
      description: resolve(GOLD_COMMAND_DESCRIPTION),
    },
  ],
  extraModeCommandPaletteActions: (input) =>
    input.toggleInteractionMode === undefined
      ? []
      : [
          {
            kind: "action",
            value: "action:toggle-gold-standard",
            searchTerms: ["gold standard", "gold", "verify", "audit", "interaction mode", "toggle"],
            title: input.resolve(GOLD_PALETTE_TITLE),
            icon: <BadgeCheckIcon className={input.iconClassName} />,
            run: async () => {
              input.toggleInteractionMode?.();
            },
          },
        ],
  extraModeToggleToastTitle: (nextMode, resolve) =>
    resolve(nextMode === GOLD_STANDARD_INTERACTION_MODE ? GOLD_ENABLED_TOAST : GOLD_DISABLED_TOAST),
};
