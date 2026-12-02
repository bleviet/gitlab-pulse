import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

import { NodeRuleFileStore } from "../../../packages/core/src/fs/nodeRuleFileStore";
import { BASE_URL, MockGitLab, restIssue } from "../../../packages/core/tests/gitlab/mockGitLab";
import type { Invoke } from "../src/invoke";

export { BASE_URL, MockGitLab, restIssue };

export function tempDir(prefix: string): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), prefix));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export const TEMPLATE_RULE = `
project_ids: []
team: "default"
classification:
  priority:
    P1:
      labels: ["priority::1"]
`;

type Wire = string | number | null | { $blob: string } | { $int: string };

function decodeParam(value: unknown): SQLInputValue {
  if (typeof value === "object" && value !== null) {
    const tagged = value as { $blob?: string; $int?: string };
    if (tagged.$blob !== undefined) return new Uint8Array(Buffer.from(tagged.$blob, "base64"));
    if (tagged.$int !== undefined) return BigInt(tagged.$int);
  }
  return value as SQLInputValue;
}

function encodeValue(value: unknown): Wire {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : { $int: value.toString() };
  }
  if (value instanceof Uint8Array) return { $blob: Buffer.from(value).toString("base64") };
  return value as Wire;
}

/**
 * A stand-in for the Rust side: the same commands and wire format as
 * `src-tauri`, backed by `node:sqlite`, a temp directory, and in-memory maps.
 * Every command takes an event-loop turn first, like a real IPC round trip.
 * Rejections are strings, as Tauri delivers them.
 */
export class FakeRust {
  readonly calls: { command: string; args: Record<string, unknown> }[] = [];
  readonly secrets = new Map<string, string>();
  readonly trayTexts: string[] = [];
  readonly removedProfiles: string[] = [];
  readonly saved: { fileName: string; text: string }[] = [];
  profilesFile: string | null = null;
  saveResult = true;
  readonly dataDir: string;
  private readonly databases = new Map<number, DatabaseSync>();
  private nextHandle = 1;

  constructor(readonly root: string) {
    this.dataDir = join(root, "data");
    mkdirSync(join(root, "template"), { recursive: true });
    writeFileSync(join(root, "template", "default.yaml"), TEMPLATE_RULE);
  }

  readonly invoke: Invoke = async (command, args = {}) => {
    this.calls.push({ command, args });
    await new Promise((resolve) => setImmediate(resolve));
    try {
      return await this.handle(command, args);
    } catch (error) {
      throw error instanceof Error ? error.message : error;
    }
  };

  closeAll(): void {
    for (const db of this.databases.values()) db.close();
    this.databases.clear();
  }

  openDatabases(): number {
    return this.databases.size;
  }

  dbPath(profileId: string): string {
    return join(this.dataDir, "profiles", profileId, "insights.db");
  }

  rules(profileId: string): NodeRuleFileStore {
    return new NodeRuleFileStore(join(this.dataDir, "profiles", profileId, "rules"));
  }

  private db(handle: unknown): DatabaseSync {
    const db = this.databases.get(handle as number);
    if (db === undefined) throw "unknown database handle";
    return db;
  }

  private async handle(command: string, args: Record<string, unknown>): Promise<unknown> {
    const profileId = args.profileId as string;
    switch (command) {
      case "sql_open": {
        const path = this.dbPath(profileId);
        mkdirSync(join(path, ".."), { recursive: true });
        const db = new DatabaseSync(path);
        db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
        const handle = this.nextHandle++;
        this.databases.set(handle, db);
        return handle;
      }
      case "sql_exec":
        this.db(args.handle).exec(args.sql as string);
        return null;
      case "sql_run": {
        const result = this.db(args.handle)
          .prepare(args.sql as string)
          .run(...(args.params as unknown[]).map(decodeParam));
        return { changes: Number(result.changes) };
      }
      case "sql_query": {
        const statement = this.db(args.handle).prepare(args.sql as string);
        statement.setReadBigInts(true);
        const rows = statement.all(...(args.params as unknown[]).map(decodeParam));
        return rows.map((row) =>
          Object.fromEntries(Object.entries(row).map(([k, v]) => [k, encodeValue(v)])),
        );
      }
      case "sql_close":
        this.db(args.handle).close();
        this.databases.delete(args.handle as number);
        return null;
      case "rules_read":
        return this.rules(profileId).read(args.name as string);
      case "rules_write":
        return this.rules(profileId).write(args.name as string, args.content as string);
      case "rules_list":
        return this.rules(profileId).list();
      case "rules_delete":
        return this.rules(profileId).delete(args.name as string);
      case "rules_history":
        return this.rules(profileId).history(args.name as string);
      case "template_read":
        return new NodeRuleFileStore(join(this.root, "template")).read(args.name as string);
      case "template_list":
        return new NodeRuleFileStore(join(this.root, "template")).list();
      case "profiles_read":
        return this.profilesFile;
      case "profiles_write":
        this.profilesFile = args.content as string;
        return null;
      case "profile_remove_data":
        this.removedProfiles.push(profileId);
        return null;
      case "secret_get":
        return this.secrets.get(args.key as string) ?? null;
      case "secret_set":
        this.secrets.set(args.key as string, args.value as string);
        return null;
      case "secret_delete":
        this.secrets.delete(args.key as string);
        return null;
      case "app_info":
        return { version: "1.2.3", dataDir: this.dataDir, updater: false };
      case "tray_set_status":
        this.trayTexts.push(args.text as string);
        return null;
      case "save_text_file":
        this.saved.push({ fileName: args.fileName as string, text: args.text as string });
        return this.saveResult;
      default:
        throw `unknown command ${command}`;
    }
  }
}
