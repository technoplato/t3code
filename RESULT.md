# Result: cloud-test/jobs-3394-merged

FAIL. Two of the five stages failed: stories, and lint and types.

- Run: cb-20261224-234641-c0e632
- Commit: 76788478eb50a2547a6955ae494b454114dba4d5 (head of the branch)
- Time: 88 s in all, 22 s of it the install
- Frozen install: passed (`pnpm install --frozen-lockfile`, exit 0; the fallback was not needed)
- Session: https://claude.ai/code/session_01LMAjNJAxfJ5x83ofJNQMq5

| Stage | Exit | Passed | Failed |
| --- | --- | --- | --- |
| Runner and sessions | 0 | 84 | 0 |
| Adapter | 0 | 289 | 0 |
| Stories | 1 | 19 | 1 |
| Card | 0 | 2 | 0 |
| Format, lint and types | 1 | 13 files formatted correctly | 3 errors |

## Stories failure

`apps/server/stories/DelegatedTasks.story.ts`: Spec: Delegated Completion Delivery > releases a finished delegate's process only when no detached job would end with it (false)

```
StoryFailure: step 18: expected [ { …(7) }, { …(7) } ] to have a length of 1 but got 2
```

Step 18 counts the child's `provider-session.detached` events (story line 138). With `jobRunning` false it expects 1 and finds 2. The `true` case passes.

This was not a timeout. The file was run again alone and gave the same result: exit 1, 19 passed, 1 failed, the same test and step.

## Format, lint and types

Formatter: no complaints. Lint and types, 3 errors:

1. `apps/server/testkit/story/ThreadCommands.ts:494:3` `eslint(no-dupe-keys)`: Duplicate key 'autoSettle'. First defined at line 478. Wanted: remove the duplicated key.
2. `apps/server/testkit/story/ThreadCommands.ts:494:3` `typescript(TS1117)`: An object literal cannot have multiple properties with the same name. Same cause as 1.
3. `apps/mobile/src/widgets/agentActivityCard.test.ts:1:1` Unused oxlint-disable directive (no problems were reported). The tool gives no replacement text; the line it reports is:
   `// oxlint-disable effecttsgo/node-builtin-import -- reads the layout script and the widget patch from disk`

The two `autoSettle` definitions differ in `snapshotAt`: line 478 uses `thread.updatedAt`, line 494 uses `DateTime.now`. The later one wins at run time, so the stories ran with `DateTime.now`. Whether that affects the stories failure was not tested.
