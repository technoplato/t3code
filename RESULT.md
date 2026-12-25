# Card C check results

- Branch tested: `cloud-test/card-c` at `237e70b78472d51a158200f94f3d3d8c22e1434d`
- Verdict: **FAILED**. Install and all tests pass. Formatting, lint and types fail.
- Wall-clock time of the whole command: 40.3 s
- Node 22.24.0 was used. The repository asks for 26.15.1, and pnpm only warned about it.

| Stage                                        | Exit code | Result                                                                                                                                |
| -------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`             | 0         | Accepted. The changed expo-widgets patch hash (`53bbfac3...`) was not refused, and the patched package was installed under that hash. |
| `agentActivityCard.test.ts`                  | 0         | 5 passed, 0 failed (1 file)                                                                                                           |
| All of `apps/mobile/src/widgets`             | 0         | 17 passed, 0 failed (6 files)                                                                                                         |
| Format, lint and types (`vp check`)          | 1         | Stopped at formatting, so it never reached lint or types                                                                              |
| Extra run: `vp check --no-fmt`, same 3 files | 1         | 3 errors, 0 warnings                                                                                                                  |

No test failed, so no test file was run again.

## Formatter: 1 file

`apps/mobile/plugins/withCardPaceSignals.cjs`. The formatter wants:

```diff
-      const plist = path.join(cfg.modRequest.platformProjectRoot, "ExpoWidgetsTarget", "Info.plist");
+      const plist = path.join(
+        cfg.modRequest.platformProjectRoot,
+        "ExpoWidgetsTarget",
+        "Info.plist",
+      );
```

## Lint: 1 error

`apps/mobile/plugins/withCardPaceSignals.cjs:3:1`, `t3code(no-low-value-comments)`:
"Drop the PR or issue number; git history records it. Keep the reason." (The comment names `#3725`.)

## Types: 2 errors

Both are `typescript(TS2322)` in `apps/mobile/app.config.ts`, at `543:5` and `544:5`:

```text
Type 'string | undefined' is not assignable to type 'string | [] | [string] | [string, any]'.
  Type 'undefined' is not assignable to type 'string | [] | [string] | [string, any]'.
```

Both are new in this commit: the previous version of `app.config.ts` passes the same check. The only change to that
file is the plugin list that now includes `["./plugins/withCardPaceSignals.cjs", { wanted: ... }]`, so the reported
lines are not the edited ones.

## How it was run

The command arrived as `bash -c` without quotes around the script. It was run as one quoted script, as evidently meant.
The shell itself exits 0 because it ends in `wait`; the check stage's exit code 1 is reported as the overall result.
No source file was changed.
