# Result: PASS

Branch `cloud-test/notice-4029` at `bdb8a19a5723beef8d0aec9ce66643c62a74099e`. 48.3 s in all.

| Stage | Exit code | Tests passed | Tests failed |
| --- | --- | --- | --- |
| install | 0 | n/a | n/a |
| rule on | 0 | 15 | 0 |
| check | 0 | n/a | n/a |
| rule off | 1 (expected) | 14 | 1 |

"rule off" failed in exactly the required case, "keeps an unread reply's notice when the thread runs again, until it is read". The `sed` changed one line, and `git checkout` restored it.

Run as `bash -c '<whole script>'`: the payload had lost the quotes, and literally `bash -c pnpm install ...` installs nothing. "rule on" and "check" ran at the same time, after install; "rule off" ran after both.

## Failures

### rule off

```
stdout | src/push/DirectPushService.test.ts > DirectPushService > keeps an unread reply's notice when the thread runs again, until it is read
[15:39:48.348] ERROR (#86): Error [AssertionError]: expected [ 'alert', 'background' ] to deeply equal [ 'alert' ]
    at /home/user/t3code/apps/server/src/push/DirectPushService.test.ts:716:18 {
  actual: [ 'alert', 'background' ],
  expected: [ 'alert' ],
  showDiff: true,
  operator: 'deepStrictEqual',
  [cause]: undefined
}

 ❯ |t3| src/push/DirectPushService.test.ts (15 tests | 1 failed) 251ms
   ❯ DirectPushService (14)
     × keeps an unread reply's notice when the thread runs again, until it is read 17ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  |t3| src/push/DirectPushService.test.ts > DirectPushService > keeps an unread reply's notice when the thread runs again, until it is read
AssertionError: expected [ 'alert', 'background' ] to deeply equal [ 'alert' ]

- Expected
+ Received

  [
    "alert",
+   "background",
  ]

 ❯ src/push/DirectPushService.test.ts:716:18
    714|           shells.set(THREAD_A, running);
    715|           yield* service.processThread(THREAD_A);
    716|           assert.deepStrictEqual(kinds, ["alert"]);
       |                  ^
    717|           assert.strictEqual((yield* service.getStatus).activeAlertCou…
    718|
 ❯ ~effect/Effect/successCont ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:1587:28
 ❯ ~effect/Effect/evaluate ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/core.ts:609:30
 ❯ FiberImpl.runLoop ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:741:43
 ❯ FiberImpl.evaluate ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:665:23
 ❯ ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:648:23
 ❯ FiberImpl.evaluate ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:646:29
 ❯ ../../node_modules/.pnpm/effect@4.2.0_patch_hash=d4ec8893d28ee89bb884a206b9585a610945b518118e7d2bf764007994cbf0ea/node_modules/effect/src/internal/effect.ts:1287:17

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 14 passed (15)
   Start at  15:39:39
   Duration  8.66s (transform 58%, setup 23%, import 15%, tests 3%)
```
