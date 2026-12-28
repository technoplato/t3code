import * as Layer from "effect/Layer";

import * as GoldStandardRunner from "./goldStandard/GoldStandardRunner.on.ts";
import * as GoldStandardService from "./goldStandard/GoldStandardService.on.ts";
import type { InteractionModeRuntimeSeam } from "./interactionModeRuntime.surface.ts";
import * as GoldStandardHandlers from "./mcp/toolkits/goldStandard/handlers.on.ts";
import { GoldStandardToolkit } from "./mcp/toolkits/goldStandard/tools.on.ts";

export const interactionModeRuntime: InteractionModeRuntimeSeam = {
  layerMcpTools: (registerToolkit) =>
    registerToolkit(GoldStandardToolkit, GoldStandardHandlers.layer).pipe(
      Layer.provide(GoldStandardService.layer.pipe(Layer.provide(GoldStandardRunner.layer))),
    ),
};
