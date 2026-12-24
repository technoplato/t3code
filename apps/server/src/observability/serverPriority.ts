import * as HostProcess from "@t3tools/shared/HostProcess";
import { raiseDatabaseThreads } from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as NodeModule from "node:module";

// A single-executable server resolves packages on disk only through `require`.
const requireForKoffi = NodeModule.createRequire(import.meta.url);

// <sys/resource.h>. The role needs no admin rights.
const PRIO_DARWIN_ROLE = 6;
const PRIO_DARWIN_ROLE_UI = 2;

class ServerPriorityError extends Schema.TaggedError<ServerPriorityError>()("ServerPriorityError", {
  cause: Schema.Defect(),
}) {}

/**
 * Puts this server one step ahead of the agents and builds it starts. macOS gives them all the same
 * base priority (31), so under load the server waits in line with every compiler and sync lags for
 * seconds. The UI role lifts the main thread to 46 and lets database threads started later ask for
 * the same; child processes keep 31.
 */
export const raiseServerPriority = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return false;
  const result = yield* Effect.try({
    try: () => {
      const koffi = requireForKoffi("koffi") as typeof import("koffi");
      const setpriority = koffi
        .load("/usr/lib/libSystem.B.dylib")
        .func("int setpriority(int which, unsigned int who, int prio)");
      return setpriority(PRIO_DARWIN_ROLE, 0, PRIO_DARWIN_ROLE_UI) as number;
    },
    catch: (cause) => new ServerPriorityError({ cause }),
  }).pipe(Effect.orElseSucceed(() => -1));
  if (result !== 0) {
    yield* Effect.logWarning("server priority not raised");
    return false;
  }
  raiseDatabaseThreads(requireForKoffi.resolve("koffi"));
  return true;
});
