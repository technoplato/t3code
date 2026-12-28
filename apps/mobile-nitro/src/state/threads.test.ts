import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { runAtomCommand, showAlert } = vi.hoisted(() => ({
  runAtomCommand: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  showAlert: vi.fn(async () => undefined),
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand,
}));
vi.mock("@t3tools/client-runtime/state/threads", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    createEnvironmentThreadStateAtoms: () => ({
      stateAtom: () => Atom.make({ _tag: "Initial", waiting: true }),
    }),
    createEnvironmentThreadDetailAtoms: () => ({
      threadAtom: () =>
        Atom.make({
          projection: {
            thread: {
              id: "thread-1",
              projectId: "project-1",
              modelSelection: { instanceId: "codex", model: "gpt-5" },
              runtimeMode: "full-access" as const,
              interactionMode: "gold-standard" as const,
            },
            runs: [],
          },
        }),
      pendingRequestsAtom: () => Atom.make([]),
    }),
    createThreadFamilyAtoms: () => ({
      snapshotAtom: () => Atom.make(null),
      familyAtom: () => Atom.make(null),
    }),
    createThreadEnvironmentAtoms: () => ({
      snapshotAtom: () => Atom.make(null),
      rowActionsAtom: () => Atom.make(null),
      startTurn: "startTurn",
      setModelSelection: "setModelSelection",
      visit: "visit",
      saveLatestPage: "saveLatestPage",
    }),
    createEnvironmentThreadShellAtoms: () => ({
      threadShellAtom: () => Atom.make(null),
      quietThreadShellsAtom: Atom.make([]),
      navigationThreadShellsAtom: Atom.make([]),
      liveNavigationThreadShellsAtom: Atom.make([]),
      childThreadInputsAtom: Atom.make([]),
    }),
    createOlderSettledThreadAtoms: () => ({
      olderSettledAtom: () => Atom.make([]),
    }),
    startIdleThreadPageSaver: () => () => {},
    resolveListedAncestorThreadRef: (ref: unknown) => ref,
    unloadedOlderSettledCount: () => 0,
  };
});
vi.mock("@t3tools/client-runtime/state/projects", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    createEnvironmentProjectAtoms: () => ({
      projectAtom: () => Atom.make(null),
    }),
  };
});
vi.mock("@t3tools/client-runtime/state/shell", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    createSteadyShellAtoms: () => ({
      snapshotAtom: () => Atom.make(null),
      holdingAtom: Atom.make(false),
      staleRowEnvironmentIdsAtom: Atom.make([]),
      syncingEnvironmentIdsAtom: Atom.make([]),
      unconfirmedAtom: Atom.make(false),
      holdingEnvironmentIdsAtom: Atom.make([]),
      latestRequestsAtom: Atom.make(0),
    }),
  };
});
vi.mock("@t3tools/client-runtime/state/thread-requests", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    createChildThreadApprovalsAtom: () => Atom.make([]),
  };
});
vi.mock("../connection/runtime.ts", () => ({ connectionAtomRuntime: {} }));
vi.mock("../connection/appStateWakeups.ts", () => ({
  createForegroundReturnTracker: () => () => false,
}));
vi.mock("../platform/deviceSignals.ts", () => ({
  currentAppState: () => "active",
  onAppStateChange: () => () => {},
}));
vi.mock("../platform/native.ts", () => ({
  randomUUID: () => "msg-1",
}));
vi.mock("../ui/uikit.ts", () => ({ showAlert }));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("./environments.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make(null),
      stateAtom: Atom.make(null),
    },
    environmentPresentations: {
      connectionPhaseAtom: () => Atom.make("connected"),
    },
    environmentShell: {
      stateAtom: () => Atom.make(null),
      stateValueAtom: () => Atom.make(null),
      commandHistoryAtom: () => Atom.make(null),
    },
  };
});
vi.mock("./preferences.ts", () => ({
  readPreferences: () => ({ followUpBehavior: "queue" as const }),
}));
vi.mock("./server.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    serverEnvironment: {
      configValueAtom: () => Atom.make(null),
      settingsValueAtom: () => Atom.make({ goldStandardEnabled: false }),
      threadGroupsEnabledAtom: () => Atom.make(false),
    },
  };
});

import { sendMessage, setComposerInteractionMode } from "./threads.ts";

beforeEach(() => {
  runAtomCommand.mockClear();
  showAlert.mockClear();
});

it("keeps /gold as a plain default-mode send when goldStandardEnabled is off", async () => {
  const ref = {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
  };
  setComposerInteractionMode(ref, "gold-standard");

  await sendMessage({ ...ref, text: "/gold" });

  expect(showAlert).not.toHaveBeenCalled();
  expect(runAtomCommand).toHaveBeenCalledWith(
    expect.anything(),
    "startTurn",
    expect.objectContaining({
      environmentId: ref.environmentId,
      input: expect.objectContaining({
        threadId: ref.threadId,
        interactionMode: "default",
        message: expect.objectContaining({ text: "/gold" }),
      }),
    }),
  );
});
