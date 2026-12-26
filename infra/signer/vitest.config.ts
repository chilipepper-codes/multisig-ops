import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Pulumi's runtime holds one program at a time.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
