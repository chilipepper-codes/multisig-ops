import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Hermetic: a test that tries to reach the network fails (test/setup.ts).
    setupFiles: ["test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // The process entry point only reads the environment and calls start();
      // start() itself is tested.
      exclude: ["src/main.ts"],
      thresholds: { statements: 90, branches: 90, functions: 90, lines: 90 },
      reporter: ["text", "text-summary"],
    },
  },
});
