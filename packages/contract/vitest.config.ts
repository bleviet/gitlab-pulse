import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const core = (path: string): string => fileURLToPath(new URL(`../core/src/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    // One copy of core: the transport conformance suite runs the server and the host handlers
    // from source, and `instanceof` checks on core's error classes must hold across them.
    alias: [
      { find: /^@insights-for-gitlab\/core\/drivers\/node-sqlite$/, replacement: core("drivers/nodeSqlite.ts") },
      { find: /^@insights-for-gitlab\/core\/fs\/node$/, replacement: core("fs/nodeRuleFileStore.ts") },
      { find: /^@insights-for-gitlab\/core$/, replacement: core("index.ts") },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
