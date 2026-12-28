import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { ReactNode } from "react";

import type { useMessages } from "../../i18n/messages.ts";

export type NitroMessageResolver = ReturnType<typeof useMessages>;

export interface NitroInteractionModeToggle {
  readonly key: string;
  readonly mode: ProviderInteractionMode;
  readonly label: (m: NitroMessageResolver) => string;
}

export interface NitroInteractionModeStatusCardProps {
  readonly threadRef: ScopedThreadRef;
  readonly shellInteractionMode: ProviderInteractionMode;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
}

export interface NitroInteractionModeUiSeam {
  readonly extraInteractionModeToggles: ReadonlyArray<NitroInteractionModeToggle>;
  readonly extraModeToggleToastTitle: (
    nextMode: ProviderInteractionMode,
    m: NitroMessageResolver,
  ) => string | null;
  readonly InteractionModeStatusCard: (props: NitroInteractionModeStatusCardProps) => ReactNode;
}
