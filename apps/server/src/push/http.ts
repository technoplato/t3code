import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as DirectPushService from "./DirectPushService.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "directPush",
  Effect.fnUntraced(function* (handlers) {
    const push = yield* DirectPushService.DirectPushService;
    return handlers
      .handle(
        "registerDevice",
        Effect.fn("environment.directPush.registerDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* push.registerDevice(args.payload);
        }),
      )
      .handle(
        "registerLiveActivity",
        Effect.fn("environment.directPush.registerLiveActivity")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* push.registerLiveActivity(args.payload);
        }),
      )
      .handle(
        "unregisterDevice",
        Effect.fn("environment.directPush.unregisterDevice")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* push.unregisterDevice(args.payload.deviceId);
          return { ok: true as const };
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.directPush.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* push.getStatus;
        }),
      )
      .handle(
        "sendTest",
        Effect.fn("environment.directPush.sendTest")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* push.sendTest(args.payload);
        }),
      );
  }),
);
