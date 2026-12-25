# Result: cloud-test/quiet-card

Verdict: FAIL. One real defect to fix (a type error), one formatting complaint, and one test that fails only on this machine's Node version.

- Commit: 5af3ac97bb76dd1bfbbeb86d949a0cc8d3f876d3
- Run: cb-20261225-010647-d74ad3, 124.6 s for the whole command, install included
- Node on this machine: 22.24.0. The repo pins 26.15.1.
- All named test files exist.
- The command arrived without its quotes (`bash -c pnpm install ...`), which would have skipped the install. It was run as one script with `pnpm install --frozen-lockfile`.

| Stage | Exit | Passed | Failed |
| --- | --- | --- | --- |
| Install | 0 | n/a | n/a |
| Group A (6 files) | 0 | 63 | 0 |
| Group B (3 files) | 0 | 96 | 0 |
| Group D (Orchestrator.control-reads) | 1 | 47 | 1 |
| Group D, run again alone, Node 22.24.0 | 1 | 47 | 1 |
| Group D, extra run, Node 24.24.0 | 1 | 47 | 1 |
| Group D, extra run, Node 26.15.1 (pinned) | 0 | 48 | 0 |
| Format, lint and types | 1 | n/a | stopped at format |
| Lint and types again with --no-fmt | 1 | n/a | 1 error, 0 warnings |
| Proof run (rule switched off) | 1, as required | 20 | 2 |

## Group D failure

`apps/server/src/orchestration-v2/Orchestrator.control-reads.test.ts`
"records a new thread and delegates work without reading the parent's history"

    TypeError: statement.stat is not a function
    src/orchestration-v2/Orchestrator.control-reads.test.ts:2848:34

`StatementSync.stat` does not exist in Node 22.24.0 or 24.24.0. On the pinned Node 26.15.1 the whole file passes. This is the machine's Node, not the branch.

## Format

`apps/mobile/app.config.ts` is the only file. The formatter wants the array near line 532 on one line:

    ? ["./plugins/withWidgetLogoAsset.cjs", cardPacePlugin, widgetsPlugin]

## Lint and types

    typescript(TS2345): Argument of type '"quiet"' is not assignable to parameter of type '"acknowledge" | "dispose"'.
    apps/server/testkit/story/ThreadCommands.ts:589:26

The `action` parameter of `delegatedTaskCommand` (line 868) does not list `"quiet"`. No other complaints in the 16 files.

## Proof run

Yes: exactly the two expected tests failed and nothing else (20 others passed).

- "ends a delegate's turn without a note when quieted by the child, for one turn": `StoryFailure: step 24: thread:quiet-parent-task runs mismatch` (expected [completed, completed])
- "ends a delegate's turn without a note when quieted by the parent, for every later turn": `StoryFailure: step 24: thread:quiet-parent-child runs mismatch`

The source edit was reverted afterwards. No source changes are on this branch.
