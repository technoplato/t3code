# Patched packages (#3725): PASS

Tests, check and real exit 0, "stale" is an empty list, and the broken stage fails as intended.

Commit `e0353255c1230de59b69a7d41cbf731b0747f818` (head of `cloud-test/patched-packages-3725`), 21.4 s in total. The command itself exits 0; its last step is `git checkout scripts`.
Run on Node 22.24.0; the repository asks for 26.15.1, so pnpm printed an "Unsupported engine" warning.
This replaces the FAIL report for the earlier commit `fbf91c08c`. This branch's source files are still from that commit; only this file was updated.

| Stage | Exit code | Result |
| --- | --- | --- |
| install | 0 | done |
| tests | 0 | 11 passed, 0 failed (2 files) |
| check | 0 | format, lint and types clean in 5 files |
| real | 0 | `after a real install, stale: []` |
| broken | 1 | 3 failed, 1 passed (failure expected) |

## check, in full

```
note: You are running `vp check` as a Vite+ built-in command. If you meant to run the check npm script, use `vpr check` instead.
pass: All 5 files are correctly formatted (129ms, 4 threads)
pass: Found no warnings, lint errors, or type errors in 5 files (630ms, 4 threads)
```

## broken, in full (failure expected)

```
 scripts/lib/patched-packages.mjs | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)
note: You are running `vp test` as a Vite+ built-in command. If you meant to run the test npm script, use `vpr test` instead.

 RUN  v5.1.2 /home/user/t3code

 ❯ |root| scripts/lib/patched-packages.test.ts (4 tests | 3 failed) 9ms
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

 ❯ scripts/lib/patched-packages.test.ts:25:78
     23|   it("names each patch the folder holds in another version, or not at …
     24|     expect(findStalePatches(lock("53bbfac3"), lock("53bbfac3"))).toEqu…
     25|     expect(findStalePatches(lock("53bbfac3"), lock("4c511490", "2ed70e…
       |                                                                              ^
     26|       "expo-widgets@58.0.29",
     27|       "react-native-keyboard-controller@1.23.0",

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  |root| scripts/lib/patched-packages.test.ts > patched packages before an install > puts them right before the build, and installs nothing when they are
AssertionError: expected [] to deeply equal [ 'expo-widgets@58.0.29' ]

- Expected
+ Received

- [
-   "expo-widgets@58.0.29",
- ]
+ []

 ❯ scripts/lib/patched-packages.test.ts:43:40
     41|       },
     42|     };
     43|     expect(bringPatchesInLine(folder)).toEqual(["expo-widgets@58.0.29"…
       |                                        ^
     44|     expect(bringPatchesInLine(folder)).toEqual([]);
     45|     expect(installs).toBe(1);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  |root| scripts/lib/patched-packages.test.ts > patched packages before an install > refuses to build when the install did not put them right
AssertionError: expected [Function] to throw an error

- Expected:
null

+ Received:
undefined

 ❯ scripts/lib/patched-packages.test.ts:55:7
     53|         install: () => {},
     54|       }),
     55|     ).toThrow("expo-widgets@58.0.29");
       |       ^
     56|   });
     57|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 1 passed (4)
   Start at  01:01:57
   Duration  173ms (setup 52%, transform 29%, tests 11%, import 5%, worker 3%)
```
