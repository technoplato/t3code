import { describe, expect, it } from "vite-plus/test";

import {
  __resetMobilePerfTelemetryForTests,
  getMobilePerfEvents,
  markMobileBootMilestone,
  markMobileThreadOpenIntent,
  markMobileThreadVisible,
  summarizeMobilePerfRecords,
} from "./perfTelemetry";

describe("mobile perfTelemetry", () => {
  it("records app boot and thread open/switch transitions with source attribution", () => {
    __resetMobilePerfTelemetryForTests();
    markMobileBootMilestone("startup-eval", { platform: "ios", isPad: false });
    markMobileBootMilestone("catalog-ready");
    markMobileBootMilestone("early-startup-done");
    markMobileBootMilestone("splash-hidden");

    markMobileThreadOpenIntent("env1:t1", "preopen");
    markMobileThreadVisible({ threadKey: "env1:t1", rowCount: 42 });

    markMobileThreadOpenIntent("env1:t2", "workspace-select");
    markMobileThreadVisible({ threadKey: "env1:t2", rowCount: 120 });

    const summary = summarizeMobilePerfRecords(getMobilePerfEvents());
    expect(summary["perf.mobile.app.open"]?.count).toBe(1);
    expect(summary["perf.mobile.thread.open:preopen"]?.count).toBe(1);
    expect(summary["perf.mobile.thread.switch:workspace-select"]?.count).toBe(1);
    __resetMobilePerfTelemetryForTests();
  });
});
