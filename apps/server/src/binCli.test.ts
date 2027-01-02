import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import type * as Command from "effect/cli/Command";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";

import { makeCli, runCliWith, shouldTrustSystemCertificatesForCli } from "./binCli.ts";

const CliTestLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

it.effect("root help stubs describe each subcommand like the subcommand itself", () =>
  Effect.gen(function* () {
    const describe = (cli: Command.Command.Any) =>
      cli.subcommands
        .flatMap((group) => group.commands)
        .map(({ name, description, shortDescription }) => ({
          name,
          description,
          shortDescription,
        }));
    const stubs = describe(yield* makeCli({ args: [], cloudEnabled: true }));
    const loaded = describe(yield* makeCli({ cloudEnabled: true }));
    assert.deepStrictEqual(stubs, loaded);
  }),
);

it.effect("makeCli eagerly loads real subcommands for --wizard=true", () =>
  Effect.gen(function* () {
    const cli = yield* makeCli({ args: ["--wizard=true"] });
    const serviceSubcommand = cli.subcommands
      .flatMap((group) => group.commands)
      .find((command) => command.name === "service");
    assert.isDefined(serviceSubcommand);
    const nestedNames = serviceSubcommand.subcommands.flatMap((group) =>
      group.commands.map((command) => command.name),
    );
    assert.include(nestedNames, "status");
    assert.include(nestedNames, "install");
  }),
);

it.effect("runCliWith renders full subcommand help for `t3 --help true service`", () =>
  Effect.gen(function* () {
    yield* runCliWith(["--help", "true", "service"], { version: "0.0.0" });
    const output = (yield* TestConsole.logLines).map(String).join("\n");

    assert.include(output, "t3 service");
    assert.include(output, "install");
    assert.include(output, "status");
  }).pipe(Effect.provide(Layer.merge(CliTestLayer, Layer.fresh(TestConsole.layer)))),
);

it("loads OS system CAs only for server launches and outbound HTTPS CLI subcommands", () => {
  for (const args of [
    [],
    ["--bootstrap-fd", "3"],
    ["--mode=desktop", "--bootstrap-fd", "3"],
    ["--base-dir", "/tmp/t3"],
    ["--base-dir", "status"],
    ["--base-dir", "-h"],
    ["--base-dir", "/tmp/t3", "start"],
    ["./my-project"],
    ["start"],
    ["serve", "--port", "3773"],
    ["update"],
    ["up", "--connect"],
    ["connect", "status"],
    ["feedback", "submit"],
    ["feedback", "submit", "--actual", "-v"],
    ["feedback", "submit", "--", "--help"],
    ["environment", "link"],
    ["policy", "show"],
    ["auth", "status"],
    ["pair", "--tailscale"],
    ["pair", "--tailscale=true"],
    ["status", "--server", "https://t3.example.com"],
    ["browser", "open", "https://example.com"],
  ]) {
    assert.isTrue(shouldTrustSystemCertificatesForCli(args), `expected true for ${args.join(" ")}`);
  }

  for (const args of [
    ["--help"],
    ["-h"],
    ["--version"],
    ["-v"],
    ["--completions", "zsh"],
    ["--completions=zsh"],
    ["update", "--help"],
    ["serve", "-h"],
    ["pair", "--tailscale", "--help"],
    ["help"],
    ["thread", "list"],
    ["--base-dir", "/tmp/t3", "status"],
    ["--base-dir=/tmp/t3", "status"],
    ["--base-dir", "/tmp/t3", "thread", "list"],
    ["thread", "start", "update"],
    ["project", "list"],
    ["provenance", "HEAD"],
    ["blame", "src/index.ts:1"],
    ["usage", "--json"],
    ["status", "--json"],
    ["pair"],
    ["pair", "--tailscale=false"],
    ["app", "."],
    ["browser", "open", "http://127.0.0.1:3000"],
    ["workflow", "list"],
    ["theme", "get"],
    ["trace", "tail"],
    ["service", "status"],
    ["setup"],
    ["setup", "--detect", "--json"],
    ["setup", "--agents", "claude,codex", "--dry-run"],
    ["install"],
    ["uninstall"],
    ["mcp"],
    ["doctor"],
    ["triage"],
    ["__claude-history", "getSessionMessages", "sess-1"],
    ["__ssh-helper", "pick-port"],
    ["acp-mcp-call", "task_status", "{}"],
  ]) {
    assert.isFalse(
      shouldTrustSystemCertificatesForCli(args),
      `expected false for ${args.join(" ")}`,
    );
  }
});
