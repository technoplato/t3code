"use strict";

// Names the two screen signals CardPace.swift (in the expo-widgets patch) follows, so the Live
// Activity is drawn on the slow cores while the phone lies dark on its battery.
// Apple documents neither name and refuses apps that hold them: keep them out of store builds.

const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("expo/config-plugins");

const SIGNALS = `	<key>CardPaceSignals</key>
	<dict>
		<key>blanked</key>
		<string>com.apple.springboard.hasBlankedScreen</string>
		<key>powered</key>
		<string>com.apple.iokit.hid.displayStatus</string>
	</dict>
`;

/** The widget extension's Info.plist with the signals named once, or without them. */
function nameSignals(source, wanted) {
  const bare = source.replace(/\t<key>CardPaceSignals<\/key>\s*<dict>[\s\S]*?<\/dict>\n/, "");
  if (!wanted) return bare;
  const end = bare.lastIndexOf("</dict>");
  if (end < 0) throw new Error("The widget extension's Info.plist has no dictionary.");
  return bare.slice(0, end) + SIGNALS + bare.slice(end);
}

module.exports = function withCardPaceSignals(config, { wanted }) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const plist = path.join(
        cfg.modRequest.platformProjectRoot,
        "ExpoWidgetsTarget",
        "Info.plist",
      );
      fs.writeFileSync(plist, nameSignals(fs.readFileSync(plist, "utf8"), wanted));
      return cfg;
    },
  ]);
};
module.exports.nameSignals = nameSignals;
