# PASS: nothing failed beyond the 3 known browser tests

- Branch `cloud-test/ready-1225`, commit `e4c6fca78cf9e91897c7af4941fcd356e65984fe`
- Run `cb-20261225-045818-4a2c27`, 434 s wall clock (install 23 s, the other stages 411 s)
- Totals: 1102 tests passed, 3 failed, all 3 on the known list. No other test failed, so no file was run a second time.

| Stage                                                                       | Exit code | Result                           |
| --------------------------------------------------------------------------- | --------- | -------------------------------- |
| install                                                                     | 0         | n/a                              |
| stories (`apps/server/stories`)                                             | 0         | 218 passed, 0 failed (13 files)  |
| unit (18 files)                                                             | 0         | 774 passed, 0 failed             |
| format, lint and types (85 files)                                           | 0         | no complaints                    |
| browser apps/web/src/components/CommandPalette.browser.test.tsx             | 1         | 10 passed, 1 failed (known)      |
| browser apps/web/src/components/CommandPalette.composition.browser.test.tsx | 0         | 3 passed                         |
| browser apps/web/src/components/CommandPaletteContent.browser.test.tsx      | 0         | 2 passed                         |
| browser apps/web/src/components/CommandPaletteResults.browser.test.tsx      | 0         | 3 passed                         |
| browser apps/web/src/components/usage/UsageLimitsPooled.browser.test.tsx    | 0         | 5 passed                         |
| browser apps/web/src/components/Sidebar.browser.test.tsx                    | 0         | 42 passed                        |
| browser apps/web/src/components/ThreadTerminalDrawer.browser.test.tsx       | 0         | 10 passed                        |
| browser apps/web/src/components/ChatView.browser.test.tsx                   | 1         | 35 passed, 2 failed (both known) |

## Failed tests (all known)

### CommandPalette.browser.test.tsx

```text
FAIL  |@t3tools/web (browser) (chromium)| src/components/CommandPalette.browser.test.tsx > CommandPalette open intents > preloads the linked items panel when ArrowDown after typing highlights its row
Error: expect(element).toHaveAttribute("data-highlighted") // element.hasAttribute("data-highlighted")

Expected the element to have attribute:
  data-highlighted
Received:
  null
 ❯ src/components/CommandPalette.browser.test.tsx:486:34
    484|     await userEvent.keyboard("{ArrowDown}");
    485|
    486|     await expect.element(option).toHaveAttribute("data-highlighted");
       |                                  ^
    487|     expect(entities.preloadThreadPullRequestsPanel).toHaveBeenCalled();
    488|   });

Caused by: Error: Matcher did not succeed in time.

Trace:
  step             locator                                              start  duration  location
  fill             getByRole('combobox')                                +48ms     112ms  apps/web/src/components/CommandPalette.browser.test.tsx:481:21
  toBeVisible      getByRole('option', { name: /Show linked items/ })  +160ms       4ms  apps/web/src/components/CommandPalette.browser.test.tsx:483:18
  keyboard         -                                                   +164ms      31ms  apps/web/src/components/CommandPalette.browser.test.tsx:484:21
  toHaveAttribute  getByRole('option', { name: /Show linked items/ })  +195ms   14716ms  apps/web/src/components/CommandPalette.browser.test.tsx:486:18

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯
```

### ChatView.browser.test.tsx

```text
FAIL  |@t3tools/web (browser) (chromium)| src/components/ChatView.browser.test.tsx > returns focus to the pop-out composer when one of its menus closes
AssertionError: expected null to be 'true' // Object.is equality

- Expected:
"true"

+ Received:
null

 ❯ src/components/ChatView.browser.test.tsx:762:67
    760|   await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded"))…
    761|   await vi.waitFor(() =>
    762|     expect(popout.activeElement?.getAttribute("contenteditable")).toBe…
       |                                                                   ^
    763|   );
    764| });


Trace:
  step         locator                                        start  duration  location
  toBeVisible  getByText('Answer 0 for menu-focus-popout.')  +325ms       2ms  apps/web/src/components/ChatView.browser.test.tsx:727:16

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  |@t3tools/web (browser) (chromium)| src/components/ChatView.browser.test.tsx > /fork in an embedded side chat forks from its last completed response
TestTimeoutError: Test timed out in 15000ms.
If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
 ❯ src/components/ChatView.browser.test.tsx:1315:1
    1313| });
    1314|
    1315| it("/fork in an embedded side chat forks from its last completed respo…
       | ^
    1316|   await page.viewport(1400, 900);
    1317|   const parent = threadWithHistory("parent-fork", 1);


Trace:
  step         locator                                                            start  duration  location
  toBeVisible  getByText('Answer 0 for parent-fork.')                            +321ms       3ms  apps/web/src/components/ChatView.browser.test.tsx:1323:16
  toBeVisible  getByText('Answer 0 for side-fork.')                              +476ms     110ms  apps/web/src/components/ChatView.browser.test.tsx:1325:16
  click        getByTestId('side-thread-pane').getByTestId('composer-editor')    +586ms      92ms  apps/web/src/components/ChatView.browser.test.tsx:1328:19
  keyboard     -                                                                 +744ms     317ms  apps/web/src/components/ChatView.browser.test.tsx:1330:19
  toBeVisible  getByRole('textbox', { name: 'Message Thread side-fork fork' })  +1062ms   14334ms  apps/web/src/components/ChatView.browser.test.tsx:1343:6

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
```

## Formatter, lint and type output, in full

```text
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
pass: All 85 files are correctly formatted (374ms, 4 threads)
pass: Found no warnings, lint errors, or type errors in 85 files (25.4s, 4 threads)
format, lint and types exit 0
```

The format check passed, so lint and types ran in the same call and `--no-fmt` was not needed.

## How it ran

- The stages ran from a script file, with the same grouping as the command.
- The browser tests wanted Chromium build 1248. They ran on the installed build 1243, linked under that number.
- The machine has 4 cores. The shell's Node is v22.24.0; `package.json` asks for 26.15.1.
