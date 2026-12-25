# PASS: cloud-test/ready-1225-c

Commit `896fd57e9fb27073b910a2a65e1f37670ff53445`. Total 73.1 s. Run `cb-20261225-172247-a84592`.

| Stage | Exit code | Passed | Failed | Time |
| --- | --- | --- | --- | --- |
| install (`pnpm install --frozen-lockfile`) | 0 | - | - | 20 s |
| unit (push, remoteControl, verify-mobile-post-install) | 0 | 21 tests in 3 files | 0 | 21 s |
| stories (`DelegatedTasks.story.ts`) | 0 | 26 tests in 1 file | 0 | 53 s |
| format, lint and types | 0 | 9 files | 0 | 5 s |

## Failures and complaints

No failures. No lint, format or type complaints. Every named path exists.

Notices printed, none affecting a result:

- install: "Packages awaiting approval: blume (skills), e2e (skills)".
- unit: "The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead." (3 times)
- unit and stories: "ExperimentalWarning: SQLite is an experimental feature and might change at any time".

The stages ran from a script file so that the quotes and "&" survived; the three check stages ran at the same time, as written in the command.

Environment: the stages ran on Node v22.24.0. The root `package.json` pins Node 26.15.1, so this run does not show behavior on the pinned version.
