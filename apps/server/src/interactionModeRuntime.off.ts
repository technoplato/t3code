import * as Layer from "effect/Layer";

import type { InteractionModeRuntimeSeam } from "./interactionModeRuntime.surface.ts";

export const interactionModeRuntime: InteractionModeRuntimeSeam = {
  layerMcpTools: () => Layer.empty,
};
