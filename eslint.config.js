import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";

/**
 * Architecture boundaries (see docs/ARCHITECTURE.md).
 *
 * Dependencies point inward: adapters → core → foundation. Each entry below
 * lists the source directories a layer must NOT import from. A rule on a
 * directory replaces the general one, so each lists its full set.
 */
const ADAPTERS = "adapters";
const COMPOSITION_ROOT = "factory";
const CORE = [
  "aggregator",
  "services",
  "cache",
  "config",
  "health",
  "rate-limiting",
  "repositories",
  "providers",
];

/** Build a `no-restricted-imports` rule forbidding the given src directories. */
function forbid(directories, reason) {
  return [
    "error",
    {
      patterns: [
        {
          group: directories.map((dir) =>
            dir === COMPOSITION_ROOT ? `**/${dir}.js` : `**/${dir}/**`,
          ),
          message: reason,
        },
      ],
    },
  ];
}

const TESTS = ["src/**/*.test.ts", "src/**/__tests__/**"];

export default [
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", "docs/api/**"],
  },
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules: {
      // Core constraint: no `any`, ever.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-console": "error",
      // Keep files focused.
      "max-lines": [
        "error",
        { max: 300, skipBlankLines: true, skipComments: true },
      ],
      // The core depends on ports, never on the adapters behind them, and
      // nothing reaches back into the composition root.
      "no-restricted-imports": forbid(
        [ADAPTERS, COMPOSITION_ROOT],
        "Core modules depend on ports, not adapters or the composition root. Wire adapters in src/factory.ts.",
      ),
    },
  },
  {
    // Foundation: contracts and primitives with no knowledge of the core.
    files: [
      "src/ports/**",
      "src/types/**",
      "src/errors/**",
      "src/logging/**",
      "src/http/**",
      "src/resilience/**",
      "src/utils/**",
      "src/symbols/**",
    ],
    rules: {
      "no-restricted-imports": forbid(
        [ADAPTERS, COMPOSITION_ROOT, ...CORE],
        "Foundation modules (ports, types, errors, logging, http, resilience, utils, symbols) must not depend on the core or adapters.",
      ),
    },
  },
  {
    // Providers implement the provider contract; they know nothing of how
    // they are selected, cached, or rate limited.
    files: ["src/providers/**"],
    rules: {
      "no-restricted-imports": forbid(
        [ADAPTERS, COMPOSITION_ROOT, ...CORE.filter((d) => d !== "providers")],
        "Providers depend only on the provider contract and foundation modules.",
      ),
    },
  },
  {
    // Adapters implement ports. They may read the provider catalog (for
    // credential defaults) but not the rest of the core. `cache` is left out
    // because `adapters/cache/` shares its name with the core directory and a
    // path pattern cannot tell the two apart.
    files: ["src/adapters/**"],
    rules: {
      "no-restricted-imports": forbid(
        [
          COMPOSITION_ROOT,
          ...CORE.filter((d) => d !== "providers" && d !== "cache"),
        ],
        "Adapters implement ports; they must not depend on the aggregation core.",
      ),
    },
  },
  {
    // The composition root and public entry point wire everything together.
    files: ["src/factory.ts", "src/index.ts"],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  {
    // Tests may reach across layers, and are exempt from the line cap.
    files: TESTS,
    rules: {
      "max-lines": "off",
      "no-restricted-imports": "off",
    },
  },
];
