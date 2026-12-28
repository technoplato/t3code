import type * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import type * as McpServer from "effect/ai/McpServer";

import type * as McpHttpServer from "./mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import type * as OrchestratorMcpService from "./mcp/OrchestratorMcpService.ts";
import type * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";

export type RegisterMcpToolkitFn = typeof McpHttpServer.toolkitRegistration;

export type InteractionModeMcpToolLayerRequirements =
  | McpServer.McpServer
  | McpServer.McpRequest<"Requires", McpInvocationContext.McpInvocationContext>
  | FileSystem.FileSystem
  | Path.Path
  | ThreadManagementService.ThreadManagementService
  | OrchestratorMcpService.OrchestratorMcpService;

export interface InteractionModeRuntimeSeam {
  readonly layerMcpTools: (
    registerToolkit: RegisterMcpToolkitFn,
  ) => Layer.Layer<never, never, InteractionModeMcpToolLayerRequirements>;
}
