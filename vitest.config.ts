import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `npm run build` compiles src/ only, so dist/ holds no tests to rediscover.
    // Kept as a guard: building with the base tsconfig (which includes test/ for
    // typechecking) would otherwise make vitest run stale compiled copies too.
    exclude: ["node_modules/**", "dist/**"],
  },
});
