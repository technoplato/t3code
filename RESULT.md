# Results: cert-store and six asks

**Overall: FAIL.** Four of six stages pass. The agy and browser stages exit 1, with 3 failing tests in total.

- Branch tested: `cloud-test/cert-store` at its head, `139931acd36d9d81e641f86558aabfded582c729`
- The job named commit `a04203980194`; its note said to use the head instead, so that is what ran.
- Environment: Linux, Node 22.24.0, 4 cores. Independent stages ran at the same time, in two lanes.

| Stage                                | Exit code | Tests passed   | Tests failed | Time |
| ------------------------------------ | --------- | -------------- | ------------ | ---- |
| install (`--frozen-lockfile`)        | 0         | n/a            | n/a          | 27 s |
| cert store                           | 0         | 6              | 0            | 2 s  |
| format, lint and types               | 0         | 3 files clean  | 0            | 8 s  |
| unit                                 | 0         | 120 (10 files) | 0            | 25 s |
| steps                                | 0         | 58 (7 files)   | 0            | 8 s  |
| agy                                  | **1**     | 98             | **1**        | 20 s |
| browser, as given                    | **1**     | 0 ran          | 0 ran        | 5 s  |
| browser, with the installed Chromium | **1**     | 1              | **2**        | 37 s |

## Failures

### agy: 1 test

`apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.test.ts` >
AntigravityAdapter work after the prompt ends >
**settles a silent background command after the post-settle hold timeout**

```
AssertionError: expected 'failed' to equal 'completed'
  AntigravityAdapter.test.ts:1609  assert.equal(terminal.status, "completed");
```

Not flaky here: it also failed in 3 of 3 reruns of that file with nothing else running (50 passed, 1 failed each time).

### browser: 2 tests

As given, the stage never started a test, because of the test machine and not the code:

```
browserType.launch: Executable doesn't exist at /opt/pw-browsers/chromium_headless_shell-1248/...
```

The machine has Chromium build 1243 and the repo's Playwright wants 1248. The stage was run again with
`PLAYWRIGHT_BROWSERS_PATH` pointing 1248 at the installed 1243. The two failures below come from that run, and
both repeated in a second one.

`apps/web/src/components/usage/UsageLimitsPooled.browser.test.tsx`

1. UsageLimitsPooled ChatGPT usage card > **names the managed connections it covers** (line 65)

   ```
   Cannot find element with locator: getByText('View usage in ChatGPT with your connected account.')
   Matcher did not succeed in time.
   ```

   The page showed this instead: "T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT,
   or use a Codex CLI subscription login to see limits here."

2. UsageLimitsPooled account order > **drags a provider section and a card handle to persist custom layout order** (line 234)

   ```
   Cannot find element with locator: getByRole('button', { name: 'Reorder Cursor' })
   ```

   The first drag (Weekly onto Session) passed. The second provider section on the page had a button named
   "Reorder Grok Build", and none named "Reorder Cursor".

## Other output

- The cert store stage logged `Failed to read PATH from login shell /bin/zsh. spawnSync /bin/zsh ETIMEDOUT`; its tests passed.
- No source files were changed.
