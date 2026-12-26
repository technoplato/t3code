# Result: PASS

Nothing failed except the 2 known tests, and the check is clean.

- Branch: `cloud-test/ready-1226-c`, commit `95d89d6419e2493d24072d3e6c94b5b4737b4e2b`
- Wall-clock time: 93.1 s

| Step          | Exit code                     |
| ------------- | ----------------------------- |
| install       | 0                             |
| check         | 0                             |
| browser tests | 1 (only the 2 known failures) |
| whole command | 0                             |

Test totals: 37 tests, 35 passed, 2 failed.

## Failed (both known)

```text
 FAIL  |@t3tools/web (browser) (chromium)| src/components/ChatView.browser.test.tsx > returns focus to the pop-out composer when one of its menus closes
AssertionError: expected null to be 'true' // Object.is equality

- Expected:
"true"

+ Received:
null

 ❯ src/components/ChatView.browser.test.tsx:774:67
    772|   await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded"))…
    773|   await vi.waitFor(() =>
    774|     expect(popout.activeElement?.getAttribute("contenteditable")).toBe…
       |                                                                   ^
    775|   );
    776| });


Trace:
  step         locator                                        start  duration  location
  toBeVisible  getByText('Answer 0 for menu-focus-popout.')  +313ms       2ms  apps/web/src/components/ChatView.browser.test.tsx:739:16

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  |@t3tools/web (browser) (chromium)| src/components/ChatView.browser.test.tsx > /fork in an embedded side chat forks from its last completed response
TestTimeoutError: Test timed out in 15000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
 ❯ src/components/ChatView.browser.test.tsx:1327:1
    1325| });
    1326|
    1327| it("/fork in an embedded side chat forks from its last completed respo…
       | ^
    1328|   await page.viewport(1400, 900);
    1329|   const parent = threadWithHistory("parent-fork", 1);


Trace:
  step         locator                                                            start  duration  location
  toBeVisible  getByText('Answer 0 for parent-fork.')                            +313ms       2ms  apps/web/src/components/ChatView.browser.test.tsx:1335:16
  toBeVisible  getByText('Answer 0 for side-fork.')                              +452ms     109ms  apps/web/src/components/ChatView.browser.test.tsx:1337:16
  click        getByTestId('side-thread-pane').getByTestId('composer-editor')    +562ms      87ms  apps/web/src/components/ChatView.browser.test.tsx:1340:19
  keyboard     -                                                                 +716ms     313ms  apps/web/src/components/ChatView.browser.test.tsx:1342:19
  toBeVisible  getByRole('textbox', { name: 'Message Thread side-fork fork' })  +1029ms   14380ms  apps/web/src/components/ChatView.browser.test.tsx:1355:6

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
```

## Passed (35)

The run's output names only failures. This list is the file's test list (`vp test list`, run afterwards) minus the 2 failures. It has 32 titles for 35 tests, because the titles with `%s` run once per table row.

- `a new draft does not load its reserved thread before the server lists it`
- `a first New worktree send reaches launch while Git status is pending`
- `a failed first send (%s) keeps the new draft and lets the user copy any failed message text`
- `Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread`
- `a file picked after the phone composer collapses still attaches`
- `a stashed prompt ending in a file chip restores with the chip`
- `a draft opened with a pull request chip starts with the caret after the chip`
- `a rejected send leaves the timeline when a new draft was typed meanwhile`
- `a send leaves a queued message alone that was opened for an edit before it ended`
- `Enter on an empty prompt resumes an interrupted thread`
- `Escape in the empty composer shows Stop as Stopping, like a click`
- `/side sends the draft's attachments and context, and keeps them when it does not start`
- `/fork from the command menu leaves a draft with an image alone, as sending /fork does`
- `/side in a thread pop-out starts nothing and keeps the draft`
- `copies selected Markdown and user context chips in a thread pop-out`
- `accepts a suggested prompt when clicking the Tab hint`
- `shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers`
- `pastes oversized local files as path chips in full access and keeps the limit error otherwise`
- `opening the right panel keeps the chat on screen`
- `leaves a deleted thread's link when the environment has no other threads`
- `a delegated thread names its source by the environment's current name in both places`
- `a sent message keeps its prompt in the saved draft until %s`
- `recovers a saved voice recording from IndexedDB when reloaded mid-upload`
- `clicking the open thread's sidebar row again keeps the composer ready to type`
- `F2 right after clicking the open thread's sidebar row still starts its rename`
- `a confirmed sidebar rename shows the new title while the server is saving it`
- `a model picked for an existing thread reaches the server before any message is sent`
- `sends a Codex follow-up on a cold Claude thread without compacting first`
- `the empty thread the server made on Codex uses the agent that is set up`
- `keeps Codex while it is still being checked`
- `folds large logs containing thread links in both focused and redirected pastes`
- `a tool call's start and finish reach the timeline without rendering the chat screen`

## Complaints

Install:

- `[WARN] Unsupported engine: wanted: {"node":"26.15.1"} (current: {"node":"22.24.0"})`
- Packages awaiting approval: `blume` (skills), `e2e` (skills)

Check: `Found no warnings, lint errors, or type errors in 1 file`; formatting is correct.

Check and browser tests:

- `The css.devSourcemap option is deprecated. Please use dev.sourcemap.css instead.`
- Notes that `vp test` and `vp check` are Vite+ built-in commands.

Browser tests, stderr, both inside the known failing tests:

- Pop-out focus test: `[legend-list] List height is 0. You may need to set a style or flex: for the list, because children are absolutely positioned.`
- `/fork` test: `[Error: ResizeObserver loop completed with undelivered notifications.]`

## Environment differences

- Node was 22.24.0; the repo asks for 26.15.1.
- Playwright 1.64.1 wants Chromium build 1248. The installed build is 1243, linked under the wanted number through `PLAYWRIGHT_BROWSERS_PATH`.
