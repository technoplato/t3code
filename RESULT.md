# Patched packages (#3725): FAIL

The check stage exits 1 on formatting. Every other stage did what it should.

Commit `fbf91c08cd65ec4cdc02a3830cf180b5be763150` (head of `cloud-test/patched-packages-3725`), 23.4 s in total. The command itself exits 0, because its last step is `git checkout scripts`.
Run on Node 22.24.0; the repository asks for 26.15.1, so pnpm printed an "Unsupported engine" warning.

| Stage | Exit code | Result |
| --- | --- | --- |
| install | 0 | done |
| tests | 0 | 11 passed, 0 failed (2 files) |
| check | 1 | formatting issues in 2 files |
| real | 0 | `after a real install, stale: []` |
| broken | 1 | 3 failed, 1 passed (failure expected) |

## check, in full

```
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
error: Formatting issues found
scripts/lib/patched-packages.mjs (0ms)
scripts/lib/patched-packages.test.ts (0ms)

Found formatting issues in 2 files (143ms, 4 threads). Run `vp check --fix` to fix them.
```

`vp check` stopped at formatting. An extra run after the job, the same check with `--no-fmt`, exits 1:

```
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
error: Lint or type issues found
x t3code(no-low-value-comments): Drop the PR or issue number; git history records it. Keep the reason.
    ,-[scripts/lib/patched-packages.mjs:45:1]
 44 |     
 45 | ,-> /**
 46 | |    * Before a build: a checkout that got new commits but no new install still compiles the old
 47 | |    * patches, and nothing in the app says so (#3725).
 48 | `->  */
 49 |     export function ensurePatchedPackages(repoRoot) {
    `----

Found 1 error and 0 warnings in 5 files (633ms, 4 threads)
```

## broken, in full (failure expected)

```
scripts/lib/patched-packages.mjs | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)
note: You are running `vp test` as a Vite+ built-in command. If you meant to run the test npm script, use `vpr test` instead.

 RUN  v5.1.2 /home/user/t3code

 ❯ |root| scripts/lib/patched-packages.test.ts (4 tests | 3 failed) 10ms
   ❯ patched packages before an install (4)
     × names each patch the folder holds in another version, or not at all 6ms
     × puts them right before the build, and installs nothing when they are 1ms
     × refuses to build when the install did not put them right 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  |root| scripts/lib/patched-packages.test.ts > patched packages before an install > names each patch the folder holds in another version, or not at all
AssertionError: expected [] to deeply equal [ 'expo-widgets@58.0.29', …(1) ]

- Expected
+ Received

- [
-   "expo-widgets@58.0.29",
-   "react-native-keyboard-controller@1.23.0",
- ]
+ []

 ❯ scripts/lib/patched-packages.test.ts:21:78
     19|   it("names each patch the folder holds in another version, or not at …
     20|     expect(findStalePatches(lock("53bbfac3"), lock("53bbfac3"))).toEqu…
     21|     expect(findStalePatches(lock("53bbfac3"), lock("4c511490", "2ed70e…
       |                                                                              ^
     22|       "expo-widgets@58.0.29",
     23|       "react-native-keyboard-controller@1.23.0",

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  |root| scripts/lib/patched-packages.test.ts > patched packages before an install > puts them right before the build, and installs nothing when they are
AssertionError: expected [] to deeply equal [ 'expo-widgets@58.0.29' ]

- Expected
+ Received

- [
-   "expo-widgets@58.0.29",
- ]
+ []

 ❯ scripts/lib/patched-packages.test.ts:39:40
     37|       },
     38|     };
     39|     expect(bringPatchesInLine(folder)).toEqual(["expo-widgets@58.0.29"…
       |                                        ^
     40|     expect(bringPatchesInLine(folder)).toEqual([]);
     41|     expect(installs).toBe(1);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  |root| scripts/lib/patched-packages.test.ts > patched packages before an install > refuses to build when the install did not put them right
AssertionError: expected [Function] to throw an error

- Expected:
null

+ Received:
undefined

 ❯ scripts/lib/patched-packages.test.ts:51:7
     49|         install: () => {},
     50|       }),
     51|     ).toThrow("expo-widgets@58.0.29");
       |       ^
     52|   });
     53|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 1 passed (4)
   Start at  00:58:50
   Duration  187ms (setup 46%, transform 37%, tests 10%, import 5%, worker 2%)
```
