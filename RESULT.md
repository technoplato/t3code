# Result: PASS

Branch `cloud-test/quiet-card-2` at `5bfe2ba1981fffe8069192729e6255f4204025e1`. Total wall clock: 51 s, install included.

| Stage                  | Exit code | Result                                                       |
| ---------------------- | --------- | ------------------------------------------------------------ |
| Install                | 0         | `pnpm install --frozen-lockfile`, 2169 packages              |
| Tests                  | 0         | 27 passed, 0 failed, in 2 files                              |
| Format, lint and types | 0         | 16 files formatted; no warnings, lint errors, or type errors |

## Complaints

None from the tests, format check, lint or types. The format check did not stop early, so the `--no-fmt` rerun was not needed.

Other notices in the output:

- Node's `ExperimentalWarning: SQLite is an experimental feature and might change at any time`.
- pnpm lists build scripts awaiting approval, which it did not run: `skills` (from `blume` and `e2e`).

## How it ran

- The command arrived with its quotes lost. As written, `bash -c pnpm install ...` runs only bare `pnpm`, so the stages ran from a script instead, with the same commands and file lists.
- The shell's default Node is v22.24.0; `package.json` asks for 26.15.1. The Node version the tests used was not checked.
