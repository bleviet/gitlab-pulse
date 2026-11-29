import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const core = (path: string): string => here(`../../packages/core/src/${path}`);

export default defineConfig({
  // test-integration/ runs in a real VS Code, not under vitest.
  test: { include: ["tests/**/*.test.ts"] },
  resolve: {
    alias: [
      { find: "@gitlab-pulse/core/drivers/node-sqlite", replacement: core("drivers/nodeSqlite.ts") },
      { find: "@gitlab-pulse/core/fs/node", replacement: core("fs/nodeRuleFileStore.ts") },
      { find: /^@gitlab-pulse\/core$/, replacement: core("index.ts") },
      { find: /^vscode$/, replacement: here("tests/vscodeMock.ts") },
    ],
  },
});
