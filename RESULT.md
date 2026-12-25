# FAIL: remote-log-3985

Branch `cloud-test/remote-log-3985` at `9d397ea416cd1ba9d92c03ef188d95fd519978f1`. Run `cb-20261225-180737-004428`, 39.9 s in all.
Session: https://claude.ai/code/session_01Q9pVPYGS3Cvr8Dcs9yUyF7

| Stage | Exit code | Result |
| --- | --- | --- |
| install | 0 | done |
| unit | 0 | 1 file, 4 tests passed |
| check | 1 | formatting issues in `RemoteControlHttp.test.ts` |
| lint and types (`--no-fmt`) | 1 | 1 error, 0 warnings: `effecttsgo(global-date)` |

How it ran: install first, then the other three stages at the same time, each with its own log and exit code.
The container has Node 22.24.0; `package.json` asks for 26.15.1.
`check` stops at the formatting complaint and does not print the lint error; only the last stage shows it.

## unit

```
note: You are running `vp test` as a Vite+ built-in command. If you meant to run the test npm script, use `vpr test` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.

 RUN  v5.1.2 /home/user/t3code

(node:27879) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)

 Test Files  1 passed (1)
      Tests  4 passed (4)
   Start at  18:10:39
   Duration  15.03s (transform 74%, setup 20%, import 6%)

unit exit 0
```

## check

```
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
error: Formatting issues found
apps/server/src/remoteControl/RemoteControlHttp.test.ts (0ms)

Found formatting issues in 1 file (210ms, 4 threads). Run `vp check --fix` to fix them.
check exit 1
```

## lint and types

```
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
error: Lint or type issues found
x effecttsgo(global-date): This code constructs `new Date()`, date values are represented through `DateTime` from Effect.
     ,-[apps/server/src/remoteControl/RemoteControlHttp.ts:159:20]
 158 |   try {
 159 |     const cutoff = new Date(Date.parse(entry.at) - REMOTE_CONTROL_LOG_KEEP_MS).toISOString();
     :                    ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
 160 |     const lines = NodeFS.existsSync(path)
     `----

Found 1 error and 0 warnings in 2 files (1.9s, 4 threads)
lint and types exit 1
```

## What the formatter would change

`vp fmt` output for `RemoteControlHttp.test.ts`, not applied to the branch. `RemoteControlHttp.ts` has no formatting complaint.

```diff
--- a/apps/server/src/remoteControl/RemoteControlHttp.test.ts
+++ b/apps/server/src/remoteControl/RemoteControlHttp.test.ts
@@ -55,7 +55,10 @@
         appendRemoteControlLog(stateDir, { ...entry, at: `${day}T12:00:00.000Z` });
       }
       const log = NodeFS.readFileSync(NodePath.join(stateDir, "remote-control-log.jsonl"), "utf8");
-      const kept = log.trim().split("\n").map((line) => JSON.parse(line) as typeof entry);
+      const kept = log
+        .trim()
+        .split("\n")
+        .map((line) => JSON.parse(line) as typeof entry);
       expect(kept).toEqual(
         ["2026-12-07", "2026-12-08", "2026-12-14"].map((day) => ({
           ...entry,
```
