import { assert, describe, it } from "@effect/vitest";
import {
  GOLD_STANDARD_SETTING_KEY,
  GOLD_STANDARD_SLASH_COMMAND,
  GOLD_STANDARD_WIRE_MODE,
} from "@t3tools/contracts/goldStandardStrings.on";
import { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import {
  effectiveThreadInteractionMode,
  resolveUserSendInteractionMode,
} from "./interactionMode.ts";

const decodeMode = Schema.decodeUnknownSync(ProviderInteractionMode);
const encodeMode = Schema.encodeUnknownSync(ProviderInteractionMode);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);

describe("P3 — Client-runtime shipped off-side behavior (no swap)", () => {
  it("decodes inbound unoffered mode values (raw and escaped) to default and refuses encoding them", () => {
    assert.strictEqual(decodeMode("default"), "default");
    assert.strictEqual(decodeMode("plan"), "plan");
    assert.strictEqual(decodeMode(GOLD_STANDARD_WIRE_MODE), "default");
    assert.strictEqual(decodeMode(JSON.parse('"\\u0067old-standard"')), "default");
    assert.strictEqual(decodeMode("unoffered-peer-mode"), "default");
    assert.throws(() => encodeMode(GOLD_STANDARD_WIRE_MODE as never));
  });

  it("ServerSettings schema strips unknown mode setting keys on decode", () => {
    assert.isFalse(Object.hasOwn(ServerSettings.fields, GOLD_STANDARD_SETTING_KEY));
    const rawSettings: unknown = {
      [GOLD_STANDARD_SETTING_KEY]: true,
    };
    const decoded = decodeServerSettings(rawSettings);
    assert.isFalse(Object.hasOwn(decoded, GOLD_STANDARD_SETTING_KEY));
  });

  it("effective and send mode helpers never emit unoffered modes and treat slash command as plain text", () => {
    const rawUnoffered = GOLD_STANDARD_WIRE_MODE as never;
    assert.strictEqual(effectiveThreadInteractionMode(rawUnoffered, true), "default");
    assert.strictEqual(resolveUserSendInteractionMode(rawUnoffered, true), "default");
    assert.isString(GOLD_STANDARD_SLASH_COMMAND);
  });
});
