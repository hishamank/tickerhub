import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/__tests__/**",
        "src/**/index.ts",
        // Declarations only: nothing to execute.
        "src/types/**",
        "src/ports/**",
      ],
      // Floor set just below current levels to catch regressions without
      // failing on minor variance. Raise as coverage improves.
      thresholds: {
        statements: 80,
        branches: 78,
        functions: 85,
        lines: 80,
      },
    },
  },
});
