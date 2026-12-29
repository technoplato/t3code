import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import {
  buildDirectPushRegisterDeviceRequest,
  DIRECT_PUSH_PREFERENCES_VERSION,
  isThreadUnreadForBadge,
  resolveAppleDirectPushPlatform,
  shouldClearLocalThreadNotification,
} from "./directPush.logic";

const T0 = DateTime.makeUnsafe("2026-12-05T20:00:00.000Z");
const T1 = DateTime.makeUnsafe("2026-12-05T20:01:00.000Z");
const T2 = DateTime.makeUnsafe("2026-12-05T20:02:00.000Z");

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("proj-1"),
    title: "Test thread",
    providerInstanceId: "antigravity" as never,
    modelSelection: { instanceId: "antigravity" as never, model: "gemini-4-neon" as never },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: "run-1" as never,
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: T0,
    updatedAt: T1,
    latestRunRequestedAt: T0,
    latestRunStartedAt: T0,
    latestRunCompletedAt: T1,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

describe("directPush.logic", () => {
  it("tracks unread badge state and clears notifications once read, archived, settled, or restarted", () => {
    const unreadCompleted = shell({ lastVisitedAt: null });
    expect(isThreadUnreadForBadge(unreadCompleted)).toBe(true);
    expect(shouldClearLocalThreadNotification(unreadCompleted)).toBe(false);

    const readCompleted = shell({ lastVisitedAt: T2 });
    expect(isThreadUnreadForBadge(readCompleted)).toBe(false);
    expect(shouldClearLocalThreadNotification(readCompleted)).toBe(true);

    const archived = shell({ archivedAt: T2 });
    expect(isThreadUnreadForBadge(archived)).toBe(false);
    expect(shouldClearLocalThreadNotification(archived)).toBe(true);

    const restarted = shell({ status: "running", activeRunId: "run-2" as never });
    expect(isThreadUnreadForBadge(restarted)).toBe(false);
    expect(shouldClearLocalThreadNotification(restarted)).toBe(true);

    const waitingApproval = shell({
      status: "running",
      pendingRuntimeRequest: { id: "req-1" as never, kind: "command", createdAt: T1 },
    });
    expect(isThreadUnreadForBadge(waitingApproval)).toBe(true);
    expect(shouldClearLocalThreadNotification(waitingApproval)).toBe(false);
  });

  it("maps Apple hardware cleanly to ios, ipados, and visionos", () => {
    expect(resolveAppleDirectPushPlatform({ isVision: true, isPad: true })).toBe("visionos");
    expect(resolveAppleDirectPushPlatform({ isVision: false, isPad: true })).toBe("ipados");
    expect(resolveAppleDirectPushPlatform({ isVision: false, isPad: false })).toBe("ios");
  });

  it("derives direct-push alert preferences with preferencesVersion 2 from notificationsOnlyWhenNeeded (#3868)", () => {
    const base = {
      deviceId: "iphone-1",
      label: "Michael's iPhone",
      platform: "ios" as const,
      bundleId: "xyz.pisspoursoftware.harness.t3",
      apsEnvironment: "sandbox" as const,
      pushToken: "apns-token",
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      liveActivityPushToStartToken: null,
    };

    const onlyWhenNeeded = buildDirectPushRegisterDeviceRequest({
      ...base,
      notificationsOnlyWhenNeeded: true,
    });
    expect(onlyWhenNeeded.preferencesVersion).toBe(DIRECT_PUSH_PREFERENCES_VERSION);
    expect(onlyWhenNeeded.notifyOnCompletion).toBe(false);
    expect(onlyWhenNeeded.notifyOnApproval).toBe(true);
    expect(onlyWhenNeeded.notifyOnInput).toBe(true);
    expect(onlyWhenNeeded.notifyOnFailure).toBe(true);

    const allAlerts = buildDirectPushRegisterDeviceRequest({
      ...base,
      notificationsOnlyWhenNeeded: false,
    });
    expect(allAlerts.preferencesVersion).toBe(DIRECT_PUSH_PREFERENCES_VERSION);
    expect(allAlerts.notifyOnCompletion).toBe(true);
    expect(allAlerts.notifyOnApproval).toBe(true);
    expect(allAlerts.notifyOnInput).toBe(true);
    expect(allAlerts.notifyOnFailure).toBe(true);
  });
});
