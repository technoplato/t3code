// Shared with the client settings form; keep schema code browser-safe.
import { TrimmedString } from "@t3tools/contracts/baseSchemas";
import { CustomModelSetting } from "@t3tools/contracts/model";
import {
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  secretSetting,
} from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

const EndpointUrlSetting = TrimmedString.check(
  Schema.makeFilter((value) => {
    if (value === "") return true;
    if (!URL.canParse(value)) return "Enter a valid http:// or https:// server URL.";
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "Server URL must use http:// or https://.";
    }
    if (parsed.username !== "" || parsed.password !== "") {
      return "Use the API key field instead of credentials in the server URL.";
    }
    return true;
  }),
);

const PositiveIntegerString = TrimmedString.check(Schema.isPattern(/^(?:|[1-9]\d{0,8})$/));

const PositiveIntegerSetting = Schema.Union([
  PositiveIntegerString,
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 })).pipe(
    Schema.decodeTo(
      PositiveIntegerString,
      SchemaTransformation.transform({
        decode: (value) => String(value),
        encode: (value) => Number(value),
      }),
    ),
  ),
]);

export const PiSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    endpointUrl: EndpointUrlSetting.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server URL",
        description: "OpenAI-compatible or llama.cpp server URL.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:8080",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    apiKey: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key",
        description: "Only if that server asks for one.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    endpointModel: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Model ID",
        description: "Model ID to use when the server lists several or none.",
        providerSettingsForm: {
          placeholder: "Automatic",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    contextWindow: PositiveIntegerSetting.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Context window",
        description: "Token limit per session for automatic compaction.",
        providerSettingsForm: {
          placeholder: "Automatic",
          short: true,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    maxOutputTokens: PositiveIntegerSetting.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Max output tokens",
        description: "Maximum tokens per model response.",
        providerSettingsForm: {
          placeholder: "16384",
          short: true,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    binaryPath: makeBinaryPathSetting("pi").pipe(
      Schema.annotateKey({
        title: "Command",
        description: "Program to run, as a name or a full path.",
        providerSettingsForm: { placeholder: "pi", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Config folder",
        description: "Where Pi keeps its settings, models and sessions. Sets PI_CODING_AGENT_DIR.",
        providerSettingsForm: { placeholder: "~/.pi/agent", clearWhenEmpty: "omit" },
      }),
    ),
    launchArgs: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Extra arguments for pi --mode rpc.",
        providerSettingsForm: { clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: [
      "endpointUrl",
      "apiKey",
      "endpointModel",
      "contextWindow",
      "maxOutputTokens",
      "binaryPath",
      "homePath",
      "launchArgs",
    ],
  },
);
export type PiSettings = typeof PiSettings.Type;
