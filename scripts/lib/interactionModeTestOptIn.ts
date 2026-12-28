// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest resolveId runs synchronously outside Effect.
import * as NodePath from "node:path";

/**
 * Single shared opt-in for running on-side / Stage 2 tests in Vitest (Condition 1 & Condition 8).
 * Never imported by any production build config or default (off-side) test project.
 */
export const ON_SIDE_TEST_GLOBS = [
  "**/*.on.test.{ts,tsx}",
  "**/goldStandard.test.ts",
  "**/GoldStandardService.test.ts",
  "**/GoldStandardRunner.test.ts",
  "**/GoldStandardPass3Exploits.test.ts",
] as const;

const OFF_SUFFIX_PATTERN = /\.off(\.[cm]?[jt]sx?)?$/u;

export function createInteractionModeOnTestPlugin() {
  return {
    name: "t3code:vitest-interaction-mode-on-opt-in",
    enforce: "pre" as const,
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !OFF_SUFFIX_PATTERN.test(source)) return null;
      const swapped = source.replace(
        OFF_SUFFIX_PATTERN,
        (_match, ext?: string) => `.on${ext ?? ""}`,
      );
      if (swapped.startsWith(".")) {
        return NodePath.resolve(NodePath.dirname(importer), swapped);
      }
      return swapped;
    },
  };
}
