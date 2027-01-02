import { readAloudButtonAction } from "@t3tools/client-runtime/read-aloud";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { msg } from "gt-i18n";
import { memo, useEffect, useSyncExternalStore } from "react";
import { Platform } from "nitro-ui-core";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { readAloudController, warmReadAloud } from "./playback.ts";
import { useNitroReadAloudSettings } from "./readAloudSync.ts";

const BUTTON_LAYOUT = {
  width: 30,
  height: 30,
  alignItems: "center",
  justifyContent: "center",
} as const;

/** Shows `title` and the error when reading message `id` failed. */
export function alertReadAloudError(id: string, title: string): void {
  const result = readAloudController.getSnapshot();
  if (result.id === id && result.status === "error" && result.error) {
    alert(title, result.error);
  }
}

export interface ReadAloudButtonProps {
  readonly id: string;
  readonly text: string;
  readonly windowsDrivePaths: boolean | undefined;
}

export const ReadAloudButton = memo(function ReadAloudButton(props: ReadAloudButtonProps) {
  const settings = useNitroReadAloudSettings();
  if (settings.provider === "off") return null;
  return <EnabledReadAloudButton {...props} settings={settings} />;
});

function EnabledReadAloudButton({
  id,
  text,
  windowsDrivePaths,
  settings,
}: ReadAloudButtonProps & { readonly settings: ReadAloudSettings }) {
  const theme = useTheme();
  const m = useMessages();
  const action = useSyncExternalStore(
    readAloudController.subscribe,
    () => readAloudButtonAction(readAloudController.getSnapshot(), id),
    () => readAloudButtonAction(readAloudController.getSnapshot(), id),
  );

  useEffect(() => warmReadAloud(settings), [settings]);

  const reading = action !== "read";
  const label =
    action === "cancel"
      ? m(msg("Cancel speech generation"))
      : action === "stop"
        ? m(msg("Stop reading"))
        : action === "resume"
          ? m(msg("Resume reading"))
          : m(msg("Read aloud"));

  return (
    <Pressable
      onPress={() => {
        void readAloudController
          .toggle(id, text, settings, { windowsDrivePaths })
          .then(() => alertReadAloudError(id, m(msg("Could not read aloud"))));
      }}
      accessibilityTitle={label}
      layout={BUTTON_LAYOUT}
    >
      <Icon
        name={Platform.OS === "ios" ? "speaker.wave.2" : "waveform"}
        size={13}
        color={reading ? theme.foreground : theme.iconSubtle}
      />
    </Pressable>
  );
}
