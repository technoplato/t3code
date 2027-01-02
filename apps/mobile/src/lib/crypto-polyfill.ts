// Hermes on iOS/Android can omit `globalThis.crypto.getRandomValues`; back it with Expo's native CSPRNG.
import * as ExpoCrypto from "expo-crypto";

import {
  installMobileCryptoPolyfill,
  type MobileCryptoPolyfillSource,
} from "./crypto-polyfill-installer";

installMobileCryptoPolyfill(globalThis, ExpoCrypto as unknown as MobileCryptoPolyfillSource);
