import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-test-imports-in-shipping");

describe("t3code/no-test-imports-in-shipping", () => {
  rule.valid(
    "allows normal shipping imports, type-only imports, and seam off-side imports",
    `
      import { interactionModes } from "./interactionModes.off.ts";
      import type { Example } from "./example.testkit.ts";
      import type { OnSideType } from "./example.on.ts";
      export const offered = interactionModes.offered;
      export type T = Example | OnSideType;
    `,
  );

  rule.invalid(
    "refuses shipping file importing from a .testkit.ts module",
    `
      import { layerOn } from "./goldStandard/opus3On.testkit.ts";
      export const shipped = layerOn;
    `,
    (output) => {
      assert.match(output, /Shipping files must not import or re-export test/);
    },
  );

  rule.invalid(
    "refuses shipping file importing directly from testkit/",
    `
      import { TESTKIT_SHIPPING_PROBE } from "../../packages/contracts/testkit/shippingBoundaryProbe.ts";
      export const probe = TESTKIT_SHIPPING_PROBE;
    `,
    (output) => {
      assert.match(output, /Shipping files must not import or re-export test/);
    },
  );

  rule.invalid(
    "refuses shipping file importing an on-side (.on.ts) module",
    `
      import { interactionModes } from "./interactionModes.on.ts";
      export const offered = interactionModes.offered;
    `,
    (output) => {
      assert.match(output, /Shipping files must not import or re-export on-side/);
    },
  );

  rule.invalid(
    "refuses shipping file importing an extensionless .on module or dynamic import",
    `
      import { interactionModeUi } from "./interactionModeUi.on";
      export const loadOn = () => import("./interactionModes.on.ts");
      export const ui = interactionModeUi;
    `,
    (output) => {
      assert.match(output, /Shipping files must not import or re-export on-side/);
    },
  );

  rule.invalid(
    "refuses re-exporting from __tests__/ or .on.tsx",
    `
      export * from "./__tests__/helper.ts";
      export * from "./interactionModeUi.on.tsx";
    `,
  );
});
