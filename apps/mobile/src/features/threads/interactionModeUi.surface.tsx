import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { M } from "gt-react-native";
import type { ReactNode } from "react";

export interface MobileInteractionModeToggle {
  readonly id: string;
  readonly mode: ProviderInteractionMode;
  readonly label: (m: M) => string;
}

export interface MobileInteractionModeStatusStripProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
  readonly threadInteractionMode: ProviderInteractionMode;
  readonly isRunning: boolean;
  readonly hasAssistantReply: boolean;
}

export interface MobileInteractionModeUiSeam {
  readonly extraInteractionModeToggles: ReadonlyArray<MobileInteractionModeToggle>;
  readonly extraModeToggleToastTitle: (
    nextMode: ProviderInteractionMode,
    resolve: M,
  ) => string | null;
  readonly InteractionModeStatusStrip: (props: MobileInteractionModeStatusStripProps) => ReactNode;
}
