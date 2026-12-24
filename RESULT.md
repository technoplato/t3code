# Card 3725: test results

Overall: **FAIL**. All 27 tests passed; the format, lint and types stage failed on one lint error.

- Branch `cloud-test/card-3725b`, commit `3a9de4efab4d4136dd2c95f06fbbe6e1486b78d1`
- Whole command: 54.9 s. The shell itself exited 0, because the command ends in `wait`, which hides stage failures.
- Node was 22.24.0; the repo asks for 26.15.1 (pnpm printed an "Unsupported engine" warning and carried on).

| Stage | Exit code | Tests passed | Tests failed |
| --- | --- | --- | --- |
| Install | 0 | n/a | n/a |
| Server | 0 | 14 (1 file) | 0 |
| Mobile | 0 | 3 (2 files) | 0 |
| Web | 0 | 10 (2 files) | 0 |
| Format, lint and types | 1 | n/a | n/a |

## Install

- `pnpm install --frozen-lockfile` passed. The plain `pnpm install` was not needed and did not run.
- The expo-widgets patch (`patches/expo-widgets@58.0.29.patch`) applied. The installed package is the patched copy, and a reverse dry run of the patch matched all 18 files. The Swift and Kotlin in it was not compiled.

## Test failures

None.

## Format, lint and types

- Formatter: no complaints, all 4 files correctly formatted.
- Lint and types: 1 error, 0 warnings in 4 files. It is a lint error; no type errors were reported.

```
x t3code(require-suppression-reason): Write this as `oxlint-disable[-next-line] effecttsgo/<rule-in-kebab-case> -- reason`.
   ,-[apps/mobile/src/widgets/agentActivityCard.test.ts:1:1]
 1 | // @effect-diagnostics nodeBuiltinImport:off
   : ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
 2 | import * as NodeCrypto from "node:crypto";
```
