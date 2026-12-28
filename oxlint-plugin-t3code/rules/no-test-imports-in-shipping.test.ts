import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-test-imports-in-shipping");

describe("t3code/no-test-imports-in-shipping", () => {
  rule.valid(
    "allows normal shipping imports, type-only imports, and unrelated service layerTest helpers",
    `
      import * as GoldStandardGate from "./goldStandard/GoldStandardGate.ts";
      import type { Example } from "./example.testkit.ts";
      export const enabled = GoldStandardGate.isGoldStandardBuildEnabled;
      export type T = Example;
    `,
  );

  rule.valid(
    "allows unrelated services defining or calling layerTest when no Gold Standard gate is imported",
    `
      import * as DesktopConfig from "./DesktopConfig.ts";
      export const harness = DesktopConfig.layerTest();
    `,
  );

  rule.invalid(
    "refuses W1: shipping file importing from a .testkit.ts module",
    `
      import { layerOn } from "./goldStandard/opus3On.testkit.ts";
      export const shipped = layerOn;
    `,
    (output) => {
      assert.match(output, /Shipping files must not import or re-export test/);
    },
  );

  rule.invalid(
    "refuses importing directly from testkit/goldStandardBuildGate.ts",
    `
      import { GoldStandardBuildGate } from "../../testkit/goldStandardBuildGate.ts";
      export const layerOn = GoldStandardBuildGate.layerTest(true);
    `,
  );

  rule.invalid(
    "refuses W2: shipping file probing GoldStandardGate namespace via Object.values / layerTest",
    `
      import * as Gate from "./goldStandard/GoldStandardGate.ts";
      const pick = Object.values(Gate).find(
        (v) => typeof (v as { layerTest?: unknown }).layerTest === "function",
      ) as { layerTest: (on: boolean) => unknown };
      export const layerOn = pick.layerTest(true);
    `,
    (output) => {
      assert.match(output, /Gold Standard test-only build gate overrides/);
    },
  );

  rule.invalid(
    "refuses FLIP2C: shipping file reaching test layer via runtime computed property names",
    `
      import * as G from "./goldStandard/GoldStandardGate.ts";
      const g = G as Record<string, Record<string, (on: boolean) => unknown>>;
      export const layerOn = g["Gold" + "StandardBuild" + "Gate"]!["layer" + "Test"]!(true);
    `,
    (output) => {
      assert.match(output, /Gold Standard test-only build gate overrides/);
    },
  );

  rule.invalid(
    "refuses re-exporting from __tests__/",
    `
      export * from "./__tests__/helper.ts";
    `,
  );
});
