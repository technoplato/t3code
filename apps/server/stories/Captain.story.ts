import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

import { threadShellFromProjection } from "../src/orchestration-v2/ProjectionStore.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Captains", () => {
  const story = Story.make({
    name: "captain",
    settings: { captainModeEnabled: true },
    providers: { codex: { driver: "codex", reportsSteerAcceptance: true } },
  });
  const captain = Thread.ref("captain");
  const sent = (id: string, text: string) =>
    Provider.turnItem(captain, {
      type: "dynamic_tool",
      id,
      status: "completed",
      toolName: "mcp__t3-code__message_user",
      input: { message: text },
      output: { sentMessage: text },
    });

  it.effect("briefs a promoted thread, keeps its private work quiet, and hands it back", () =>
    story(
      Story.runningTurn(captain, "ship the release"),
      Story.emit(Provider.turnCompleted(captain)),

      Story.advance("1 minute"),

      // Taking the role starts nothing. The brief rides on the user's next message instead.
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.runs(captain, ["completed"]),
      Story.projection(captain, (projection) => {
        assert.strictEqual(projection.turnItems.at(-1)?.type, "system_notice");
      }),
      Story.shell(captain, (shell) => {
        assert.isNotNull(shell?.captain ?? null);
      }),
      Story.when(Thread.queue(captain, "take over the release")),
      Story.turnStarts(captain, /^take over the release\n[\s\S]*You are this thread's captain/),

      // The user is never queued behind the captain's own work.
      Story.when(Thread.queue(captain, "hold the android build")),
      Story.call(Provider.steerTurn, {
        threadId: captain,
        text: /^hold the android build\n\n\[T3 Code: you are the captain; never do work yourself\. The user sees only `message_user`\. Call it before any other tool/,
      }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
      Story.emit(sent("told", "Android is on hold.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.shell(captain, (shell) => {
        assert.isFalse(shell?.latestRunQuiet ?? false);
      }),

      // Text nobody can see must not mark the thread unread or notify.
      Story.when(Thread.queue(captain, "a worker finished", { createdBy: "agent" })),
      Story.turnStarts(
        captain,
        /^a worker finished\n\n\[[^[]*only if the user needs an answer, outcome, or plan change\. [^[]*\]$/,
      ),
      Story.emit(Provider.assistantMessage(captain, "Noted, nothing to report.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.shell(captain, (shell) => {
        assert.isTrue(shell?.latestRunQuiet);
      }),

      Story.advance("1 minute"),
      Story.when(Thread.captain(captain, false)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.send(captain, "thanks")),
      Story.turnStarts(captain, /^thanks\n\n\[T3 Code: You are no longer a captain/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "bye")),
      Story.turnStarts(captain, "bye"),
      Story.shell(captain, (shell) => {
        assert.isNull(shell?.captain ?? null);
      }),
    ),
  );

  it.effect("starts a new thread as a captain", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /^ship the release\n[\s\S]*You are this thread's captain/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "hold android")),
      Story.turnStarts(captain, /^hold android\n\n\[[^[]*\]$/),
    ),
  );

  it.effect("dates a captain's last result by its last visible message, whoever wakes it", () => {
    const quietRun = (text: RegExp) => [
      Story.turnStarts(captain, text),
      Story.emit(Provider.assistantMessage(captain, "Nothing to report.")),
      Story.advance("1 minute"),
      Story.emit(Provider.turnCompleted(captain)),
    ];
    const lastResultIs = (resultAt: (projection: OrchestrationV2ThreadProjection) => unknown) =>
      Story.projection(captain, (projection) => {
        const shell = threadShellFromProjection(projection);
        assert.isTrue(shell.latestRunQuiet);
        assert.isNotNull(shell.lastResultAt ?? null);
        assert.deepEqual(shell.lastResultAt, resultAt(projection));
      });
    const runEnded = (runIndex: number) => (projection: OrchestrationV2ThreadProjection) =>
      projection.runs[runIndex]?.completedAt;
    const messageSent = (id: string) => (projection: OrchestrationV2ThreadProjection) =>
      projection.turnItems.find((item) => item.id === id)?.completedAt;
    const unread = (expected: boolean) =>
      Story.shell(captain, (shell) => {
        assert.isTrue(shell?.latestRunQuiet);
        const resultAt = shell!.lastResultAt!.epochMilliseconds;
        assert.strictEqual(resultAt > shell!.lastVisitedAt!.epochMilliseconds, expected);
      });
    const check = { scheduledTaskId: ScheduledTaskId.make("schedule:captain-quiet") };
    return story(
      Story.runningTurn(captain, "ship the release"),
      Story.advance("1 minute"),
      Story.emit(Provider.turnCompleted(captain)),
      Story.advance("1 minute"),
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),

      // What it said before the promotion was visible.
      Story.when(Thread.send(captain, "worker one is done", { createdBy: "agent" })),
      ...quietRun(/worker one is done/),
      lastResultIs(runEnded(0)),

      Story.when(Thread.send(captain, "how is it going?")),
      Story.turnStarts(captain, /how is it going/),
      Story.emit(sent("told", "Half done.")),
      // The user reads it while the captain works on, and the run ends with nothing more shown.
      Story.advance("1 minute"),
      Story.when(Thread.visit(captain)),
      Story.advance("4 minutes"),
      Story.emit(Provider.turnCompleted(captain)),

      Story.when(Thread.send(captain, "worker two is done", { createdBy: "agent" })),
      ...quietRun(/worker two is done/),
      lastResultIs(messageSent("told")),
      unread(false),

      // The check must not mistake the quiet wake before it for something the user was shown.
      Story.when(Thread.send(captain, "check the build", check)),
      ...quietRun(/check the build/),
      lastResultIs(messageSent("told")),
      Story.when(Thread.send(captain, "worker three is done", { createdBy: "agent" })),
      ...quietRun(/worker three is done/),
      lastResultIs(messageSent("told")),
      unread(false),

      // A message outlives the stop of its run.
      Story.advance("1 minute"),
      Story.when(Thread.send(captain, "start the upload")),
      Story.turnStarts(captain, /start the upload/),
      Story.emit(sent("uploading", "Uploading now.")),
      Story.advance("1 minute"),
      Story.when(Thread.stop(captain)),
      Story.call(Provider.interruptTurn, { threadId: captain }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(captain)),
      Story.when(Thread.send(captain, "worker four is done", { createdBy: "agent" })),
      ...quietRun(/worker four is done/),
      lastResultIs(messageSent("uploading")),
      unread(true),
      Story.when(Thread.visit(captain)),
      unread(false),

      // A failure nobody saw outlives the quiet wake after it.
      Story.advance("1 minute"),
      Story.when(Thread.send(captain, "worker five is done", { createdBy: "agent" })),
      Story.turnStarts(captain, /worker five is done/),
      Story.advance("1 minute"),
      Story.emit(
        Provider.turnFailed(captain, {
          message: "Provider failed",
          class: "provider_error",
          code: "provider_failed",
        }),
      ),
      Story.when(Thread.send(captain, "check again", check)),
      ...quietRun(/check again/),
      lastResultIs((projection) => projection.runs.at(-2)?.completedAt),
      unread(true),
    );
  });

  it.effect(
    "keeps a captain's own question open until the user answers or writes something else",
    () => {
      const asks = (open: boolean) =>
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.pendingRuntimeRequest?.kind === "user_input", open);
        });
      return story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.when(Thread.send(captain, "ship the release")),
        Story.turnStarts(captain),
        Story.when(Thread.askUser(captain, "Which store first?", ["iOS", "Android"])),
        // The captain goes on, and the question outlives its turn.
        asks(true),
        Story.emit(sent("asked", "Both builds are ready.")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.runs(captain, ["completed"]),
        asks(true),
        Story.when(Thread.answer(captain, "Android")),
        asks(false),
        Story.turnStarts(
          captain,
          /^Which store first\?\nAndroid\n\n\[T3 Code: you are the captain/,
        ),

        Story.when(Thread.askUser(captain, "Announce it now?", [])),
        asks(true),
        // A schedule writes in the user's name, but the user has read nothing.
        Story.when(
          Thread.queue(captain, "nightly check", {
            scheduledTaskId: ScheduledTaskId.make("scheduled-task:nightly"),
          }),
        ),
        Story.call(Provider.steerTurn, { threadId: captain, text: /nightly check/ }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
        asks(true),
        Story.emit(Provider.turnCompleted(captain)),
        // No agent reads /compact, so it answers nothing.
        Story.when(Thread.send(captain, "/compact")),
        Story.call(Provider.compactThread, { threadId: captain }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(captain)),
        Story.emit(Provider.turnCompleted(captain)),
        asks(true),
        Story.when(Thread.send(captain, "wait for the Android build")),
        asks(false),
        Story.turnStarts(captain, /^wait for the Android build\n/),
      );
    },
  );

  it.effect(
    "rejects non-user runtime-request.respond on a captain question while preserving user answers and agent sends (#5147)",
    () => {
      const asks = (open: boolean) =>
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.pendingRuntimeRequest?.kind === "user_input", open);
        });
      return story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.when(Thread.send(captain, "ship the release")),
        Story.turnStarts(captain),
        Story.when(Thread.askUser(captain, "Which store first?", ["iOS", "Android"])),
        Story.emit(sent("asked", "Both builds are ready.")),
        Story.emit(Provider.turnCompleted(captain)),
        asks(true),

        // Automated/MCP agent respond is refused and leaves the captain question pending.
        Story.when(
          Thread.answer(captain, "[Voice Router] ambient dispatch", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.rejected(
          "OrchestratorDispatchError",
          /Only the user can answer a captain's question/,
        ),
        asks(true),

        // Unattributed respond without createdBy: "user" is also refused.
        Story.when(Thread.answer(captain, "Android", { createdBy: null })),
        Story.rejected(
          "OrchestratorDispatchError",
          /Only the user can answer a captain's question/,
        ),
        asks(true),

        // Automated/MCP messages deliver normally without closing the captain's open question.
        Story.when(
          Thread.send(captain, "[Voice Router] ambient dispatch", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.turnStarts(captain, /ambient dispatch/),
        Story.emit(Provider.turnCompleted(captain)),
        asks(true),

        // Human UI answers (createdBy: "user") still resolve the captain question normally.
        Story.when(Thread.answer(captain, "Android")),
        asks(false),
        Story.turnStarts(
          captain,
          /^Which store first\?\nAndroid\n\n\[T3 Code: you are the captain/,
        ),
      );
    },
  );

  it.effect("records no question for a turn the user stopped", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.when(Thread.interrupt(captain)),
      Story.call(Provider.interruptTurn),
      Story.when(Thread.askUser(captain, "Which store first?", [])),
      Story.rejected("OrchestratorDispatchError", /without an active captain turn/),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnCompleted(captain)),
      Story.shell(captain, (shell) => {
        assert.isNull(shell?.pendingRuntimeRequest ?? null);
      }),
    ),
  );

  it.effect("keeps a captain's status until it is stopped", () => {
    const status = (expected: string | undefined) =>
      Story.shell(captain, (shell) => {
        assert.strictEqual(shell?.captain?.status, expected);
      });
    return story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.when(Thread.setStatus(captain, "Building both apps")),
      Story.emit(Provider.turnCompleted(captain)),
      status("Building both apps"),

      Story.when(Thread.send(captain, "how is it going?")),
      Story.turnStarts(captain),
      Story.when(Thread.stop(captain)),
      Story.call(Provider.interruptTurn),
      status(undefined),
      Story.when(Thread.setStatus(captain, "Building both apps")),
      Story.rejected("OrchestratorDispatchError", /without an active captain turn/),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnCompleted(captain)),
      status(undefined),
    );
  });

  it.effect("repeats a captain's brief after a compaction dropped it", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /You are this thread's captain/),
      Story.advance("1 second"),
      Story.emit(
        Provider.turnItem(captain, {
          type: "compaction",
          id: "compacted",
          status: "completed",
          driver: ProviderDriverKind.make("codex"),
        }),
      ),
      Story.emit(sent("told", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.advance("1 second"),
      Story.when(Thread.send(captain, "and the docs")),
      Story.turnStarts(captain, /^and the docs\n[\s\S]*You are this thread's captain/),
      Story.emit(sent("docs", "Docs too.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "thanks")),
      Story.turnStarts(captain, /^thanks\n(?![\s\S]*You are this thread's captain)/),
    ),
  );

  it.effect("starts a captain by default when captainModeEnabled is omitted", () =>
    Story.make({
      name: "captain-default-on",
      providers: { codex: { driver: "codex", reportsSteerAcceptance: true } },
    })(
      Story.when(Thread.create(captain, { captain: true })),
      Story.shell(captain, (shell) => {
        assert.isNotNull(shell?.captain ?? null);
      }),
    ),
  );

  it.effect("starts no captain while the lab is off", () =>
    Story.make({ name: "captain-off", settings: { captainModeEnabled: false } })(
      Story.when(Thread.create(captain, { captain: true })),
      Story.rejected("OrchestratorDispatchError", /Captain mode is off/),
    ),
  );

  it.effect("starts workers as ordinary threads", () => {
    const worker = Thread.ref("captain-worker");
    return story(
      Story.runningTurn(captain, "ship the release"),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.send(captain, "take over the release")),
      Story.turnStarts(captain),
      Story.when(Thread.delegate(captain, "fix the login crash", { as: worker })),
      // A worker that inherited the role would answer into a chat that hides its words.
      Story.turnStarts(worker, /fix the login crash$/),
      Story.shell(worker, (shell) => {
        assert.isNull(shell?.captain ?? null);
      }),
    );
  });

  it.effect("does not replace the session under a running turn", () =>
    story(
      Story.runningTurn(captain, "ship the release"),
      Story.when(Thread.captain(captain, true)),
      Story.rejected("OrchestratorDispatchError", /current turn to finish/),
      Story.runs(captain, ["running"]),
    ),
  );

  describe("moving threads", () => {
    const thread = Thread.ref("moved");
    const runBy = (parentThreadId: string | null) =>
      Story.shell(thread, (shell) => {
        assert.strictEqual(shell?.lineage.parentThreadId ?? null, parentThreadId);
      });
    const markers = (expected: ReadonlyArray<string>) =>
      Story.projection(captain, (projection) => {
        assert.deepStrictEqual(
          projection.turnItems.flatMap((item) =>
            item.type === "system_notice" && item.status !== "cancelled" ? [item.message] : [],
          ),
          expected,
        );
      });
    const startCaptain = [
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.emit(sent("ready", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
    ] as const;

    it.effect("a captain takes over a running thread, hears how it ends, and gives it back", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.advance("10 seconds"),

        // Nothing starts: the thread goes on and the captain hears about it later.
        Story.when(Thread.moveToCaptain(thread, captain)),
        runBy(captain),
        markers(["Took over thread:moved"]),
        Story.runs(captain, ["completed"]),
        Story.runs(thread, ["running"]),
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.runningSubagentCount, 1);
        }),

        Story.emit(Provider.assistantMessage(thread, "The crash is fixed.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(
          captain,
          /The user assigned these threads to you[\s\S]*"thread:moved" \(threadId `thread:moved`\)/,
        ),
        Story.emit(Provider.turnCompleted(captain)),

        // Later work reports as well, and what the captain already heard is not repeated.
        Story.advance("10 seconds"),
        Story.when(Thread.send(thread, "add a test", { createdBy: "agent" })),
        Story.turnStarts(thread, "add a test"),
        Story.advance("10 seconds"),
        Story.when(Thread.removeFromCaptain(thread)),
        runBy(null),
        markers(["Took over thread:moved", "Gave back thread:moved"]),
        Story.runs(thread, ["completed", "running"]),
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.runningSubagentCount ?? 0, 0);
        }),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(captain, ["completed", "completed"]),
        Story.when(Thread.send(captain, "what is left?")),
        Story.turnStarts(
          captain,
          /^what is left\?\n(?![\s\S]*assigned these threads to you)[\s\S]*took these threads back/,
        ),
      ),
    );

    it.effect("a thread moved to a captain that is stopping goes on", () =>
      story(
        ...startCaptain,
        Story.when(Thread.send(captain, "and the docs")),
        Story.turnStarts(captain),
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.stop(captain)),
        Story.call(Provider.interruptTurn, { threadId: captain }),
        Story.advance("1 second"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.succeed(Provider.interruptTurn),
        Story.advance("10 seconds"),
        Story.runs(captain, ["completed", "interrupted"]),
        runBy(captain),
        Story.runs(thread, ["running"]),
      ),
    );

    it.effect("an undone move leaves no trace in the captain's chat", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        markers(["Took over thread:moved"]),
        Story.when(Thread.removeFromCaptain(thread)),
        markers([]),
        runBy(null),
        Story.when(Thread.send(captain, "hi")),
        Story.turnStarts(captain, /^hi\n\n\[[^[]*\]$/),
      ),
    );

    it.effect("taking a thread back drops the result its captain has yet to hear", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        // The captain is busy, so the wake waits for its turn to end.
        Story.emit(Provider.turnCompleted(thread)),
        Story.call(Provider.steerTurn, { threadId: captain }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.runs(captain, ["completed", "running", "queued"]),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.emit(Provider.turnCompleted(captain)),
        Story.runs(captain, ["completed", "completed", "cancelled"]),
      ),
    );

    it.effect("taking a thread back mid-delivery keeps the captain's records its own", () => {
      const other = Thread.ref("moved-too");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.runningTurn(other, "update the docs"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.moveToCaptain(other, captain)),
        Story.when(Thread.send(captain, "what is next?")),
        Story.turnStarts(captain),
        Story.emit(Provider.assistantMessage(thread, "CRASH_FIXED")),
        Story.emit(Provider.turnCompleted(thread)),
        // The result joined the captain's running turn, and is not read yet.
        Story.call(Provider.steerTurn, { threadId: captain, text: /CRASH_FIXED/ }),
        Story.emit(Provider.assistantMessage(other, "DOCS_UPDATED")),
        Story.emit(Provider.turnCompleted(other)),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.succeed(Provider.steerTurn),
        Story.call(Provider.steerTurn, { threadId: captain, text: /DOCS_UPDATED/ }),
        Story.succeed(Provider.steerTurn),
        Story.projection(thread, ({ runs }) => assert.lengthOf(runs, 1)),
      );
    });

    it.effect("a thread keeps running its own subagents under a captain", () => {
      const worker = Thread.ref("moved-worker");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.delegate(thread, "find the cause", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(Provider.turnCompleted(thread)),
        Story.emit(Provider.assistantMessage(worker, "A null token.")),
        Story.emit(Provider.turnCompleted(worker)),
        // Its subagent reports to it, not to the captain.
        Story.turnStarts(thread, /A null token/),
        Story.runs(captain, ["completed"]),
        Story.projection(worker, ({ thread }) => assert.isNull(thread.takenOver ?? null)),
      );
    });

    it.effect(
      "Stop reaches work under a thread that was idle when the captain took it over",
      () => {
        const worker = Thread.ref("moved-worker");
        return story(
          ...startCaptain,
          Story.runningTurn(thread, "fix the login crash"),
          Story.when(Thread.delegate(thread, "find the cause", { as: worker })),
          Story.turnStarts(worker),
          Story.emit(Provider.turnCompleted(thread)),
          Story.when(Thread.moveToCaptain(thread, captain)),
          Story.when(Thread.stop(captain)),
          Story.call(Provider.interruptTurn, { threadId: worker }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.turnInterrupted(worker)),
          Story.call(Provider.interruptTurn, { threadId: thread }),
          Story.succeed(Provider.interruptTurn),
          Story.runs(worker, ["interrupted"]),
        );
      },
    );

    it.effect("deleting a captain keeps the threads it took over", () => {
      const worker = Thread.ref("captain-worker");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "draft them", { as: worker })),
        Story.turnStarts(worker),
        Story.when(Thread.delete(captain)),
        Story.call(Provider.unloadThread, { threadId: worker }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: worker }),
        Story.succeed(Provider.unloadThread),
        Story.projection(worker, ({ thread }) => assert.isNotNull(thread.deletedAt)),
        runBy(null),
        Story.runs(thread, ["running"]),
      );
    });

    it.effect("archiving a captain gives back the threads it took over", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "what is left?")),
        Story.turnStarts(captain, /assigned these threads to you/),
        Story.emit(sent("left", "Nothing.")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.archive(captain)),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        runBy(null),
        Story.projection(thread, ({ thread }) => assert.isNull(thread.archivedAt)),
        markers(["Took over thread:moved", "Gave back thread:moved"]),
        Story.when(Thread.unarchive(captain)),
        runBy(null),
        Story.when(Thread.send(captain, "hi")),
        Story.turnStarts(captain, /took these threads back/),
      ),
    );

    it.effect("a captain hears what the user wrote straight to its thread", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        // It joins the running turn, which the captain is not told of on its own.
        Story.when(Thread.steer(thread, "leave the signup page alone")),
        Story.call(Provider.steerTurn, { threadId: thread, text: "leave the signup page alone" }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(thread, { status: "completed" })),
        Story.runs(captain, ["completed"]),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(
          captain,
          /wrote straight to threads you run[\s\S]*"thread:moved" \(threadId `thread:moved`\): "leave the signup page alone"/,
        ),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.send(captain, "thanks")),
        Story.turnStarts(captain, /^thanks\n(?![\s\S]*wrote straight to)/),
      ),
    );

    it.effect("a resumed captain still hears what happened to its threads", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.send(captain, "what is next?")),
        Story.turnStarts(captain),
        Story.emit(Provider.turnInterrupted(captain)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.continue(captain)),
        Story.turnStarts(
          captain,
          /^Continue where you left off\.\n[\s\S]*assigned these threads to you/,
        ),
      ),
    );

    it.effect("a thread the captain started becomes the user's own", () => {
      const worker = Thread.ref("captain-worker");
      return story(
        ...startCaptain,
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "draft them", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.removeFromCaptain(worker)),
        Story.when(Thread.stop(captain)),
        Story.runs(worker, ["running"]),
        Story.emit(Provider.turnCompleted(worker)),
        Story.runs(captain, ["completed", "completed"]),
        Story.when(Thread.moveToCaptain(worker, captain)),
        Story.when(Thread.captain(captain, false)),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        Story.shell(worker, (shell) => {
          assert.isNull(shell?.lineage.parentThreadId ?? null);
        }),
      );
    });

    it.effect("moves only ordinary threads, and only to captains", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(captain, thread)),
        Story.rejected("OrchestratorDispatchError", /is not a captain/),
        Story.when(Thread.moveToCaptain(captain, captain)),
        Story.rejected("OrchestratorDispatchError", /cannot run another captain/),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.rejected("OrchestratorDispatchError", /No captain runs this thread/),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.rejected("OrchestratorDispatchError", /cannot move to a captain/),
      ),
    );

    it.effect(
      "attributes peer-captain messages, frames them quietly, and never nags when unanswered",
      () => {
        const peerCaptain = Thread.ref("peer-captain");
        return story(
          Story.when(Thread.create(peerCaptain, { captain: true })),
          Story.when(Thread.create(captain, { captain: true })),
          Story.when(Thread.send(captain, "ship the release")),
          Story.turnStarts(captain, /You are this thread's captain/),
          Story.emit(sent("ack", "On it.")),
          Story.emit(Provider.turnCompleted(captain)),
          // Peer captain sends a work request: enriched captain attribution + peer-specific note.
          Story.when(
            Thread.send(captain, "please add captain discovery to t3_thread_list", {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: peerCaptain,
            }),
          ),
          Story.turnStarts(
            captain,
            /^\[T3 Code: captain "thread:peer-captain" \(.*thread "thread:peer-captain"\) sent this message, not the user\.\]\n\nplease add captain discovery to t3_thread_list\n\n\[T3 Code: you are the captain; never do work yourself\. This message came from a peer agent or captain, not the user\.[\s\S]*reply once via `t3_thread_send` when done or blocked, and never send empty "got it" or "thanks" replies\.\]$/,
          ),
          Story.emit(Provider.assistantMessage(captain, "Delegating to a worker in my repo.")),
          Story.emit(Provider.turnCompleted(captain)),
          // Stays quiet without calling message_user, and CaptainReplyReactor does NOT nag.
          Story.shell(captain, (shell) => {
            assert.isTrue(shell?.latestRunQuiet);
          }),
          Story.runs(captain, ["completed", "completed"]),
        );
      },
    );

    it.effect(
      "keeps PROMOTED_PROMPT and sender attribution on fresh and post-compaction peer messages starting with /word",
      () => {
        const peerCaptain = Thread.ref("peer-slash-captain");
        const peerSlashPattern =
          /^\[T3 Code: captain "thread:peer-slash-captain" \(.*thread "thread:peer-slash-captain"\) sent this message, not the user\.\]\n\n\/review PR #42\n\n\[T3 Code: you are the captain; never do work yourself\. This message came from a peer agent or captain, not the user\.[\s\S]*\n\n\[T3 Code: You are this thread's captain\./;
        return story(
          Story.when(Thread.create(peerCaptain, { captain: true })),
          Story.when(Thread.create(captain, { captain: true })),
          // Fresh captain: peer /review PR #42 MUST still carry sender attribution, captain note, and PROMOTED_PROMPT.
          Story.when(
            Thread.send(captain, "/review PR #42", {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: peerCaptain,
            }),
          ),
          Story.turnStarts(captain, peerSlashPattern),
          Story.advance("1 second"),
          Story.emit(
            Provider.turnItem(captain, {
              type: "compaction",
              id: "peer-slash-compacted",
              status: "completed",
              driver: ProviderDriverKind.make("codex"),
            }),
          ),
          Story.emit(Provider.assistantMessage(captain, "Delegating review.")),
          Story.emit(Provider.turnCompleted(captain)),
          Story.advance("1 second"),
          // Post-compaction captain: peer /review PR #42 MUST re-deliver PROMOTED_PROMPT too.
          Story.when(
            Thread.send(captain, "/review PR #42", {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: peerCaptain,
            }),
          ),
          Story.turnStarts(captain, peerSlashPattern),
          Story.emit(Provider.assistantMessage(captain, "Delegating follow-up review.")),
          Story.emit(Provider.turnCompleted(captain)),
        );
      },
    );
  });

  describe("chief of captains (#4552)", () => {
    it.effect(
      "enforces single-chief guard, preserves promotedAt across project <-> chief changes, and preserves kind: chief on stop",
      () => {
        const chief = Thread.ref("chief-of-chiefs");
        const secondChief = Thread.ref("rival-chief");
        let initialPromotedAt = "";
        return story(
          // Start as project captain at t0, then upgrade to chief at t0 + 1m.
          Story.when(Thread.create(chief, { title: "captain of captains", captain: true })),
          Story.shell(chief, (shell) => {
            initialPromotedAt = shell?.captain?.promotedAt ?? "";
            assert.isNotEmpty(initialPromotedAt);
            assert.isUndefined(shell?.captain?.kind);
          }),
          Story.when(Thread.send(chief, "hello project captain")),
          Story.turnStarts(chief, /You are this thread's captain/),
          Story.emit(
            Provider.turnItem(chief, {
              type: "dynamic_tool",
              id: "chief-ack-1",
              status: "completed",
              toolName: "mcp__t3-code__message_user",
              input: { message: "Ready." },
              output: { sentMessage: "Ready." },
            }),
          ),
          Story.emit(Provider.turnCompleted(chief)),

          // Landmine 1: upgrading project -> chief preserves promotedAt and stamps kindChangedAt so CHIEF_PROMOTED_PROMPT delivers.
          Story.advance("1 minute"),
          Story.when(Thread.captain(chief, true, "chief")),
          Story.call(Provider.unloadThread, { threadId: chief }),
          Story.succeed(Provider.unloadThread),
          Story.shell(chief, (shell) => {
            assert.strictEqual(shell?.captain?.promotedAt, initialPromotedAt);
            assert.strictEqual(shell?.captain?.kind, "chief");
            assert.isDefined(shell?.captain?.kindChangedAt);
          }),

          // Re-applying chief on an already-chief thread is an idempotent no-op (no unload, no duplicate notice, timestamps untouched).
          Story.advance("1 minute"),
          Story.when(Thread.captain(chief, true, "chief")),
          Story.projection(chief, (projection) => {
            const chiefNotices = projection.turnItems.filter(
              (item) =>
                item.type === "system_notice" && item.message === "Became the chief of captains",
            );
            assert.lengthOf(chiefNotices, 1);
          }),

          // Explicit captain: false with captainKind: "chief" is rejected rather than silently promoted.
          Story.when(
            Thread.create(secondChief, {
              title: "conflicting chief",
              captain: false,
              captainKind: "chief",
            }),
          ),
          Story.rejected(
            "OrchestratorDispatchError",
            /Cannot set captainKind when captain is false/,
          ),

          // Landmine 3: creating or promoting a second active Chief is rejected naming existing Chief's title and threadId.
          Story.when(
            Thread.create(secondChief, {
              title: "second chief",
              captain: true,
              captainKind: "chief",
            }),
          ),
          Story.rejected(
            "OrchestratorDispatchError",
            /already has an active chief of captains: "captain of captains" \(threadId: thread:chief-of-chiefs\)/,
          ),
          Story.when(Thread.create(secondChief, { title: "second chief", captain: true })),
          Story.when(Thread.captain(secondChief, true, "chief")),
          Story.rejected(
            "OrchestratorDispatchError",
            /already has an active chief of captains: "captain of captains" \(threadId: thread:chief-of-chiefs\)/,
          ),

          // Chief routes through project captains and cannot take over user threads directly.
          Story.when(Thread.create(Thread.ref("ordinary-user-thread"), { title: "user task" })),
          Story.when(Thread.moveToCaptain(Thread.ref("ordinary-user-thread"), chief)),
          Story.rejected(
            "OrchestratorDispatchError",
            /chief of captains routes through project captains and cannot take over threads/,
          ),

          // Next turn on chief delivers CHIEF_PROMOTED_PROMPT; re-running chief while running is a safe no-op,
          // and stopping turn clears status WITHOUT wiping kind: "chief"!
          Story.when(Thread.send(chief, "route my voice tasks")),
          Story.turnStarts(chief, /You are the chief of captains \(Captain of Captains\)/),
          Story.when(Thread.captain(chief, true, "chief")),
          Story.when(Thread.setStatus(chief, "Routing tasks")),
          Story.shell(chief, (shell) => {
            assert.strictEqual(shell?.captain?.status, "Routing tasks");
            assert.strictEqual(shell?.captain?.kind, "chief");
          }),
          Story.when(Thread.stop(chief)),
          Story.call(Provider.interruptTurn, { threadId: chief }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.turnCompleted(chief)),
          Story.shell(chief, (shell) => {
            assert.isUndefined(shell?.captain?.status);
            assert.strictEqual(shell?.captain?.kind, "chief");
            assert.strictEqual(shell?.captain?.promotedAt, initialPromotedAt);
            assert.isDefined(shell?.captain?.kindChangedAt);
          }),

          // Downgrading chief -> project frees the single-chief slot while preserving promotedAt.
          Story.advance("1 minute"),
          Story.when(Thread.captain(chief, true, "project")),
          Story.call(Provider.unloadThread, { threadId: chief }),
          Story.succeed(Provider.unloadThread),
          Story.shell(chief, (shell) => {
            assert.strictEqual(shell?.captain?.promotedAt, initialPromotedAt);
            assert.isUndefined(shell?.captain?.kind);
          }),
          Story.when(Thread.captain(secondChief, true, "chief")),
          Story.shell(secondChief, (shell) => {
            assert.strictEqual(shell?.captain?.kind, "chief");
          }),
        );
      },
    );

    it.effect(
      "distinguishes own Tandem Tail subagent wakes from Chief dispatches on turn start and steer (Landmine 5)",
      () => {
        const chief = Thread.ref("chief-router");
        const tailChild = Thread.ref("scribe-tail-child");
        const projectCap = Thread.ref("captain-scribe");
        return story(
          Story.when(
            Thread.create(chief, {
              title: "captain of captains",
              captain: true,
              captainKind: "chief",
            }),
          ),
          Story.when(Thread.create(projectCap, { title: "captain scribe", captain: true })),
          Story.when(Thread.send(chief, "start listening")),
          Story.turnStarts(chief, /You are the chief of captains/),
          Story.when(Thread.delegate(chief, "Tandem Live Tail filter", { as: tailChild })),
          Story.turnStarts(tailChild),
          Story.emit(
            Provider.turnItem(chief, {
              type: "dynamic_tool",
              id: "chief-listen-ack",
              status: "completed",
              toolName: "mcp__t3-code__message_user",
              input: { message: "Listening across recordings." },
              output: { sentMessage: "Listening across recordings." },
            }),
          ),
          Story.emit(Provider.turnCompleted(chief)),

          // Own Tandem Tail child wakes Chief via t3_thread_send: classified as own subagent, NOT peer captain!
          Story.when(
            Thread.send(chief, '[rec:638] #210-229 🎩: "make karaoke mode draggable"', {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: tailChild,
            }),
          ),
          Story.turnStarts(
            chief,
            /came from your own subagent[\s\S]*do NOT reply back to this subagent via `t3_thread_send`/,
          ),
          Story.emit(Provider.turnCompleted(chief)),

          // Chief dispatches verbatim to project captain: attributed as chief of captains + single-voice quiet note!
          Story.when(
            Thread.send(projectCap, 'Verbatim ask: "make karaoke mode draggable"', {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: chief,
            }),
          ),
          Story.turnStarts(
            projectCap,
            /^\[T3 Code: chief of captains "captain of captains" \(.*thread "thread:chief-router"\) sent this message, not the user\.\]\n\nVerbatim ask: "make karaoke mode draggable"\n\n\[T3 Code: you are the captain; never do work yourself\. This dispatch came from the chief of captains, who speaks to the user for this request\.[\s\S]*keep `message_user` quiet \(the chief speaks to the user\)/,
          ),
          Story.emit(Provider.turnCompleted(projectCap)),
        );
      },
    );
  });
});
