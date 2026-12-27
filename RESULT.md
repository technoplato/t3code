# Result: FAIL

Branch `cloud-test/new-thread-4367` at `6570b31dc6aa406266da13c28e093ba55a4c08d0`. The whole command took 67.4 s and exited 0.

It fails on one point: both typecheck stages exit 1 because neither `apps/mobile` nor `apps/mobile-nitro` has a `typecheck` script. No type error was found; those two stages checked no types.

| Stage | Exit | Tests passed | Tests failed | As wanted |
| --- | --- | --- | --- | --- |
| install | 0 | — | — | yes |
| mobile | 0 | 16 (4 files) | 0 | yes |
| nitro | 0 | 36 (6 files) | 0 | yes |
| check (10 files) | 0 | — | — | yes |
| typecheck mobile | 1 | — | — | **no** |
| typecheck nitro | 1 | — | — | **no** |
| broken mobile | 1 | 1 | 4 | yes, must fail |
| broken nitro | 1 | 2 | 1 | yes, must fail |

## Extra run, not part of the command

Run afterwards on the restored sources, in each app folder: `pnpm exec effect-tsgo tsrs --noEmit`.

- `apps/mobile`: exit 0, no output
- `apps/mobile-nitro`: exit 0, no output

This does not change the verdict. Using this line in place of `pnpm run typecheck` would make the two stages check types.

## Environment

Node 22.24.0 was used; the repository asks for 26.15.1 (pnpm warned and continued).

## Typecheck mobile output

~~~~
Error: ERR_PNPM_NO_SCRIPT

  × Missing script: typecheck
  help: Command "typecheck" not found.
~~~~

## Typecheck nitro output

~~~~
Error: ERR_PNPM_NO_SCRIPT

  × Missing script: typecheck
  help: Command "typecheck" not found.
~~~~

## Broken mobile output (expected failure)

~~~~
apps/mobile-nitro/src/features/shortcuts/appShortcuts.ts | 1 -
 apps/mobile/src/features/threads/new-thread-chooser.ts   | 4 ++--
 2 files changed, 2 insertions(+), 3 deletions(-)
note: You are running `vp test` as a Vite+ built-in command. If you meant to run the test npm script, use `vpr test` instead.

 RUN  v5.1.2 /home/user/t3code

 ❯ |@t3tools/mobile (unit)| src/features/threads/new-thread-chooser.test.ts (5 tests | 4 failed) 12ms
   ❯ New chat on the app icon and the New Thread shortcut (5)
     × asks for the project first, over whatever thread is open 7ms
     × puts the chooser in the place of an open sheet and keeps the thread beneath 1ms
     × does not open a second chooser, but replaces one that serves a draft or a share 1ms
     × starts a new thread in the project he picked 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  |@t3tools/mobile (unit)| src/features/threads/new-thread-chooser.test.ts > New chat on the app icon and the New Thread shortcut > asks for the project first, over whatever thread is open
AssertionError: expected { kind: 'navigate', route: { …(2) } } to deeply equal { kind: 'navigate', route: { …(2) } }

- Expected
+ Received

  {
    "kind": "navigate",
    "route": {
-     "name": "NewTaskProject",
+     "name": "Thread",
      "params": {
        "startFresh": true,
      },
    },
  }

 ❯ src/features/threads/new-thread-chooser.test.ts:11:38
      9| describe("New chat on the app icon and the New Thread shortcut", () =>…
     10|   it("asks for the project first, over whatever thread is open", () =>…
     11|     expect(newThreadChooserStep([])).toEqual({ kind: "navigate", route…
       |                                      ^
     12|     expect(newThreadChooserStep([home, thread])).toEqual({ kind: "navi…
     13|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  |@t3tools/mobile (unit)| src/features/threads/new-thread-chooser.test.ts > New chat on the app icon and the New Thread shortcut > puts the chooser in the place of an open sheet and keeps the thread beneath
AssertionError: expected { kind: 'reset', routes: [ …(3) ] } to deeply equal { kind: 'reset', routes: [ …(3) ] }

- Expected
+ Received

@@ -9,11 +9,11 @@
        "params": {
          "threadId": "open",
        },
      },
      {
-       "name": "NewTaskProject",
+       "name": "Thread",
        "params": {
          "startFresh": true,
        },
      },
    ],

 ❯ src/features/threads/new-thread-chooser.test.ts:16:76
     14|
     15|   it("puts the chooser in the place of an open sheet and keeps the thr…
     16|     expect(newThreadChooserStep([home, thread, { name: "ThreadSearch" …
       |                                                                            ^
     17|       kind: "reset",
     18|       routes: [home, thread, chooser],

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  |@t3tools/mobile (unit)| src/features/threads/new-thread-chooser.test.ts > New chat on the app icon and the New Thread shortcut > does not open a second chooser, but replaces one that serves a draft or a share
AssertionError: expected { kind: 'reset', routes: [ …(2) ] } to deeply equal { kind: 'stay' }

- Expected
+ Received

  {
-   "kind": "stay",
+   "kind": "reset",
+   "routes": [
+     {
+       "name": "Home",
+     },
+     {
+       "name": "Thread",
+       "params": {
+         "startFresh": true,
+       },
+     },
+   ],
  }

 ❯ src/features/threads/new-thread-chooser.test.ts:23:51
     21|
     22|   it("does not open a second chooser, but replaces one that serves a d…
     23|     expect(newThreadChooserStep([home, chooser])).toEqual({ kind: "sta…
       |                                                   ^
     24|     for (const params of [
     25|       { startFresh: true, draftId: "draft" },

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  |@t3tools/mobile (unit)| src/features/threads/new-thread-chooser.test.ts > New chat on the app icon and the New Thread shortcut > starts a new thread in the project he picked
AssertionError: expected { name: 'Thread', …(1) } to deeply equal { name: 'Thread', …(1) }

- Expected
+ Received

  {
    "name": "Thread",
    "params": {
      "draft": {
+       "draftId": undefined,
        "environmentId": "mac-mini",
+       "incomingShareId": undefined,
        "projectId": "picked",
-       "requestId": "new-request",
      },
    },
  }

 ❯ src/features/threads/new-thread-chooser.test.ts:39:78
     37|     const project = { environmentId: "mac-mini", id: "picked" };
     38|     const newRequestId = () => "new-request";
     39|     expect(pickedProjectThread({ project, startFresh: true, newRequest…
       |                                                                              ^
     40|       name: "Thread",
     41|       params: {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  1 failed (1)
      Tests  4 failed | 1 passed (5)
   Start at  22:27:44
   Duration  213ms (setup 53%, transform 31%, tests 10%, import 4%, worker 2%)
~~~~

## Broken nitro output (expected failure)

~~~~
note: You are running `vp test` as a Vite+ built-in command. If you meant to run the test npm script, use `vpr test` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.
The `css.devSourcemap` option is deprecated. Please use `dev.sourcemap.css` instead.

 RUN  v5.1.2 /home/user/t3code

 ❯ |@t3tools/mobile-nitro| src/features/shortcuts/appShortcuts.test.ts (3 tests | 1 failed) 10ms
   ❯ appShortcuts (3)
     × asks for the project first when New chat is started from the app icon 5ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  |@t3tools/mobile-nitro| src/features/shortcuts/appShortcuts.test.ts > appShortcuts > asks for the project first when New chat is started from the app icon
AssertionError: expected { kind: 'new-chat' } to deeply equal { kind: 'new-chat', …(1) }

- Expected
+ Received

  {
-   "chooseProject": true,
    "kind": "new-chat",
  }

 ❯ src/features/shortcuts/appShortcuts.test.ts:21:41
     19|   it("asks for the project first when New chat is started from the app…
     20|     const newChat = buildAppShortcutItems()[0];
     21|     expect(shortcutLink(newChat?.href)).toEqual({ kind: "new-chat", ch…
       |                                         ^
     22|     expect(shortcutLink("/threads/env-1/thread-1")).toEqual({
     23|       kind: "thread",

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 2 passed (3)
   Start at  22:27:46
   Duration  7.40s (transform 68%, setup 25%, import 7%)
~~~~
