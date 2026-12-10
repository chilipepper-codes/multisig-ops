import { defineConfig } from "vitest/config";

// The capture of fixtures from the live chains (scripts/capture.ts), run by
// hand with `pnpm capture`. Not a test: it is the one place the network is
// reached, with the key from the environment.
export default defineConfig({
  test: {
    include: ["scripts/capture.ts"],
    testTimeout: 3_600_000,
    reporters: ["verbose"],
  },
});
