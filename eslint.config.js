// Flat config for `npm run lint`. TypeScript via typescript-eslint
// (recommended, no type-aware rules so `tsc --noEmit` stays the type gate),
// plus a hermetic guard: the offline ingest/watcher/seed path must never
// call the network directly. The only module allowed to touch the network
// is the live CoinGecko client, so bare `fetch(` is banned in the same
// file set guarded by tests/tooling/network-guard.test.ts.
import tseslint from "typescript-eslint";

// Mirror of the GUARDED list in tests/tooling/network-guard.test.ts.
const GUARDED = [
  "src/ingest/normalize.ts",
  "src/ingest/enumerate.ts",
  "src/ingest/prices.ts",
  "src/ingest/snapshot.ts",
  "src/ingest/history.ts",
  "src/ingest/recordings.ts",
  "src/watcher.ts",
  "src/cli.ts",
  "src/clients/fixture-transport.ts",
  "scripts/seed-fixture-db.ts",
  "scripts/catalog-fixtures.ts",
];

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      "data/**",
      "fixtures/recorded/**",
      "fixtures/scenarios/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // `_`-prefixed parameters are intentionally unused (callback shapes).
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      // Tests cast env handles and mock fetches; keep the ban in src/.
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: GUARDED,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: 'CallExpression[callee.name="fetch"]',
          message:
            "Bare fetch() is banned in the offline ingest path; network access lives only in src/clients/coingecko.ts and src/clients/solana.ts.",
        },
      ],
    },
  },
);
