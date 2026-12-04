import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Many tests start a real server, browserless sessions and HTTP calls. With every file at
    // once, a loaded machine needs more than the default 5 seconds for some of them (#99).
    testTimeout: 15_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/main.ts", "src/connect-account.ts", "src/testing/**"],
      thresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    },
  },
});
