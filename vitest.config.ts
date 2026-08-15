import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `npm run build` compiles src/ only, so dist/ holds no tests to rediscover.
    // Kept as a guard: building with the base tsconfig (which includes test/ for
    // typechecking) would otherwise make vitest run stale compiled copies too.
    exclude: ["node_modules/**", "dist/**"],

    // Vitest's 5s default is sized for unit tests. Most of this suite is
    // integration: 43 tests build real Git repositories, each spawning six to
    // ten `git` subprocesses. Locally those run 1.2-2.4s, so the default left
    // barely 2x headroom, and files run in parallel — including the
    // process-lifetime test, which deliberately orphans a long-lived process.
    // On a slower or loaded runner that margin disappears and tests fail on
    // time rather than on behaviour.
    //
    // This changes only how long we wait before declaring failure; no assertion
    // is relaxed. Nothing depends on this budget to detect a hang: the tests
    // that probe timeouts pass an explicit `timeoutMs` and assert on the
    // elapsed time themselves.
    testTimeout: 20_000,
  },
});
