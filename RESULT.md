# Result: cloud-test/ready

- Commit tested: `00cc301e968e0863328ffa9cd696c9ee3bff0c94` (head of the branch; the job named `f4325ce94deb`)
- Overall: PASS, with a stale lockfile (see Install)
- Environment: Linux, 4 cores, Node 22.24.0 (the repo asks for 26.15.1; pnpm warned and continued), pnpm 12.26.0

| Stage                            | Exit code | Time                   | Result                                                                              |
| -------------------------------- | --------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `corepack enable`                | 0         | <1 s                   | As written, `bash -c corepack enable` runs bare `corepack` and only prints its help |
| `pnpm install --frozen-lockfile` | non-zero  |                        | Failed, `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`                                         |
| `pnpm install` (fallback)        | 0         | 31 s for both installs | Passed, rewrote `pnpm-lock.yaml`                                                    |
| Tests                            | 0         | 22 s                   | 5 files passed, 0 failed; 37 tests passed, 0 failed                                 |
| Format, lint and types           | 0         | 7 s                    | 8 files formatted; no warnings, lint errors or type errors                          |

The tests and the check ran at the same time.

## Install

The frozen install failed with: "Cannot proceed with the frozen installation. The current "overrides" configuration
doesn't match the value found in the lockfile".

The fallback install changed `pnpm-lock.yaml` (24 insertions, 21 deletions). It added the `expo-quick-actions: 6.0.2`
override and changed patch hashes, among them `@legendapp/list@3.9.0` and `@react-native-menu/menu@2.0.0`. The tests and
the check ran on that regenerated lockfile, which is not committed here. Any CI step that uses `--frozen-lockfile` will
fail on this branch until the lockfile is updated.

## Failures

- Tests: none.
- Type errors: none, in the listed files or elsewhere in the check's output.

The test log had one message that failed nothing: `Failed to read PATH from login shell /bin/zsh. /bin/zsh timed out.`
