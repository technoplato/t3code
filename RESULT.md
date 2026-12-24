# Result: cloud-test/jobs-3394-merged

Run `cb-20261224-235500-07bee5` at commit `287c504506b354abdbc00e4ef80df082e8dfff08`. Node 22, 4 cores, 114 s in total. Overall: **FAIL**.

| Stage | Exit code | Passed | Failed |
| --- | --- | --- | --- |
| 1. `DelegatedTasks.story.ts` | 1 | 19 | 1 |
| 2. `agentActivityCard.test.ts` | 0 | 2 | 0 |
| 3. Format, lint and types (12 files) | 0 | all | none |
| 4. `DelegatedTasks.story.ts`, server code of `3a9de4efab4` | 1 | 18 | 2 |

The fix makes case "(true)" pass. Case "(false)" fails with **and** without the fix, with the same lists.

## Stage 1: stories, with the fix

Failed: `Spec: Delegated Completion Delivery > releases a finished delegate's process only when no detached job would end with it (false)`

    StoryFailure: step 18: expected [ 'Delegated task finished.', …(1) ] to deeply equal [ 'Delegated task finished.' ]

- Expected reasons: `[ 'Delegated task finished.' ]`
- Actual reasons: `[ 'Delegated task finished.', undefined ]`

Steps 1 to 17 passed. Step 18 is the `Story.events(child, ...)` check after `thread.auto-settle`. Case "(true)" passed.

## Stage 2: card

2 passed, no failures.

## Stage 3: format, lint and types

No complaints:

    pass: All 12 files are correctly formatted
    pass: Found no warnings, lint errors, or type errors in 12 files

## Stage 4: stories, without the fix

`apps/server/src/orchestration-v2` was taken from `3a9de4efab4`, then put back; `git status --short` was empty afterwards.

Failed, both in `Spec: Delegated Completion Delivery`:

1. `releases a finished delegate's process only when no detached job would end with it (true)` (this one was expected to fail)

        StoryFailure: step 18: expected [ 'Delegated task finished.', …(1) ] to deeply equal []

   - Expected reasons: `[]`
   - Actual reasons: `[ 'Delegated task finished.', undefined ]`

2. `releases a finished delegate's process only when no detached job would end with it (false)`

        StoryFailure: step 18: expected [ 'Delegated task finished.', …(1) ] to deeply equal [ 'Delegated task finished.' ]

   - Expected reasons: `[ 'Delegated task finished.' ]`
   - Actual reasons: `[ 'Delegated task finished.', undefined ]`

## Notes

- **How the full lists were read.** The test runner shortens lists to `…(1)`. The two cases were run again, with and without the fix, using a temporary config that sets `chaiConfig.truncateThreshold` to 0 (since deleted). The same cases failed again.
- **What `undefined` means.** The child gets a second `provider-session.detached` event that carries no `reason`. The event order is: detached, two checkpoints captured, run updated, `provider-session.updated`, detached again, `thread.settled`.
- **Probable source, from reading the code only.** `apps/server/src/orchestration-v2/ProviderSessionManager.ts:1183` writes this event and leaves `reason` out when its caller gives none. Which caller does so was not traced.
- **The command's own exit code** is 0, because its last step is `git status`. The result is reported as 1 because two stages failed.
- **Quoting.** The job's `bash -c corepack enable` lost its quotes and only printed Corepack's help. `pnpm` was already installed, so this had no effect.
