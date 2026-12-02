import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const core = (path: string): string =>
  fileURLToPath(new URL(`../../packages/core/src/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: "@insights-for-gitlab/core/drivers/node-sqlite", replacement: core("drivers/nodeSqlite.ts") },
      { find: "@insights-for-gitlab/core/fs/node", replacement: core("fs/nodeRuleFileStore.ts") },
      { find: /^@insights-for-gitlab\/core$/, replacement: core("index.ts") },
    ],
  },
});
