import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import { __setClientSettingsForTests, getClientSettings } from "./hooks/useSettings";
import { setGlobalThinkingVisibility, useThreadThinkingStore } from "./threadThinkingStore";

const threadA = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-a"),
};
const threadB = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-b"),
};

beforeEach(() => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  useThreadThinkingStore.setState({
    overrideByThreadKey: {},
    disclosureEpochByThreadKey: {},
    globalDisclosureEpoch: 0,
  });
});

describe("threadThinkingStore", () => {
  it("stores explicit per-thread ThinkingVisibility overrides and drops redundant ones", () => {
    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadA, "expanded", "collapsed");
    expect(useThreadThinkingStore.getState().overrideByThreadKey).toEqual({
      "env-1:thread-a": "expanded",
    });
    expect(useThreadThinkingStore.getState().disclosureEpochByThreadKey["env-1:thread-a"]).toBe(1);

    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadA, "hidden", "collapsed");
    expect(useThreadThinkingStore.getState().overrideByThreadKey).toEqual({
      "env-1:thread-a": "hidden",
    });
    expect(useThreadThinkingStore.getState().disclosureEpochByThreadKey["env-1:thread-a"]).toBe(2);

    // Setting back to match global clears the stored override instead of keeping a redundant value.
    useThreadThinkingStore
      .getState()
      .setThreadThinkingVisibility(threadA, "collapsed", "collapsed");
    expect(useThreadThinkingStore.getState().overrideByThreadKey).toEqual({});
    expect(useThreadThinkingStore.getState().disclosureEpochByThreadKey["env-1:thread-a"]).toBe(3);
  });

  it("clears the active thread override when changing the global default from a thread", () => {
    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadA, "expanded", "collapsed");
    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadB, "hidden", "collapsed");

    setGlobalThinkingVisibility("expanded", threadA);
    expect(getClientSettings().thinkingVisibility).toBe("expanded");
    expect(getClientSettings().expandThinkingByDefault).toBe(true);
    expect(useThreadThinkingStore.getState().overrideByThreadKey["env-1:thread-a"]).toBeUndefined();
    expect(useThreadThinkingStore.getState().overrideByThreadKey["env-1:thread-b"]).toBe("hidden");
    expect(useThreadThinkingStore.getState().globalDisclosureEpoch).toBe(1);

    setGlobalThinkingVisibility("hidden", threadA);
    expect(getClientSettings().thinkingVisibility).toBe("hidden");
    expect(getClientSettings().expandThinkingByDefault).toBe(false);
    expect(useThreadThinkingStore.getState().overrideByThreadKey["env-1:thread-a"]).toBeUndefined();
    expect(useThreadThinkingStore.getState().globalDisclosureEpoch).toBe(2);
  });

  it("resets and removes per-thread thinking state cleanly", () => {
    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadA, "collapsed", "expanded");
    useThreadThinkingStore.getState().resetThreadThinkingVisibility(threadA);
    expect(useThreadThinkingStore.getState().overrideByThreadKey).toEqual({});
    expect(useThreadThinkingStore.getState().disclosureEpochByThreadKey["env-1:thread-a"]).toBe(2);

    useThreadThinkingStore.getState().setThreadThinkingVisibility(threadA, "hidden", "expanded");
    useThreadThinkingStore.getState().removeThread(threadA);
    expect(useThreadThinkingStore.getState().overrideByThreadKey).toEqual({});
    expect(useThreadThinkingStore.getState().disclosureEpochByThreadKey).toEqual({});
  });
});
