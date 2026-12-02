/** Built-in word lists standing in for Faker (not available as a dependency). */

import type { Random } from "./random.js";

export const NOUNS = [
  "cache", "pipeline", "dashboard", "scheduler", "gateway", "parser", "index", "queue",
  "session", "payload", "webhook", "cursor", "backup", "report", "filter", "export",
  "importer", "renderer", "tokenizer", "migration", "template", "cluster", "endpoint",
  "storage", "notification", "invoice", "profile", "workspace", "terminal", "plugin",
] as const;

export const VERBS = [
  "load", "save", "sync", "render", "parse", "export", "import", "refresh", "validate",
  "upload", "download", "resolve", "dispatch", "retry", "merge", "scan", "compile",
] as const;

export const ADJECTIVES = [
  "stale", "broken", "slow", "unstable", "legacy", "optional", "redundant", "partial",
  "duplicate", "hidden", "default", "custom", "remote", "shared",
] as const;

const FIRST_NAMES = [
  "alex", "sam", "jordan", "taylor", "chris", "morgan", "robin", "casey", "jamie", "riley",
  "devon", "quinn", "avery", "blake", "drew", "emery", "finley", "harper", "kai", "logan",
  "mika", "noel", "parker", "reese", "sasha", "toby", "uma", "vic", "wren", "yael",
] as const;

const LAST_NAMES = [
  "rivera", "patel", "kim", "nguyen", "morgan", "schmidt", "silva", "ivanov", "cohen",
  "okafor", "larsen", "moreau", "rossi", "tanaka", "novak", "haddad", "bauer", "costa",
  "dubois", "evans", "fischer", "garcia", "hughes", "jensen", "keller", "lopez",
] as const;

export class Words {
  constructor(private readonly rng: Random) {}

  word(): string {
    return this.rng.choice(NOUNS);
  }

  verb(): string {
    return this.rng.choice(VERBS);
  }

  /** A sentence of `count` words, capitalized, ending with a period. */
  sentence(count: number): string {
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const pool = i % 3 === 0 ? ADJECTIVES : i % 3 === 1 ? NOUNS : VERBS;
      parts.push(this.rng.choice(pool));
    }
    const text = parts.join(" ");
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  }

  paragraph(sentences: number): string {
    return Array.from({ length: sentences }, () => this.sentence(this.rng.int(4, 9))).join(" ");
  }

  /** A username like `arivera`; callers keep them unique. */
  userName(): string {
    const first = this.rng.choice(FIRST_NAMES);
    const last = this.rng.choice(LAST_NAMES);
    switch (this.rng.below(3)) {
      case 0:
        return `${first.charAt(0)}${last}`;
      case 1:
        return `${first}.${last}`;
      default:
        return `${first}${last}${this.rng.int(1, 99)}`;
    }
  }
}
