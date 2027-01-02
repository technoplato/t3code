import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { expect, it, vi } from "vite-plus/test";

import { playableReadAloudSettings } from "./readAloud.ts";
import {
  createReadAloudSettingsSync,
  type ReadAloudCopy,
  type ReadAloudSyncTarget,
} from "./readAloudSync.ts";

const host = EnvironmentId.make("host");

function device(options: { readonly saved?: ReadAloudCopy } = {}) {
  let local: ReadAloudCopy | null = options.saved ?? { settings: null, updatedAt: 0 };
  let targets: ReadonlyArray<ReadAloudSyncTarget> = [];
  const listeners = new Set<() => void>();
  const pendingLocal: Array<() => void> = [];
  const writeTarget = vi.fn(async (_id: EnvironmentId, _copy: ReadAloudCopy) => true);
  const onOff = vi.fn();
  const sync = createReadAloudSettingsSync({
    readLocal: () => local,
    writeLocal: (copy) =>
      new Promise<void>((resolve) => {
        pendingLocal.push(() => {
          local = copy;
          resolve();
        });
      }),
    readTargets: () => targets,
    writeTarget,
    onOff,
    changes: [
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    ],
  });
  return {
    sync,
    writeTarget,
    onOff,
    saved: () => local,
    flush: async () => {
      for (const write of pendingLocal.splice(0)) write();
      await Promise.all(writeTarget.mock.results.map((result) => result.value));
      await Promise.resolve();
    },
    connect: (target: Partial<ReadAloudSyncTarget>) => {
      targets = [
        {
          environmentId: host,
          generation: 1,
          canWrite: true,
          settings: null,
          updatedAt: 0,
          ...target,
        },
      ];
      for (const listener of listeners) listener();
    },
  };
}

it("keeps both of two quick saves", async () => {
  const phone = device();
  phone.sync.save({ speed: 1.5 });
  phone.sync.save({ autoReadReplies: true });
  await phone.flush();
  expect(phone.saved()?.settings).toMatchObject({ speed: 1.5, autoReadReplies: true });
});

it("sends a choice again after a failed write and after a reconnect, and not otherwise", async () => {
  const phone = device();
  phone.sync.start();
  phone.writeTarget.mockResolvedValueOnce(false);
  phone.connect({});
  phone.sync.save({ speed: 2 });
  await phone.flush();
  expect(phone.writeTarget).toHaveBeenCalledTimes(1);
  phone.connect({});
  await phone.flush();
  expect(phone.writeTarget).toHaveBeenCalledTimes(2);
  phone.connect({});
  expect(phone.writeTarget).toHaveBeenCalledTimes(2);
  phone.connect({ generation: 2 });
  expect(phone.writeTarget).toHaveBeenCalledTimes(3);
});

it("stops what is playing when another device turns read aloud off", () => {
  const on = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
  const phone = device({ saved: { settings: on, updatedAt: 1 } });
  phone.sync.start();
  expect(phone.onOff).not.toHaveBeenCalled();
  phone.connect({ settings: { ...on, provider: "off" }, updatedAt: 2 });
  expect(phone.onOff).toHaveBeenCalledTimes(1);
});

it("reads with the system voice while the chosen environment is away, without saving that", async () => {
  const chosen = {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "local" as const,
    environmentId: host,
    model: "kokoro",
    voice: "af_heart",
  };
  const phone = device({ saved: { settings: chosen, updatedAt: 5 } });
  phone.sync.start();
  const settings = phone.sync.enable();
  expect(playableReadAloudSettings(settings, () => false).provider).toBe("system");
  await phone.flush();
  expect(phone.saved()).toEqual({ settings: chosen, updatedAt: 5 });
  phone.connect({});
  expect(phone.writeTarget).toHaveBeenCalledWith(
    host,
    expect.objectContaining({ settings: chosen, updatedAt: 5 }),
  );
});
