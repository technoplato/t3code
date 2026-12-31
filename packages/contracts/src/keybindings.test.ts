import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

import { KeybindingCommand, ResolvedKeybindingsConfig } from "./keybindings.ts";

const decode = <S extends Schema.Top>(
  schema: S,
  input: unknown,
): Effect.Effect<Schema.Schema.Type<S>, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(schema as never)(input) as Effect.Effect<
    Schema.Schema.Type<S>,
    Schema.SchemaError,
    never
  >;

const shortcut = {
  key: "p",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: true,
};

it.effect("drops resolved rules with commands this build does not know", () =>
  Effect.gen(function* () {
    const parsed = yield* decode(ResolvedKeybindingsConfig, [
      { command: "terminal.toggle", shortcut },
      { command: "someFuture.toggle", shortcut },
      { command: "filePicker.toggle", shortcut },
    ]);
    assert.deepEqual(
      parsed.map((rule) => rule.command),
      ["terminal.toggle", "filePicker.toggle"],
    );
  }),
);

it.effect(
  "accepts captain.open.<threadId> for UUID and mcp:launch IDs and rejects invalid IDs",
  () =>
    Effect.gen(function* () {
      const uuidCommand = "captain.open.d9805f8b-3d92-469b-9e84-44ebf89b8cb4";
      const mcpCommand =
        "captain.open.mcp:launch:86d111ff589903f4107f4877f2d96eec6c43a3544d57d29834fad3c2fff35529";

      assert.equal(yield* decode(KeybindingCommand, uuidCommand), uuidCommand);
      assert.equal(yield* decode(KeybindingCommand, mcpCommand), mcpCommand);

      const parsed = yield* decode(ResolvedKeybindingsConfig, [
        { command: uuidCommand, shortcut },
        { command: mcpCommand, shortcut },
        { command: "captain.open.", shortcut },
        { command: "captain.open.has space", shortcut },
        { command: `captain.open.${"a".repeat(129)}`, shortcut },
        { command: "captain.open.:leading-colon", shortcut },
      ]);
      assert.deepEqual(
        parsed.map((rule) => rule.command),
        [uuidCommand, mcpCommand],
      );
    }),
);
