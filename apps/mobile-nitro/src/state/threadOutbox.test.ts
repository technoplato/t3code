import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { runAtomCommand } = vi.hoisted(() => ({
  runAtomCommand: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock("@t3tools/client-runtime/state/runtime", async () => {
  const Effect = await import("effect/Effect");
  return {
    runAtomCommand,
    provideAtomRuntime: () => () => Effect.succeed(new Map([["env-1", "pairing-1"]])),
  };
});
vi.mock("../connection/runtime.ts", () => ({ connectionAtomRuntime: {} }));
vi.mock("../connection/storage.ts", async () => {
  const Effect = await import("effect/Effect");
  return {
    OutboxPairings: Effect.succeed(Effect.succeed(new Map([["env-1", "pairing-1"]]))),
  };
});
vi.mock("../connection/environmentOwnedData.ts", () => ({
  clearWhenEnvironmentRemoved: () => {},
}));
vi.mock("../platform/native.ts", () => ({
  t3Platform: () => ({
    readCacheFile: async () => undefined,
    writeCacheFile: async () => undefined,
    removeCacheFiles: async () => undefined,
  }),
}));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("../ui/uikit.ts", () => ({ alert: vi.fn() }));
vi.mock("./composerAttachments.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    unsentAttachmentsAtom: Atom.make([]).pipe(Atom.keepAlive),
    uploadAttachmentsForSend: async () => ({ _tag: "Uploaded" as const, references: [] }),
  };
});
vi.mock("./environments.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentShell: {
      statusAtom: () => Atom.make("live"),
    },
  };
});
vi.mock("./server.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentSession: {
      sessionStateAtom: () => Atom.make({}),
    },
    serverEnvironment: {
      settingsValueAtom: () => Atom.make({ goldStandardEnabled: false }),
    },
    sessionHasScope: () => true,
  };
});
vi.mock("./threadList.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    workspaceConnections: {
      environmentsAtom: Atom.make([{ environmentId: "env-1", connectionState: "connected" }]),
    },
  };
});
vi.mock("./threads.ts", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentThreadShells: {
      threadShellsAtom: Atom.make([]),
    },
    releaseSavedModelPick: vi.fn(),
    threadEnvironment: {
      startTurn: "startTurn",
    },
    undeliveredThreadKeysAtom: Atom.make<ReadonlySet<string>>(new Set()).pipe(Atom.keepAlive),
  };
});
vi.mock("./vcs.ts", () => ({
  gitEnvironment: {
    preparePullRequestThread: "preparePullRequestThread",
  },
}));

import { enqueueNewChat } from "./threadOutbox.ts";

beforeEach(() => {
  runAtomCommand.mockClear();
});

it("downgrades a queued gold-standard new chat to default on delivery while off", async () => {
  const environmentId = EnvironmentId.make("env-1");
  const outcome = await enqueueNewChat({
    environmentId,
    threadId: ThreadId.make("thread-outbox-1"),
    messageId: MessageId.make("msg-outbox-1"),
    commandId: CommandId.make("cmd-outbox-1"),
    text: "Ship it",
    attachments: [],
    title: "Ship it",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "gold-standard",
    projectId: ProjectId.make("project-1"),
    projectTitle: "Project",
    projectCwd: "/repo",
    workspaceMode: "local",
    branch: "main",
    startFromOrigin: false,
    createdAt: "2026-12-28T00:00:00.000Z",
  });

  expect(outcome).toEqual({ queued: false });
  await vi.waitFor(() => {
    expect(runAtomCommand).toHaveBeenCalled();
  });
  expect(runAtomCommand).toHaveBeenCalledWith(
    expect.anything(),
    "startTurn",
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({
        interactionMode: "default",
        bootstrap: expect.objectContaining({
          createThread: expect.objectContaining({
            interactionMode: "default",
          }),
        }),
      }),
    }),
    expect.anything(),
  );
});
