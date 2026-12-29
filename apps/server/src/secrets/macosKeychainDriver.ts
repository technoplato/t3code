import * as NodeOS from "node:os";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import {
  macOsKeychainDefinition,
  parseMacOsKeychainReference,
} from "@t3tools/secret-provider-definitions/registry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";

const SECURITY_BINARY = "/usr/bin/security";
const READ_TIMEOUT = Duration.seconds(15);

function realLoginHome(): string {
  try {
    const dir = NodeOS.userInfo().homedir;
    if (dir && dir.trim().length > 0) return dir;
  } catch {
    // Fallback below if userInfo is unavailable.
  }
  return NodeOS.homedir();
}

const runSecurity = Effect.fn("MacOsKeychainDriver.runSecurity")(function* (
  args: ReadonlyArray<string>,
) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin") {
    return { code: 1, stdout: "", stderr: "macOS Keychain is only available on macOS." };
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: realLoginHome(),
  };
  return yield* spawnAndCollect(
    SECURITY_BINARY,
    ChildProcess.make(SECURITY_BINARY, [...args], { env }),
  ).pipe(
    Effect.timeoutOption(READ_TIMEOUT),
    Effect.map((outcome) =>
      Option.isSome(outcome) ? outcome.value : { code: 1, stdout: "", stderr: "Timed out." },
    ),
    Effect.orElseSucceed(() => ({ code: 1, stdout: "", stderr: "Execution failed." })),
  );
});

/** Checks item presence in macOS Keychain without reading its secret value. */
export const hasMacOsKeychainItem = Effect.fn("MacOsKeychainDriver.hasMacOsKeychainItem")(
  function* (input: { readonly service: string; readonly account: string }) {
    const result = yield* runSecurity([
      "find-generic-password",
      "-s",
      input.service,
      "-a",
      input.account,
    ]);
    return result.code === 0;
  },
);

const readOne = Effect.fn("MacOsKeychainDriver.readOne")(function* (reference: string) {
  const parsed = parseMacOsKeychainReference(reference);
  if (!parsed) return undefined;
  const result = yield* runSecurity([
    "find-generic-password",
    "-s",
    parsed.service,
    "-a",
    parsed.account,
    "-w",
  ]);
  if (result.code !== 0) {
    yield* Effect.logWarning("Could not read secret from macOS Keychain", {
      exitCode: result.code,
    });
    return undefined;
  }
  const value = result.stdout.replace(/[\r\n]+$/, "");
  return value.trim().length > 0 ? value : undefined;
});

export const driver = defineSecretProviderDriver({
  kind: macOsKeychainDefinition.kind,
  definition: macOsKeychainDefinition,
  read: Effect.fn("MacOsKeychainDriver.read")(function* (_config, references) {
    return yield* Effect.forEach(references, readOne, { concurrency: 4 });
  }),
});
