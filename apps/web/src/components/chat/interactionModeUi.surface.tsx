import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ReactNode } from "react";

import type { MessageResolver } from "../../i18n/messages";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export interface InteractionModeSlashCommandItem {
  readonly id: string;
  readonly type: "slash-command";
  readonly command: "interaction-mode";
  readonly label: string;
  readonly description: string;
}

export interface InteractionModeCommandPaletteAction {
  readonly kind: "action";
  readonly value: string;
  readonly searchTerms: Array<string>;
  readonly title: string;
  readonly icon: ReactNode;
  readonly run: () => Promise<void>;
}

export interface InteractionModeUiSeam {
  readonly hasExtraModes: boolean;
  readonly useExtraModeBannerItems: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | null;
    readonly interactionMode: ProviderInteractionMode;
    readonly isRunning: boolean;
    readonly hasAssistantReply: boolean;
    readonly resolve: MessageResolver;
  }) => ReadonlyArray<ComposerBannerStackItem>;
  readonly ExtraModeChip: (props: {
    readonly interactionMode?: ProviderInteractionMode;
    readonly size: "sm" | "xs";
    readonly accessDisplay: "label" | "icon" | "hidden";
    readonly onInteractionModeChange?: (mode: ProviderInteractionMode) => void;
  }) => ReactNode;
  readonly ExtraModePermissionsSection: (props: {
    readonly interactionMode?: ProviderInteractionMode;
    readonly onInteractionModeChange?: (mode: ProviderInteractionMode) => void;
  }) => ReactNode;
  readonly ExtraModePermissionsIndicator: (props: {
    readonly interactionMode?: ProviderInteractionMode;
    readonly onInteractionModeChange?: (mode: ProviderInteractionMode) => void;
  }) => ReactNode;
  readonly extraModeSlashCommandItems: (
    resolve: MessageResolver,
  ) => ReadonlyArray<InteractionModeSlashCommandItem>;
  readonly extraModeCommandPaletteActions: (input: {
    readonly iconClassName: string;
    readonly toggleInteractionMode: (() => boolean) | undefined;
    readonly resolve: MessageResolver;
  }) => ReadonlyArray<InteractionModeCommandPaletteAction>;
  readonly extraModeToggleToastTitle: (
    nextMode: ProviderInteractionMode,
    resolve: MessageResolver,
  ) => string | null;
}
