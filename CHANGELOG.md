# Changelog

All notable changes to this custom T3 Code fork are documented in this file and surfaced in **Settings → About → Changelog** across desktop, web, and mobile.

## 2026-12-11 — Thread Artifact Browser, Full-Thread Swipeable Gallery, Rich Inline Previews & Strict Visit History

### Added

- Added **Artifacts & Media** browser across desktop, web, iPhone, iPad, and Apple Vision Pro (reachable from the chat header, thread menu, sidebar menu, and Command Palette) with category filters (`All`, `Images`, `Code`, `Diagrams`, `Markdown`), search filtering, prev/next artifact stepping, live workspace file previews, and jump-to-message navigation.
- Added full-thread swipeable image gallery across iOS and web/desktop: tapping any image in chat opens every image in the conversation with left/right swipe & arrow stepping and sliding-window preloading on iOS.
- Added per-thread and global **Inline previews** (`expandInlineAssetsByDefault`, on by default, configurable in Appearance/Chat settings and per thread in the thread menu) to richly preview linked images/GIFs, PDF first pages (native iOS `PDFKit` thumbnails & web PDF preview), and compressed Markdown documents inline in chat.

### Fixed

- Fixed History showing unvisited threads and subagent screens: subagent projections no longer inherit parent `opens`, subagent threads are excluded from History and visit tracking, and History now reflects only screens explicitly visited by the user.
- Fixed mobile and mobile-web composer image paste/drag layout: pasting or attaching media now expands the composer with attachments embedded below the text line so the prompt box remains clickable.

## 2026-12-10 — Swipe-Back, Cross-Device Scroll Memory, New-Answer Landing & Full History Sheet

### Added

- Synced per-thread scroll positions across all paired devices (Mac M5, Mac laptop, iPhone, iPad, Apple Vision Pro, web) using canonical item anchors (`ServerSettings.threadScrollPositions`, LWW per thread) so reopening a thread restores exactly where you were scrolled instead of jumping to the bottom.
- Opening a thread with a new unseen assistant answer (from the thread list, history, or deep links) now lands at the beginning of the newest assistant message rather than the end.
- Always show the **History** button in the chat view toolbar across desktop, web, and mobile so you can switch to another thread in history from within any chat.
- Upgraded mobile **History** into a spacious, full-height desktop-style modal sheet (`ThreadHistorySheet`) with project favicons, unread indicators, semantic status badges, multi-line message previews, and visited timestamps, while keeping long-press on the thread Back button for quick history access.

### Fixed

- Fixed native iOS/iPadOS/visionOS swipe-back from threads when custom Back buttons with long-press history menus are present (`T3InteractivePopDelegateProxy` + `T3InteractivePopView`), plus added a guarded horizontal swipe fallback for root threads and collapsed split-view sidebars.
- Fixed the chat **History** (and trailing Files/Git/Terminal) toolbar buttons disappearing into an overflow `…` menu on iOS 27 when navigating into chats with longer titles: replaced `UINavigationItem.titleMenuProvider` with a custom native `T3HeaderTitleMenuView` inside `navigationItem.titleView` that keeps the native title `UIMenu` while yielding width to trailing actions, fixed `ThreadHeader` passing `currentThread` so History excludes the active chat, gave chat trailing buttons stable identifiers, guarded `NativeStackScreenOptions` against writer changes clearing toolbar items, and synced the active workspace tab when switching threads from History.

## 2026-12-09 — Vision Pro Eye-Targeting for Chat Navigation Controls

### Fixed

- Fixed Apple Vision Pro visual targeting for the chat **Previous message (Up)**, **Next message (Down)**, and **Back to Playhead (Scroll to end)** buttons: moved `FloatingWorkingControl` in-flow above the composer so every button stays inside ancestor view bounds for out-of-process eye-gaze raycasting, separated all three buttons into independent 56 pt circular targets spaced ≥ 72 pt center-to-center with crisp circular `UIHoverStyle(.highlight)` hover feedback and non-interactive glass backdrops behind each button, added instant UI-thread press/scrub feedback on the step buttons, and gave **Back to Playhead** a distinct `arrow.down.to.line` symbol.

## 2026-12-06 — Long-Press Back for Thread History Picker

### Added

- Added long-press on the thread view **Back** button across iPhone, iPad, Apple Vision Pro, Android, and macOS Desktop to open the **Thread History** picker directly (while a quick tap still navigates back and native iOS edge/content swipe-back gestures remain enabled).

## 2026-12-05 — Self-Hosted InstantDB Thread & Message Sharing (`threads.pisspoursoftware.xyz`)

### Added

- Added self-hosted InstantDB thread and message sharing (`ThreadShareService` + persistent `threads.pisspoursoftware.xyz` server via `xyz.pisspoursoftware.threads-share` LaunchAgent and `knophy-router` Caddy) with zero Ping Labs cloud relay dependency.
- Added two-tier public/access-controlled URLs: always-public collectible OG links (`https://threads.pisspoursoftware.xyz/og/<slug>` + immutable 1200×630 editorial PNG artwork at `/og/<slug>/art.<hash>.png`) that forward to live thread and message deep links (`https://threads.pisspoursoftware.xyz/t3/<threadId>` and `/t3/<threadId>/<messageId>`).
- Added in-T3 agent summarization (`TextGeneration`) and deterministic collectible OG art printing (`code-diff`, `architecture`, `debugging`, `highlighted-message`, `essay` templates + 6 editorial palettes + Thread DNA strip + chapter jump rail & highlights) with pre-publish secret/PII redaction and client-project public-share guards.
- Added per-share visibility controls (`public`, `cloudflare_users` email allowlist enforced by InstantDB CEL permissions + RS256 Cloudflare Access JWT verification on `/auth/cf`, and `private`), **On Air** live turn sync with presence counts, anchored message reactions & comments, seen-up-to read cursors, a global Share Manager kill switch, owner-only `t3code://` / `xyz.pisspoursoftware.harness.t3://` message deep links, and the `t3_thread_share` MCP tool.
- Added thread and per-message **Share link** / **Share message** actions across Mac desktop, web, iPhone, iPad, and Apple Vision Pro.

## 2026-12-05 — Direct Apple APNs Notifications & Cross-Device Read Cleanup

### Added

- Added direct Apple Push Notification service (APNs) support signed with your own Apple Developer key (`~/.t3-custom/apns/config.json`) so thread completions, approvals, input requests, and failures notify all paired Apple devices (iPhone, iPad, Apple Vision Pro, and Mac) directly without requiring T3 Connect.
- Added native Apple background silent push cleanup (`T3ApplePush` Expo module + `UIBackgroundModes: ["remote-notification"]`) and live shell reconciliation across iPhone, iPad, Apple Vision Pro, and Mac desktop so reading, answering, archiving, settling, or restarting a thread on any device immediately clears its delivered notifications and updates app icon/Dock badges everywhere.
- Enabled the **Device Notifications** settings screen in custom fork mobile builds (`!hasCloudPublicConfig()`) so iPhone, iPad, and Vision Pro can manage direct APNs permissions directly.
- Added an iOS app icon long-press Quick Action (**Unread notifications** plus up to 3 top unread threads) and a dedicated **Settings → Unread notifications** screen on iOS/iPadOS/visionOS to view all unread alerts and transitively navigate into any thread (with **Mark all read** support).

### Fixed

- Fixed tapping a push notification while already viewing a different thread on iOS/iPadOS/visionOS: deduplication now includes the notification delivery timestamp so `apns-collapse-id` reuse never drops later taps, and notification/Quick Action thread navigation now routes through the mounted workspace detail selector so open inspectors/overlays close and the target thread always opens.

## 2026-12-03 — Automatic Install Restart & Work Continuation

### Added

- Updated `install:mac` (local and `--laptop [host]`) and added `restart:mac` (`scripts/restart-local-mac.mjs`) to detect when a running `T3 Code (Custom)` instance needs a restart, verify automatic restart-continuation settings (`continueThreadsAfterServerUpdate`), gracefully shut down via `SIGTERM` so `ProviderRuntimeRecoveryService.prepareForShutdown` persists durable continuations, relaunch the signed build, and verify the new PID and resumed work (using a detached helper automatically when invoked from inside T3 Code).

## 2026-12-02 — Cross-Device Thread Navigation History & Mobile History Button

### Added

- Added the `Cmd+Y` / `Ctrl+Y` keyboard shortcut (`navigation.history`) to toggle the Thread History menu (including when the sidebar is collapsed), with high-contrast keyboard-navigable rows, live status badges (`Working`, `Done`, `Approval`, `Failed`, etc.), explicit `Unread` / `Read` indicators, relative activity & visit timestamps, and 2–3 line summaries of the latest model message across Mac desktop, web, iPad, and iPhone.
- Added the Slack-style thread **History** button across iPhone, iPad, and Android headers (thread headers and workspace list/sidebar headers), backed by shared `@t3tools/client-runtime` history resolution and persisted in mobile preferences so recently visited threads are one tap away.
- Synced thread navigation history across all logged-in T3 instances and connected servers (Mac desktop, web, iPhone, iPad, and Android) via `ServerSettings.threadNavigationHistory`, with automatic startup seeding and server-tracked thread-open fallback.

### Fixed

- Fixed `Cmd+Y` (Thread History) and other `Cmd` menu shortcuts (`Cmd+K`, `Cmd+P`, `Cmd+Shift+F`, `Cmd+Shift+M`, `Cmd+Shift+H/E/A/X/G`, `Cmd+Alt+A`, `Cmd+U`, `Cmd+N`, etc.) being swallowed or blocked when focus is inside input boxes (the chat composer, menu search inputs, Model Picker search, Command Palette search, thread rename input, and citation comment editor), and coordinated clean overlay handoffs without lingering menus or focus theft.
- Fixed `"Provider session failed to open"` (`Antigravity browser suppression could not be verified`) occurring after installing a new Mac build while T3 Code is still running: `antigravityAuthSupport.ts` now verifies the preflight marker line-by-line instead of failing on macOS Electron `SecCodeCheckValidity` (`-67034`) stderr diagnostics and falls back to `PATH` `node` if the primary helper fails, while `install-local-mac.mjs` now stages, signs, verifies, and atomically swaps `/Applications/T3 Code (Custom).app`.
- Fixed mobile thread visits not being persisted because `saveMobilePreferences.run(...)` constructed an unexecuted Effect instead of running via `runAtomCommand`.
- Fixed jump-to-bottom and message up/down navigation buttons staying hidden when threads, turns, or thought patterns are expanded (on iPhone, iPad, Android, web, and Mac): prevented upward scrolls in `@legendapp/list` from crediting layout growth to re-arm end-follow, revealed controls when end-follow stalls off the bottom or when disclosures/thinking/tool-call settings expand an idle thread, and disabled bounce trapping on nested mobile thinking scroll boxes.

## 2026-12-01 — Per-Thread & Global Tool-Call Collapse Controls and Signed Mac Builds

### Added

- Collapse or expand tool calling output per thread or globally from thread title dropdown menus, thread list right-click menus, desktop Thread Details, and inline quick actions (**Thread** / **Global**) directly on tool call rows, tool call groups, and subagent groups across desktop, web, and mobile.

### Improved

- Signed local Mac custom builds (`install:mac`) with Michael's personal Apple Developer certificate (`4EC72DECN9`) so macOS Accessibility, Automation, and Keychain permissions persist cleanly across rebuilds.

## 2026-11-30 — Drag-to-Reorder Usage Providers & Cards

### Added

- Drag-to-reorder providers (e.g. Claude, Cursor, Codex) and individual quota cards within each provider (e.g. `Weekly`, `Weekly · Fable`, `Session`) on the **Usage → Limits** page across mobile, web, and desktop, with a **Reset card order** action in the filter menu.

## 2026-11-29 — Swipe-Down Keyboard Dismissal & Safe Beta→Custom Thread Sync

### Improved

- Swiping down in the mobile thread feed, composer bar, or new-thread draft screen now dismisses the keyboard (interactive dismissal on iOS, on-drag on Android).

### Added

- Added `scripts/sync-beta-threads-to-custom.mjs` (`sync:beta-threads`) to safely merge all threads and attachments from `~/.t3` into `~/.t3-custom` with automatic pre-sync backups, integrity checks, and active-run scrubbing while preserving all Custom threads.

## 2026-11-27 — Multi-Window (Mac & iPad), Thinking Visibility States & Changelog

### Added

- Multi-window support on Mac and iPad: open any thread in a new window from thread list right-click / long-press menus or the thread title dropdown menu, plus **File → New Window** (`Cmd+Option+N`) on Mac.
- Per-thread thinking visibility overrides (**Expanded**, **Collapsed**, **Hidden**) in desktop Thread Details, inline trace quick actions (**Thread** / **Global**), and the mobile thread title menu.
- Long-click / tap-and-hold on chat titles (web, desktop, iOS, iPadOS, and Android) to open the full thread action menu.
- In-app Changelog view in **Settings → About** across desktop, web, and mobile, backed by `@t3tools/shared/customChangelog`.

### Improved

- Replaced overlapping thinking/tool-call boolean flags with an explicit algebraic data type (`ThinkingVisibility` + `ResolvedWorkLogDisplay`), eliminating contradictory states where toggling thinking appeared to do nothing in Zen mode or when tool calls auto-expand.

### Fixed

- Folded Antigravity `ask_question` `_other` fields cleanly and wrapped custom answer inputs on mobile.

## 2026-11-25 — Message Scrubbing, Thread History & Auto-Expanded Activity

### Added

- Variable-speed hold/drag scrubbing and automatic earlier-history paging for message step arrows, plus `?from=` deep-link landing.
- Slack-style thread navigation history button in the desktop/web header.
- Direct drag-and-drop thread reordering in mobile thread lists.

### Improved

- Auto-expanded individual tool calls and subagent groups with unified activity scroll box height presets (`Default`, `Tall`, `Full`).

## 2026-11-24 — Custom Fork Builds, Quota Pickers & Thinking Defaults

### Added

- Remaining quota per login and model displayed directly in model pickers, modeled as a tagged union per quota shape.
- `CUSTOM`-badged app icons and isolated fork bundle IDs/packages for iOS, iPadOS, Android, and macOS builds.

### Improved

- Thinking traces open by default on mobile in a taller reading box with one-tap reveal.

### Fixed

- Kept fork builds off upstream analytics, relay, crash reports, and OTA updates by default.
- Deep links in the app's own custom bundle scheme now open their target thread.

## 2026-11-22 — Sidebar Multi-Select, Message Stepping & Usage Limits

### Added

- Sidebar multi-select mode with bulk snooze and settle actions, plus an inbox sort toggle (recently done vs. longest waiting).
- Message stepping buttons and `Cmd+Up` / `Cmd+Down` hardware keyboard shortcuts on mobile and desktop.
- Filtering, sorting, and drag-reordering of provider accounts on the Usage Limits view, plus remaining-quota sorting in thread settings and agent delegation.
- Opt-in client view export reporting the active thread and device, and deep linking directly to a specific message.

### Fixed

- Antigravity runs wait for swarm workers and end cleanly when they stop; command holds that time out report failure instead of completed.
- Kept an agent's temp directory alive while child processes it started are still using it.
