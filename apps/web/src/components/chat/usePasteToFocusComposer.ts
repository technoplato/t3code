import { pasteTextToFocusComposer, shouldRedirectInputToComposer } from "./composerFocusRedirect";
import { isPasteAsTextShortcut } from "@t3tools/client-runtime/text-paste";
import { useEffect, useRef } from "react";
import { isMacPlatform } from "../../lib/utils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { getTerminalFocusOwner } from "../../lib/terminalFocus";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { useOwnerWindow } from "../../lib/ownerWindow";
import {
  describeElementForTelemetry,
  recordInteractionTelemetry,
} from "../../observability/interactionTelemetry";
import { isThreadHistoryMenuOpen } from "../sidebar/threadHistoryMenuStore";
import type { ThreadId } from "@t3tools/contracts";
import type { ComposerHandleRef } from "../../composerHandleContext";
/**
 * Paste-to-focus: the resting composer blurs on a click into the timeline, so a paste that
 * follows has no editable target and would be dropped. This sends it to the composer instead.
 */
export function usePasteToFocusComposer(
  activeThreadId: ThreadId | null,
  composerRef: ComposerHandleRef,
) {
  const pasteAsTextShortcutUntilRef = useRef(0);
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches window keydown and paste capture listeners that route stray pastes into the composer
  useEffect(() => {
    if (!activeThreadId) return;
    const keyHandler = (event: KeyboardEvent) => {
      if (
        shouldRedirectInputToComposer(event) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        pasteAsTextShortcutUntilRef.current = Date.now() + 1_000;
      }
    };
    const handler = (event: ClipboardEvent) => {
      const historyOpen = isThreadHistoryMenuOpen();
      const paletteOpen = isCommandPaletteOpen();
      if (paletteOpen || historyOpen || isInSideChatPane(event.target)) {
        if (historyOpen) {
          recordInteractionTelemetry("web.composerIntercept.blocked", {
            channel: "paste",
            reason: "history-menu-open",
            targetElement: describeElementForTelemetry(event.target),
            activeElement: describeElementForTelemetry(document.activeElement),
            historyOpen: true,
            paletteOpen,
          });
        }
        return;
      }
      if (getTerminalFocusOwner(view.document) !== null) return;
      if (composerRef.current?.isModelPickerOpen()) return;
      const text = pasteTextToFocusComposer(event);
      const clipboardData = event.clipboardData;
      if (text === null || clipboardData === null) return;
      const bypassAutoAttachment = Date.now() <= pasteAsTextShortcutUntilRef.current;
      pasteAsTextShortcutUntilRef.current = 0;
      if (composerRef.current?.pasteTextAtEnd(clipboardData, { bypassAutoAttachment })) {
        recordInteractionTelemetry("web.composerIntercept.redirected", {
          channel: "paste",
          targetElement: describeElementForTelemetry(event.target),
          activeElement: describeElementForTelemetry(document.activeElement),
          historyOpen: false,
          paletteOpen: false,
        });
        event.preventDefault();
        event.stopPropagation();
      }
    };
    view.addEventListener("keydown", keyHandler, true);
    view.addEventListener("paste", handler, true);
    return () => {
      view.removeEventListener("keydown", keyHandler, true);
      view.removeEventListener("paste", handler, true);
    };
  }, [activeThreadId, composerRef, view]);
}
