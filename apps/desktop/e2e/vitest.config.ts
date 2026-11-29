import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// The end-to-end test needs the built app, tauri-driver, a display and a Secret
// Service, so it is not part of `npm test`; `npm run test:e2e` runs it (in Docker).
export default defineConfig({
  test: {
    include: ["e2e/specs/**/*.e2e.ts"],
    root: fileURLToPath(new URL("..", import.meta.url)),
    testTimeout: 180_000,
    hookTimeout: 180_000,
    bail: 1,
    fileParallelism: false,
    pool: "forks",
  },
});
