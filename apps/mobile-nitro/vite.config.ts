import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

const clientTestGatePath = new URL(
  "../../packages/client-runtime/testkit/goldStandardClientBuildGate.ts",
  import.meta.url,
).pathname;

export default defineConfig({
  ...(process.env.VITEST === "true"
    ? {
        plugins: [
          {
            name: "t3code:vitest-nitro-gold-standard-client-gate",
            enforce: "pre" as const,
            resolveId(source: string, importer: string | undefined) {
              if (!importer) return null;
              if (
                source.endsWith("goldStandardClientBuildGate.prod.ts") &&
                importer
                  .replaceAll("\\", "/")
                  .endsWith("/packages/client-runtime/src/interactionMode.ts")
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
        },
      },
    },
  },
  test: {
    environment: "node",
    setupFiles: [
      "../../packages/shared/src/testing/i18n.ts",
      "../../packages/shared/src/testing/gitEnv.ts",
    ],
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
