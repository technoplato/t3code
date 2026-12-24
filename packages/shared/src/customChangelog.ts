export type ChangelogChangeKind = "added" | "improved" | "fixed";

export interface ChangelogChangeItem {
  readonly kind: ChangelogChangeKind;
  readonly summary: string;
}

export interface ChangelogRelease {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly changes: ReadonlyArray<ChangelogChangeItem>;
}

/**
 * Curated changelog for custom fork builds, shared between CHANGELOG.md and the
 * in-app About screens on web/desktop and mobile.
 */
export const CUSTOM_CHANGELOG: ReadonlyArray<ChangelogRelease> = [
  {
    id: "2026-12-11-artifact-browser-inline-previews-strict-history",
    date: "2026-12-11",
    title:
      "Thread Artifact Browser, Swipeable Gallery, Rich Inline Previews & Strict Visit History",
    changes: [
      {
        kind: "added",
        summary:
          "Added a filterable Artifacts & Media browser across desktop, web, and mobile (Images, Code, Diagrams, Markdown) with search, prev/next stepping, live workspace file previews, and jump-to-message links.",
      },
      {
        kind: "added",
        summary:
          "Widened image viewing across iOS and web/desktop so tapping any image lets you swipe or arrow through every image in the entire chat, with sliding-window preloading on iOS.",
      },
      {
        kind: "added",
        summary:
          "Added global and per-thread Inline previews (on by default) to render linked images/GIFs, first-page PDF previews (native PDFKit on iOS), and compressed Markdown docs inline in chat.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed History showing unvisited threads and subagent screens so History only lists threads you explicitly opened.",
      },
      {
        kind: "fixed",
        summary:
          "Expanded the mobile composer automatically when pasting or attaching images with media placed below the text input line so the prompt box stays easy to tap.",
      },
    ],
  },
  {
    id: "2026-12-10-swipe-back-scroll-memory-history-sheet",
    date: "2026-12-10",
    title: "Swipe-Back, Cross-Device Scroll Memory, New-Answer Landing & History Sheet",
    changes: [
      {
        kind: "fixed",
        summary:
          "Fixed iOS/iPadOS/visionOS swipe-back from threads to the main page even with the custom long-press History back button, plus added a swipe fallback for root threads and hidden split-view sidebars.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed the iOS 27 chat History button (and trailing tools) collapsing into an overflow menu on chats with longer titles, and fixed History excluding the currently open thread and syncing the Threads tab on navigation.",
      },
      {
        kind: "added",
        summary:
          "Remembered and synced per-thread scroll positions across all paired devices so reopening a thread restores exactly where you scrolled instead of snapping to the bottom.",
      },
      {
        kind: "added",
        summary:
          "Opening a thread with a new unseen answer now lands at the beginning of the newest assistant message instead of the end.",
      },
      {
        kind: "improved",
        summary:
          "Always show the History button in the chat toolbar across desktop, web, and mobile, and upgraded mobile History to a full-height spacious modal sheet modeled on the desktop card layout.",
      },
    ],
  },
  {
    id: "2026-12-09-vision-pro-chat-nav-targeting",
    date: "2026-12-09",
    title: "Vision Pro Eye-Targeting for Chat Navigation Controls",
    changes: [
      {
        kind: "fixed",
        summary:
          "Made the chat Previous/Next message and Back to Playhead controls reliably eye-targetable on Apple Vision Pro with in-bounds layout, independent 56 pt circular gaze-highlighted targets (≥ 72 pt center-to-center spacing), immediate press/scrub feedback, and a distinct arrow-to-line playhead icon.",
      },
    ],
  },
  {
    id: "2026-12-06-long-press-back-thread-history",
    date: "2026-12-06",
    title: "Long-Press Back for Thread History Picker",
    changes: [
      {
        kind: "added",
        summary:
          "Long-pressing Back from within a thread opens the Thread History picker on iPhone, iPad, Apple Vision Pro, Android, and macOS Desktop while keeping quick-tap back and native iOS swipe-back gestures intact.",
      },
    ],
  },
  {
    id: "2026-12-05-self-hosted-instantdb-thread-sharing",
    date: "2026-12-05",
    title: "Self-Hosted InstantDB Thread & Message Sharing",
    changes: [
      {
        kind: "added",
        summary:
          "Added self-hosted InstantDB thread and message sharing at threads.pisspoursoftware.xyz with always-public AI-summarized OG links (/og/<slug>) and message-level deep links (/t3/<threadId>/<messageId>).",
      },
      {
        kind: "added",
        summary:
          "Added in-T3 agent summarization and auto-generated collectible 1200×630 OG artwork with chapter rails, highlights, Thread DNA strips, and pre-publish secret/PII redaction.",
      },
      {
        kind: "added",
        summary:
          "Added Public, Cloudflare Access user allowlist, and Private visibility modes, On Air live streaming with viewer presence, anchored reactions/comments, read cursors, global revoke kill switch, and the t3_thread_share MCP tool across desktop, web, iPhone, iPad, and Apple Vision Pro.",
      },
    ],
  },
  {
    id: "2026-12-05-direct-apns-and-cross-device-read-cleanup",
    date: "2026-12-05",
    title: "Direct Apple APNs Notifications & Cross-Device Read Cleanup",
    changes: [
      {
        kind: "added",
        summary:
          "Added direct Apple APNs push delivery signed with your own Apple Developer key so thread completions, approvals, input prompts, and failures alert all paired Apple devices (iPhone, iPad, Apple Vision Pro, and Mac) regardless of where the thread started.",
      },
      {
        kind: "added",
        summary:
          "Added cross-device notification cleanup across iPhone, iPad, Apple Vision Pro, and Mac desktop (including background silent APNs pushes and live thread-visit reconciliation) so delivered notifications and badges clear everywhere as soon as threads are read or resolved.",
      },
      {
        kind: "added",
        summary:
          "Added an iOS app icon long-press Quick Action (Unread notifications plus top unread threads) and a dedicated Settings → Unread notifications screen on iOS/iPadOS/visionOS with direct navigation into each thread and Mark all read.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed tapping a push notification while already in a different thread on iOS so reused collapse IDs are never dropped and navigation always switches cleanly to the target thread.",
      },
      {
        kind: "improved",
        summary:
          "Enabled the mobile Settings → Notifications toggle on custom fork builds without requiring T3 Connect.",
      },
    ],
  },
  {
    id: "2026-12-03-install-auto-restart-and-resume",
    date: "2026-12-03",
    title: "Automatic Install Restart & Work Continuation",
    changes: [
      {
        kind: "added",
        summary:
          "Updated install:mac (including --laptop remote sync) and added restart:mac to gracefully restart T3 Code (Custom) whenever a running app needs the new build, verify continueThreadsAfterServerUpdate readiness, and confirm active work resumes automatically on the relaunched build.",
      },
    ],
  },
  {
    id: "2026-12-02-mobile-thread-history-button",
    date: "2026-12-02",
    title: "Cross-Device Thread Navigation History & Mobile History Button",
    changes: [
      {
        kind: "fixed",
        summary:
          "Fixed Cmd+Y (Thread History) and other Cmd menu shortcuts (Command Palette, File Picker, Project Search, Model Picker, and composer controls) being swallowed or blocked while focused in input boxes, with clean overlay handoffs between menus.",
      },
      {
        kind: "added",
        summary:
          "Added Cmd+Y / Ctrl+Y shortcut to open the Thread History menu with higher-contrast keyboard selection, 2–3 line summaries of the latest model message, live status badges, Read/Unread indicators, and activity/visit timestamps across Mac, web, iPad, and iPhone.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed Antigravity 'Provider session failed to open' errors after installing a new Mac build while T3 Code is running by matching preflight output line-by-line, falling back to PATH node if needed, and atomically staging/signing/swapping the Mac app bundle.",
      },
      {
        kind: "added",
        summary:
          "Added the thread History menu button across iPhone, iPad, and Android headers (inside threads and on workspace list/sidebar headers) to jump back to recently visited threads in one tap.",
      },
      {
        kind: "added",
        summary:
          "Synced thread navigation history across all logged-in T3 instances and connected servers (Mac desktop, web, iPhone, iPad, and Android) with automatic startup seeding and server-tracked thread-open fallback.",
      },
      {
        kind: "fixed",
        summary: "Fixed mobile thread visits not saving to local preferences when opening threads.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed jump-to-bottom and up/down message navigation buttons not showing when threads, turns, or thought patterns are expanded across mobile, web, and Mac desktop.",
      },
    ],
  },
  {
    id: "2026-12-01-tool-call-collapse-and-mac-signing",
    date: "2026-12-01",
    title: "Per-Thread & Global Tool-Call Collapse Controls and Signed Mac Builds",
    changes: [
      {
        kind: "added",
        summary:
          "Added per-thread and global tool-call collapse/expand controls across thread title menus, list right-click menus, desktop Thread Details, and inline quick actions (Thread / Global) on tool call rows, groups, and subagent groups on desktop, web, and mobile.",
      },
      {
        kind: "improved",
        summary:
          "Signed local Mac custom builds with your personal Apple Developer certificate (4EC72DECN9) so macOS Accessibility, Automation, and Keychain permissions stay intact across rebuilds.",
      },
    ],
  },
  {
    id: "2026-11-30-usage-provider-and-card-reorder",
    date: "2026-11-30",
    title: "Drag-to-Reorder Usage Providers & Cards",
    changes: [
      {
        kind: "added",
        summary:
          "Added drag-to-reorder for provider sections and individual quota cards within each provider on Usage → Limits across mobile, web, and desktop, plus Reset card order in the sort/filter menu.",
      },
    ],
  },
  {
    id: "2026-11-29-swipe-down-keyboard-and-thread-sync",
    date: "2026-11-29",
    title: "Swipe-Down Keyboard Dismissal & Safe Beta→Custom Thread Sync",
    changes: [
      {
        kind: "improved",
        summary:
          "Swiping down in the mobile thread feed, composer bar, or new-thread draft screen now dismisses the keyboard (interactive dismissal on iOS, on-drag on Android).",
      },
      {
        kind: "added",
        summary:
          "Added sync:beta-threads script to safely merge all threads and attachments from ~/.t3 into ~/.t3-custom with automatic backups and integrity checks while preserving Custom threads.",
      },
    ],
  },
  {
    id: "2026-11-27-thinking-adt-and-title-menu",
    date: "2026-11-27",
    title: "Multi-Window (Mac & iPad), Thinking Visibility States & Changelog",
    changes: [
      {
        kind: "added",
        summary:
          "Added multi-window support on Mac and iPad: open any thread in a new window from list item right-click / long-press menus or the thread title dropdown menu, plus File → New Window (Cmd+Option+N) on Mac.",
      },
      {
        kind: "improved",
        summary:
          "Replaced overlapping thinking and tool-call booleans with an explicit thinking visibility state (Hidden, Collapsed, Expanded) so toggling thinking works even in Zen mode or when tool calls auto-expand.",
      },
      {
        kind: "added",
        summary:
          "Added per-thread thinking visibility overrides in desktop Thread Details, inline trace quick actions (Thread / Global), and the mobile thread title menu.",
      },
      {
        kind: "added",
        summary:
          "Added long-click / tap-and-hold on chat titles (web, desktop, iOS, iPadOS, and Android) to open the full thread action menu.",
      },
      {
        kind: "added",
        summary:
          "Added this changelog in Settings → About on desktop, web, and mobile, plus CHANGELOG.md in the repository.",
      },
      {
        kind: "fixed",
        summary:
          "Folded Antigravity ask_question _other fields cleanly and wrapped custom answer inputs on mobile.",
      },
    ],
  },
  {
    id: "2026-11-25-navigation-and-activity",
    date: "2026-11-25",
    title: "Message Scrubbing, Thread History & Auto-Expanded Activity",
    changes: [
      {
        kind: "added",
        summary:
          "Added variable-speed hold/drag scrubbing and automatic earlier-history paging to message step arrows, plus ?from= deep-link landing.",
      },
      {
        kind: "added",
        summary: "Added a Slack-style thread navigation history button in the desktop/web header.",
      },
      {
        kind: "added",
        summary: "Enabled direct drag-and-drop thread reordering in mobile thread lists.",
      },
      {
        kind: "improved",
        summary:
          "Auto-expanded individual tool calls and subagent groups with unified activity scroll box height presets (Default, Tall, Full).",
      },
    ],
  },
  {
    id: "2026-11-24-custom-builds-and-quota",
    date: "2026-11-24",
    title: "Custom Fork Builds, Quota Pickers & Thinking Defaults",
    changes: [
      {
        kind: "added",
        summary:
          "Displayed remaining quota per login and model directly in model pickers, backed by a tagged-union quota model.",
      },
      {
        kind: "improved",
        summary:
          "Opened thinking traces by default on mobile in a taller reading box with one-tap reveal.",
      },
      {
        kind: "added",
        summary:
          "Added CUSTOM-badged app icons and isolated fork bundle IDs/packages for iOS, iPadOS, Android, and macOS builds.",
      },
      {
        kind: "fixed",
        summary:
          "Kept fork builds off upstream analytics, relay, crash reports, and OTA updates by default, and fixed deep links for custom bundle schemes.",
      },
    ],
  },
  {
    id: "2026-11-22-bulk-actions-and-limits",
    date: "2026-11-22",
    title: "Sidebar Multi-Select, Message Stepping & Usage Limits",
    changes: [
      {
        kind: "added",
        summary:
          "Added sidebar multi-select mode with bulk snooze and settle actions, plus an inbox sort toggle (recently done vs. longest waiting).",
      },
      {
        kind: "added",
        summary:
          "Added message stepping buttons and Cmd+Up / Cmd+Down hardware keyboard shortcuts on mobile and desktop.",
      },
      {
        kind: "added",
        summary:
          "Added filtering, sorting, and drag-reordering of provider accounts on the Usage Limits view, plus remaining-quota sorting in thread settings and agent delegation.",
      },
      {
        kind: "added",
        summary:
          "Added opt-in client view export reporting the active thread and device, and deep linking directly to a specific message.",
      },
      {
        kind: "fixed",
        summary:
          "Fixed Antigravity swarm worker completion waiting, command hold timeout reporting, and temp directory cleanup while child processes are active.",
      },
    ],
  },
];
