import { assert, it } from "vite-plus/test";

import { MAC_PERMISSION_SETTINGS_URLS, MAC_PERMISSION_SETUP_TITLES } from "./MacPermission.ts";

it("exposes Privacy_Bluetooth in macOS permission settings URLs and setup titles", () => {
  assert.equal(
    MAC_PERMISSION_SETTINGS_URLS.bluetooth,
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth",
  );
  assert.equal(MAC_PERMISSION_SETUP_TITLES.bluetooth, "Set up Bluetooth");
});
