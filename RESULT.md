# Result: cloud-test/model-limit

**PASS.** The tests pass with the fix and fail without it.

- Tested commit: `a2fcdbea7d4a81d4946c01b03a9acecb2c6f619d` (head of `cloud-test/model-limit`).
- The job named commit `78f1a6739510`. GitHub has no such commit in this repository, so the branch head was tested instead.
- Without the fix: the three source files were taken from `HEAD~1` (`19e4be923`), then restored.

| Stage                                      | Exit code | Passed  | Failed | Seconds |
| ------------------------------------------ | --------- | ------- | ------ | ------- |
| `pnpm install --frozen-lockfile`           | 0         | n/a     | n/a    | 22      |
| Tests with the fix (4 files)               | 0         | 27      | 0      | 23      |
| Format, lint and types (5 files)           | 0         | 5 files | 0      | 3       |
| Tests without the fix (2 files, must fail) | 1         | 8       | 2      | 6       |

The "with the fix" and "format, lint and types" stages ran at the same time.

## Failures without the fix (expected)

1. `apps/server/src/orchestration-v2/ProviderEventIngestor.test.ts:212`
   `ProviderEventIngestor usage limits > names the run's model when the limit covers only that model`
   `AssertionError: expected undefined to equal 'claude-fable-5-2'`
2. `apps/server/src/provider/ProviderRoutingService.test.ts:532`
   `ProviderRoutingService > keeps a login in use for the models a one-model limit does not cover`
   `AssertionError: expected 'claude_a' to equal 'claude_b'`
