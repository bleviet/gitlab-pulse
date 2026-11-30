import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const core = (path: string): string =>
  fileURLToPath(new URL(`../../packages/core/src/${path}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [{ find: /^@gitlab-pulse\/core$/, replacement: core("index.ts") }],
  },
});
