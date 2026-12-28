import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

import { createInteractionModeOnTestPlugin } from "../../scripts/lib/interactionModeTestOptIn.ts";

const sharedSetupFiles = [
  "../shared/src/testing/i18n.ts",
  "../shared/src/testing/longTempDir.ts",
  "../shared/src/testing/providerEnv.ts",
  "../shared/src/testing/gitEnv.ts",
];

export default defineConfig({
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
    setupFiles: sharedSetupFiles,
    projects: [
      {
        extends: true,
        test: {
          name: "@t3tools/client-runtime",
          include: ["src/**/*.test.ts", "stories/**/*.story.ts", "benchmarks/**/*.test.ts"],
          exclude: ["src/**/*.on.test.ts"],
          setupFiles: sharedSetupFiles,
        },
      },
      {
        extends: true,
        plugins: [createInteractionModeOnTestPlugin()],
        test: {
          name: "@t3tools/client-runtime-on-side",
          include: ["src/**/*.on.test.ts"],
          setupFiles: sharedSetupFiles,
        },
      },
    ],
  },
});
