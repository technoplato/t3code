# Mobile suite: cloud-test/unread-quick-action

- Commit tested: `982315643ceec84f1a9690010b3c91be1d095fb4` (branch head; the job named `95d89d6419e2`, its parent)
- Suite ran to its end: yes
- Suite exit code: 1
- Command wall-clock: 186.5 s

## Totals

```
Test Files  11 failed | 300 passed (311)
Tests  29 failed | 2810 passed (2839)
Duration  164.39s (tests 36%, import 28%, transform 20%, environment 8%, setup 7%)
```

34 distinct FAIL lines: 29 failed tests, and 5 files that failed to load (their tests are not in the test totals). Not compared with the base here.

## FAIL lines

```
FAIL  |react| src/components/ui/AppBar.test.tsx > turns swipe-back on again when a guarded form has nothing left to lose
FAIL  |react| src/features/files/ZipArchiveView.test.tsx [ src/features/files/ZipArchiveView.test.tsx ]
FAIL  |react| src/features/threads/QuestionAttachments.test.tsx [ src/features/threads/QuestionAttachments.test.tsx ]
FAIL  |react| src/features/threads/ThreadHeader.test.tsx [ src/features/threads/ThreadHeader.test.tsx ]
FAIL  |react| src/lib/filePreview.test.ts [ src/lib/filePreview.test.ts ]
FAIL  |unit| src/features/agent-awareness/notificationNavigation.test.ts [ src/features/agent-awareness/notificationNavigation.test.ts ]
FAIL  |unit| src/features/home/useThreadListActions.test.ts > thread drops > holds the dropped row's slot in Active while its state change lands
FAIL  |unit| src/features/home/useThreadListActions.test.ts > thread drops > holds the dropped row's slot in Pinned while its state change lands
FAIL  |unit| src/features/threads/threadListDrag.test.ts > floating drop targets > floats Pinned under the bar only while Pinned has no rows
FAIL  |unit| src/features/threads/threadListDrag.test.ts > floating drop targets > floats Settled while its header is off screen, or there is none
FAIL  |unit| src/features/threads/threadListDrag.test.ts > the Pinned/Active line > drops at the end of Pinned or the start of Active, by that side
FAIL  |unit| src/features/threads/threadListDrag.test.ts > the Pinned/Active line > follows the way the pointer last moved, as the desktop sidebar does
FAIL  |unit| src/features/threads/threadListDrag.test.ts > the Pinned/Active line > reaches a little under the last pinned row when Active is empty
FAIL  |unit| src/features/threads/threadListDrag.test.ts > the Pinned/Active line > spans from the middle of the last pinned row to the middle of the first active one
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drag lift > lifts the thread under the pointer
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drag rows > gives each row the section its place in the list means
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drop target > gives the floating targets the drop while the pointer is on them
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drop target > is the same slot at any scroll offset
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drop target > reads a drop on the queued tasks as the first slot under them
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drop target > settles anywhere in Settled, with the bar under its header
FAIL  |unit| src/features/threads/threadListDrag.test.ts > thread drop target > takes the slot before or after the row under the pointer, by its middle
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > does not take a list coasting past its top for its inset
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > drops nothing when the gesture is taken away or the drag is cancelled
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > drops the lifted row at the slot under the pointer
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > measures the pointer from the list's own top, wherever the list is on screen
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > pins on the floating Pinned target while Pinned is empty
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > refuses to lift while the screen says no
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > scrolls the list under a row held near an edge and retargets as rows pass
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > scrolls up to a top inset the list only shows by where it rests
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > stops auto-scroll when the pointer leaves the edge, and at the list's end
FAIL  |unit| src/features/threads/threadListDragEngine.test.ts > thread list drag > stops the list's own scrolling before it reads where the rows are
FAIL  |unit| src/lib/markdownDocument.test.ts > bare URLs > are left alone in links, code, HTML attributes and math: [demo](https://demo--app.example.xyz) and `https://demo--app.example.xyz`
FAIL  |unit| src/reactCompilerCoverage.test.ts > React Compiler coverage > compiles src/features/settings/ModelRoutingMobileSection.tsx
FAIL  |unit| src/reactCompilerCoverage.test.ts > React Compiler coverage > compiles src/features/threads/HtmlRenderWebView.tsx
```
