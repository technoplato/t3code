import { makeSecretProviderDefinitionRegistry } from "@t3tools/secret-provider-core/shared/definition";
import { macOsKeychainDefinition } from "@t3tools/secret-provider-core/shared/macosKeychain";
import * as OnePassword from "@t3tools/secret-provider-onepassword/shared/definition";

export {
  macOsKeychainDefinition,
  parseMacOsKeychainReference,
} from "@t3tools/secret-provider-core/shared/macosKeychain";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
  macOsKeychainDefinition,
]);
