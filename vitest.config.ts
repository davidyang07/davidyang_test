import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `tsc` emits compiled copies of test/ into dist/, which vitest would
    // otherwise run as well — doubling every test and running stale builds.
    exclude: ["node_modules/**", "dist/**"],
  },
});
