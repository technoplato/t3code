# Result: cloud-test/jobs-3394-merged

**All three stages passed.** Run `cb-20261225-000040-8d9636`, commit `5547cfbeb168064b51b81f3ba2affcf31134b043`
(the branch head; the job named `97cce4d83369`), 102 s in all, install included.

| Stage | Exit code | Passed | Failed |
| --- | --- | --- | --- |
| Stories (`DelegatedTasks.story.ts`) | 0 | 20 | 0 |
| Runner, sessions and adapter (3 test files) | 0 | 373 | 0 |
| Format, lint and types (12 files) | 0 | n/a | n/a |

- Test failures: none.
- Formatter complaints: none ("All 12 files are correctly formatted").
- Lint and type complaints: none ("Found no warnings, lint errors, or type errors in 12 files").

The whole command also exited 0, but it ends in a bare `wait`, so that code is 0 even if a stage fails.
The per-stage codes above are the ones that count.
