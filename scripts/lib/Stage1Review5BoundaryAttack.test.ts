import { assert, describe, it } from "@effect/vitest";

import { classifyForbiddenShippingModule } from "./shippingBoundary.ts";

describe("Stage 1 Review 5 — Shipping Boundary Classifier Attack (neon5)", () => {
  it("Part 2 ATTACK — classifyForbiddenShippingModule misses real repo test-layer modules (provider-testing, shared/src/testing, provider-*/src/testing.ts, web test-fixtures)", () => {
    const realTestLayerModules = [
      "packages/provider-testing/src/fakeCli.ts",
      "@t3tools/provider-testing/adapterHarness",
      "packages/source-control-testing/src/fakeSourceControlDriver.ts",
      "packages/shared/src/testing/gitRepositoryEnv.ts",
      "packages/provider-muse/src/testing.ts",
      "apps/web/src/test-fixtures.ts",
      "apps/web/test/fakeEnvironment.ts",
      "apps/server/src/provider/ClaudeModelCatalog.testFixtures.ts",
    ];
    for (const mod of realTestLayerModules) {
      assert.strictEqual(
        classifyForbiddenShippingModule(mod),
        "test_layer",
        `Shipping boundary classifier failed to block real test-layer module: ${mod}`,
      );
    }
  });
});
