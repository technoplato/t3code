# Result: cloud-test/ready-2

- Commit tested: `dd48bfb6bad3dce29a1754c3beff8db2bc5485e4` (head of the branch; the job named `140f25ad7504`, which is not in the clone)
- Overall: FAIL, only because of the failure known before. Everything else passed.
- Environment: Linux, 4 cores, Node 22.24.0 (the repo asks for 26.15.1; pnpm warned and continued), pnpm 12.26.0
- Browser: installed Chromium build 1243, linked under the wanted build number 1248

| Stage                            | Exit code | Time | Result                                                      |
| -------------------------------- | --------- | ---- | ----------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | 0         | 21 s | Passed, lockfile up to date, fallback install not needed    |
| Unit tests                       | 0         | 44 s | 11 files passed; 97 tests passed, 0 failed                  |
| Browser tests                    | 1         | 53 s | 5 files passed, 1 failed; 65 tests passed, 1 failed         |
| Format, lint and types           | 0         | 17 s | 26 files formatted; no warnings, lint errors or type errors |

The last three stages ran at the same time. `corepack enable` was run directly: as written in the job, `bash -c corepack enable` runs bare `corepack`.

## Failures

### `CommandPalette open intents > preloads the linked items panel when ArrowDown after typing highlights its row`

File: `apps/web/src/components/CommandPalette.browser.test.tsx:486`. This is the failure known before.

```
Expected the element to have attribute:
  data-highlighted
Received:
  null
Caused by: Error: Matcher did not succeed in time.
```

The wait on `getByRole('option', { name: /Show linked items/ })` ran for 14.7 s.

**What the page showed.** Read from the page by a temporary copy of this one test, run alone and then deleted:

| Moment                | Search box | Rows                                                                                                                        | Highlighted row                              |
| --------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Just before ArrowDown | `linked`   | Still the long unfiltered list: "Copy PR link", "Copy thread", "Link pull request to thread", "Show linked items", and more | 1st, "Copy PR link"                          |
| Just after ArrowDown  | `linked`   | Two rows: "Show linked items", "Open subagents and side chats in Chat"                                                      | 2nd, "Open subagents and side chats in Chat" |
| 1.5 s later           | `linked`   | The same two rows                                                                                                           | Still the 2nd                                |

- `preloadThreadPullRequestsPanel` had been called once by the time ArrowDown returned, so only the highlight assertion fails.
- Likely cause (inferred, not proven): the test's `toBeVisible` wait is met by the unfiltered list, which already contains "Show linked items". Once filtered, that row is first, and ArrowDown leaves the highlight on the second row.
- The temporary copy stopped at its own screenshot step (path not allowed), after the readings above, so it did not repeat the highlight assertion. There is no screenshot.

## Formatter, lint and type complaints

None.

## Messages that failed nothing

- Unit: `Failed to read PATH from login shell /bin/zsh. /bin/zsh timed out.`
- Browser, during the failing test: repeated `Could not discover the primary environment` warnings, and one `[legend-list] No unused container available` notice.
