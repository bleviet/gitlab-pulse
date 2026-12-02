import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadDotenv } from "../src/dotenv.js";
import { runCli as runDataCli } from "../src/tools/data.js";
import { defaultDataDir } from "../src/tools/paths.js";
import "../src/tools/quietWarnings.js";

describe("tool environment", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "insights-env-"));
    delete process.env.INSIGHTS_TEST_DOTENV;
  });
  afterEach(() => {
    delete process.env.DATA_DIR;
    delete process.env.INSIGHTS_TEST_DOTENV;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("DATA_DIR from a .env file reaches the tools", async () => {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, `DATA_DIR=${join(dir, "from-env")}\n`);
    delete process.env.DATA_DIR;
    loadDotenv(envFile);
    expect(defaultDataDir()).toBe(join(dir, "from-env"));

    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => void lines.push(parts.join(" ")));
    await runDataCli(["--action", "list"]);
    expect(lines.join("\n")).toContain(join(dir, "from-env", "insights.db"));
    expect(existsSync(join(dir, "from-env"))).toBe(false);
  });

  it("a .env file does not override the environment, and a missing one is ignored", () => {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "INSIGHTS_TEST_DOTENV=file\n");
    process.env.INSIGHTS_TEST_DOTENV = "env";
    loadDotenv(envFile);
    expect(process.env.INSIGHTS_TEST_DOTENV).toBe("env");
    expect(() => loadDotenv(join(dir, "missing.env"))).not.toThrow();
  });

  it("quietWarnings hides ExperimentalWarning only", async () => {
    const seen: string[] = [];
    const listener = (warning: Error): void => void seen.push(warning.name);
    process.on("warning", listener);
    try {
      process.emitWarning("sqlite", "ExperimentalWarning");
      process.emitWarning("other", "CustomWarning");
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("warning", listener);
    }
    expect(seen).toEqual(["CustomWarning"]);
  });
});
