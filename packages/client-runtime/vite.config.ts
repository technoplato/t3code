// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest config resolves local test-only gate redirect.
import * as NodePath from "node:path";
import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

const clientProdGatePath = NodePath.join(
  import.meta.dirname,
  "src/goldStandardClientBuildGate.prod.ts",
);
const clientTestGatePath = NodePath.join(
  import.meta.dirname,
  "testkit/goldStandardClientBuildGate.ts",
);

export default defineConfig({
  ...(process.env.VITEST === "true"
    ? {
        plugins: [
          {
            name: "t3code:vitest-gold-standard-client-gate",
            enforce: "pre",
            resolveId(source, importer) {
              if (!importer) return null;
              if (
                source.endsWith("goldStandardClientBuildGate.prod.ts") &&
                NodePath.resolve(NodePath.dirname(importer), source) === clientProdGatePath &&
                NodePath.basename(importer) === "interactionMode.ts"
              ) {
                return clientTestGatePath;
              }
              return null;
            },
          },
        ],
      }
    : {}),
  run: {
    tasks: {
      test: {
        command: "vp test run",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "stories/**/*.story.ts", "benchmarks/**/*.test.ts"],
    setupFiles: [
      "../shared/src/testing/i18n.ts",
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});
