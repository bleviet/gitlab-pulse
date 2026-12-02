/**
 * `RuleFileStore` on Node's `fs/promises`, for the server, the CLI, and the
 * VS Code extension host. Entry point `@insights-for-gitlab/core/fs/node`.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { RuleFileStore } from "../adapters.js";

const HISTORY_DIR = ".history";
const STAMP = String.raw`\d{8}T\d{12}Z`;

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR";
}

export class NodeRuleFileStore implements RuleFileStore {
  private readonly root: string;

  /** @param rootDir Directory holding the rule files; created on first write. */
  constructor(rootDir: string) {
    this.root = resolve(rootDir);
  }

  async read(name: string): Promise<string | null> {
    try {
      return await readFile(this.pathOf(name), "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** Writes to a unique `<file>.<uuid>.tmp` and renames it into place (architecture rule 6). */
  async write(name: string, content: string): Promise<void> {
    const target = this.pathOf(name);
    const tmp = `${target}.${randomUUID()}.tmp`;
    await mkdir(dirname(target), { recursive: true });
    try {
      await writeFile(tmp, content, "utf8");
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  }

  async list(): Promise<string[]> {
    return (await this.entries(this.root))
      .filter((file) => file.endsWith(".yaml"))
      .sort();
  }

  async delete(name: string): Promise<void> {
    await rm(this.pathOf(name), { force: true });
  }

  async history(name: string): Promise<string[]> {
    const stem = name.endsWith(".yaml") ? name.slice(0, -".yaml".length) : name;
    const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^${escaped}-${STAMP}\\.yaml$`);
    return (await this.entries(resolve(this.root, HISTORY_DIR)))
      .filter((file) => pattern.test(file))
      .sort()
      .reverse()
      .map((file) => `${HISTORY_DIR}/${file}`);
  }

  /** Path relative to the working directory when inside it, else absolute. */
  displayPath(name: string): string {
    const shown = relative(process.cwd(), this.pathOf(name));
    const inside = shown !== "" && !shown.startsWith("..") && !isAbsolute(shown);
    return (inside ? shown : this.pathOf(name)).split(sep).join("/");
  }

  private pathOf(name: string): string {
    const target = resolve(this.root, name);
    const inside = relative(this.root, target);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
      throw new Error(`Rule file name escapes the rules directory: ${name}`);
    }
    return target;
  }

  /** Names of the regular files (symlinks to them included) directly inside `dir`; empty when it is missing. */
  private async entries(dir: string): Promise<string[]> {
    try {
      const found = await readdir(dir, { withFileTypes: true });
      const regular = await Promise.all(
        found.map(async (entry) => {
          if (entry.isFile()) return true;
          if (!entry.isSymbolicLink()) return false;
          try {
            return (await stat(join(dir, entry.name))).isFile();
          } catch {
            return false;
          }
        }),
      );
      return found.filter((_, index) => regular[index]).map((entry) => entry.name);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }
}
