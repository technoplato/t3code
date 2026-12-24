import { SecretProviderKind } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { defineSecretProvider } from "./definition.ts";

const MacOsKeychainSecretProviderConfig = Schema.Struct({});

const SEGMENT = String.raw`[A-Za-z0-9._:@+-]+`;
const KEYCHAIN_REFERENCE = new RegExp(String.raw`^keychain://(${SEGMENT})/(${SEGMENT})$`);
const MAX_REFERENCE_LENGTH = 512;

export function parseMacOsKeychainReference(
  reference: string,
): { readonly service: string; readonly account: string } | null {
  if (reference.length > MAX_REFERENCE_LENGTH) return null;
  const match = KEYCHAIN_REFERENCE.exec(reference);
  if (!match) return null;
  const service = match[1]!;
  const account = match[2]!;
  if (service.startsWith("-") || account.startsWith("-")) return null;
  return { service, account };
}

export const macOsKeychainDefinition = defineSecretProvider({
  kind: SecretProviderKind.make("macos_keychain"),
  label: "macOS Keychain",
  configSchema: MacOsKeychainSecretProviderConfig,
  isReference: (reference) => parseMacOsKeychainReference(reference) !== null,
  referencePlaceholder: "keychain://service-name/account-name",
  invalidReferenceMessage: "Use a Keychain reference like keychain://service-name/account-name.",
});
