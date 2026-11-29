/**
 * Revisioned rule file store. Port of `app/processor/rule_store.py`.
 *
 * `RuleStore` reads and writes rule files through a `RuleFileStore`, so the
 * same code runs on Node `fs`, Tauri, and the VS Code host. File content,
 * revisions (SHA-256 of the UTF-8 bytes), the `.history/<name>-<stamp>.yaml`
 * snapshot scheme, and `dump_rule` output follow the Python store byte for
 * byte, so a data directory can be shared with the Python server.
 *
 * Differences from Python:
 * - Revisions and snapshots go through a decoded string, so a file that is not
 *   valid UTF-8 gets a different revision than Python computes.
 * - Messages that come from the YAML parser or from `re.compile` (the YAML
 *   syntax error and the reason a regex is invalid) use the TypeScript
 *   libraries' wording and lack Python's "at position N" suffix. Paths and all
 *   other messages are identical.
 * - A `regex:` pattern that Python accepts but the TypeScript translator
 *   rejects (see `regex.ts`) is reported as a problem, because it would
 *   silently never match here.
 * - `dumpRule` writes whole-number floats in `colors` as integers
 *   (`1.0` becomes `1`) and does not support YAML dates or binary values.
 * - Snapshot stamps have millisecond resolution; a stamp already taken is
 *   bumped by a microsecond.
 */

import { parseDocument } from "yaml";

import type { RuleFileStore } from "../adapters.js";
import { defaultRule, loadRules, parseRuleFile } from "./loader.js";
import type { DomainRule, RuleFile } from "./loader.js";
import { compilePythonRegex } from "./regex.js";

export const HISTORY_DIR_NAME = ".history";
export const HISTORY_KEEP = 20;
export const TEMPLATE_VERSION_ID = "template";

/** A rule set name: one file stem, which also rules out `.` and `..`. */
export const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
/** A snapshot id, `YYYYMMDDTHHMMSSffffffZ`. */
export const VERSION_ID_PATTERN = /^\d{8}T\d{12}Z$/;
const MAX_SLUG_LENGTH = 60;
export const INVALID_NAME_MESSAGE =
  "Rule set names may only use lowercase letters, digits, '-' and '_'.";
/** What a request for a snapshot that is not there answers, whether its id is well formed or not. */
export const VERSION_NOT_FOUND_MESSAGE = "This version does not exist.";
const COLOUR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const COLOUR_GROUPS = ["light", "dark", "global"];
const STAGE_TYPES = ["active", "waiting", "completed"];
const PATTERN_PREFIXES = ["regex:", "contains:", "exact:"];
const FILE_HEADER =
  "# Managed by the GitLab Pulse settings UI. " +
  "Comments in this file are not preserved.\n";
const CONFLICT_MESSAGE = (name: string): string =>
  `Rule set '${name}' changed since it was loaded.`;

export interface RuleSetProblem {
  path: string;
  message: string;
}

export interface StoredRuleSet {
  name: string;
  revision: string;
  rule: DomainRule;
}

export interface RuleVersion {
  /** Snapshot stamp (`20260121T093015123456Z`) or `template`. */
  id: string;
  kind: "history" | "template";
  /** Python `datetime.isoformat()` of the snapshot time, null for the template. */
  savedAt: string | null;
}

export interface RuleSetListing {
  /** The valid rule sets in file name order. */
  ruleSets: StoredRuleSet[];
  /** File name to error message for files that could not be loaded. */
  errors: Record<string, string>;
}

export interface ImportResult {
  stored: StoredRuleSet;
  /** True when an existing rule set was replaced (and snapshotted). */
  replaced: boolean;
}

export interface RuleStoreOptions {
  /** Read-only template files, used until the first save (like `app/config/rules/`). */
  template?: RuleFileStore;
  /** Clock for snapshot stamps. */
  now?: () => Date;
}

export class RuleSetNotFoundError extends Error {
  override name = "RuleSetNotFoundError";
}

export class RuleSetExistsError extends Error {
  override name = "RuleSetExistsError";
}

export class RuleVersionNotFoundError extends Error {
  override name = "RuleVersionNotFoundError";
}

export class RevisionConflictError extends Error {
  override name = "RevisionConflictError";
}

export class InvalidRuleSetNameError extends Error {
  override name = "InvalidRuleSetNameError";
}

export class RuleYamlParseError extends Error {
  override name = "RuleYamlParseError";
}

/** Raised by `importRuleSet` when the rule set has problems a user can fix. */
export class RuleValidationError extends Error {
  override name = "RuleValidationError";

  constructor(readonly problems: readonly RuleSetProblem[]) {
    const summary =
      problems.length === 1
        ? "1 problem needs"
        : `${problems.length} problems need`;
    super(`${summary} fixing before these rules can be saved.`);
  }
}

// --- Python string semantics -------------------------------------------------

const PY_SPACE =
  "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "gu");

/** `str.strip()`: JavaScript `trim()` differs on `\x1c-\x1f`, `\x85`, `\ufeff`. */
function pyStrip(text: string): string {
  return text.replace(PY_STRIP, "");
}

/** Orders strings by code point, like Python (JavaScript compares UTF-16 units). */
function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const common = Math.min(x.length, y.length);
  for (let i = 0; i < common; i += 1) {
    const diff = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return x.length - y.length;
}

// --- YAML output (PyYAML `safe_dump`) ----------------------------------------

type YamlValue =
  | string
  | number
  | boolean
  | null
  | readonly YamlValue[]
  | ReadonlyMap<string, YamlValue>;

const IMPLICIT_NON_STRING: RegExp[] = [
  /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/,
  /^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/,
  /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/,
  /^(?:<<)$/,
  /^(?:~|null|Null|NULL|)$/,
  /^(?:[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]|[0-9][0-9][0-9][0-9]-[0-9][0-9]?-[0-9][0-9]?(?:[Tt]|[ \t]+)[0-9][0-9]?:[0-9][0-9]:[0-9][0-9](?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9][0-9]?(?::[0-9][0-9])?))?)$/,
  /^(?:=)$/,
  /^(?:!|&|\*)$/,
];

const WHITESPACE = "\0 \t\r\n\x85\u2028\u2029";
const LINE_BREAKS = "\n\x85\u2028\u2029";
const BEST_INDENT = 2;
const BEST_WIDTH = 80;

interface ScalarAnalysis {
  scalar: string[];
  empty: boolean;
  multiline: boolean;
  allowBlockPlain: boolean;
  allowSingleQuoted: boolean;
}

/** Port of `Emitter.analyze_scalar` with `allow_unicode=True`. */
function analyzeScalar(text: string): ScalarAnalysis {
  const scalar = Array.from(text);
  if (scalar.length === 0) {
    return {
      scalar,
      empty: true,
      multiline: false,
      allowBlockPlain: true,
      allowSingleQuoted: true,
    };
  }

  let blockIndicators = false;
  let flowIndicators = false;
  let lineBreaks = false;
  let specialCharacters = false;
  let leadingSpace = false;
  let leadingBreak = false;
  let trailingSpace = false;
  let trailingBreak = false;
  let breakSpace = false;
  let spaceBreak = false;

  if (text.startsWith("---") || text.startsWith("...")) {
    blockIndicators = true;
    flowIndicators = true;
  }

  const isWhitespace = (ch: string | undefined): boolean =>
    ch !== undefined && WHITESPACE.includes(ch);

  let precededByWhitespace = true;
  let followedByWhitespace = scalar.length === 1 || isWhitespace(scalar[1]);
  let previousSpace = false;
  let previousBreak = false;

  for (let index = 0; index < scalar.length; ) {
    const ch = scalar[index] as string;
    const code = ch.codePointAt(0) as number;

    if (index === 0) {
      if ("#,[]{}&*!|>'\"%@`".includes(ch)) {
        flowIndicators = true;
        blockIndicators = true;
      }
      if (ch === "?" || ch === ":") {
        flowIndicators = true;
        if (followedByWhitespace) blockIndicators = true;
      }
      if (ch === "-" && followedByWhitespace) {
        flowIndicators = true;
        blockIndicators = true;
      }
    } else {
      if (",?[]{}".includes(ch)) flowIndicators = true;
      if (ch === ":") {
        flowIndicators = true;
        if (followedByWhitespace) blockIndicators = true;
      }
      if (ch === "#" && precededByWhitespace) {
        flowIndicators = true;
        blockIndicators = true;
      }
    }

    if (LINE_BREAKS.includes(ch)) lineBreaks = true;
    if (!(ch === "\n" || (code >= 0x20 && code <= 0x7e))) {
      const printable =
        code === 0x85 ||
        (code >= 0xa0 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code < 0x10ffff);
      if (!(printable && code !== 0xfeff)) specialCharacters = true;
    }

    if (ch === " ") {
      if (index === 0) leadingSpace = true;
      if (index === scalar.length - 1) trailingSpace = true;
      if (previousBreak) breakSpace = true;
      previousSpace = true;
      previousBreak = false;
    } else if (LINE_BREAKS.includes(ch)) {
      if (index === 0) leadingBreak = true;
      if (index === scalar.length - 1) trailingBreak = true;
      if (previousSpace) spaceBreak = true;
      previousSpace = false;
      previousBreak = true;
    } else {
      previousSpace = false;
      previousBreak = false;
    }

    index += 1;
    precededByWhitespace = isWhitespace(ch);
    followedByWhitespace =
      index + 1 >= scalar.length || isWhitespace(scalar[index + 1]);
  }

  let allowBlockPlain = true;
  let allowSingleQuoted = true;
  if (leadingSpace || leadingBreak || trailingSpace || trailingBreak) {
    allowBlockPlain = false;
  }
  if (breakSpace) {
    allowBlockPlain = false;
    allowSingleQuoted = false;
  }
  if (spaceBreak || specialCharacters) {
    allowBlockPlain = false;
    allowSingleQuoted = false;
  }
  if (lineBreaks) allowBlockPlain = false;
  if (blockIndicators) allowBlockPlain = false;

  return {
    scalar,
    empty: false,
    multiline: lineBreaks,
    allowBlockPlain,
    allowSingleQuoted,
  };
}

const ESCAPE_REPLACEMENTS = new Map<string, string>([
  ["\0", "0"],
  ["\x07", "a"],
  ["\x08", "b"],
  ["\x09", "t"],
  ["\x0a", "n"],
  ["\x0b", "v"],
  ["\x0c", "f"],
  ["\x0d", "r"],
  ["\x1b", "e"],
  ['"', '"'],
  ["\\", "\\"],
  ["\x85", "N"],
  ["\xa0", "_"],
  ["\u2028", "L"],
  ["\u2029", "P"],
]);

interface Context {
  root?: boolean;
  sequence?: boolean;
  mapping?: boolean;
  simpleKey?: boolean;
}

/**
 * Block-style YAML writer reproducing PyYAML's emitter for
 * `yaml.safe_dump(data, sort_keys=False, allow_unicode=True)`. Only block
 * collections (empty ones as `[]` / `{}`) and plain, single-quoted, and
 * double-quoted scalars occur in rule files, so flow collections, block
 * scalars, anchors, and tags are not implemented.
 */
class PyYamlEmitter {
  private out = "";
  private column = 0;
  private whitespace = true;
  private indention = true;
  private indent: number | null = null;
  private mappingContext = false;
  private simpleKeyContext = false;

  dump(root: YamlValue): string {
    this.emitNode(root, { root: true });
    this.writeIndent();
    return this.out;
  }

  private put(data: string, length: number = Array.from(data).length): void {
    this.out += data;
    this.column += length;
  }

  private increaseIndent(flow: boolean, indentless = false): void {
    if (this.indent === null) {
      this.indent = flow ? BEST_INDENT : 0;
    } else if (!indentless) {
      this.indent += BEST_INDENT;
    }
  }

  private emitNode(node: YamlValue, context: Context): void {
    this.mappingContext = context.mapping === true;
    this.simpleKeyContext = context.simpleKey === true;
    if (Array.isArray(node)) {
      this.emitSequence(node as readonly YamlValue[]);
    } else if (node instanceof Map) {
      this.emitMapping(node as ReadonlyMap<string, YamlValue>);
    } else {
      this.emitScalar(node as string | number | boolean | null);
    }
  }

  private emitSequence(items: readonly YamlValue[]): void {
    if (items.length === 0) {
      this.writeIndicator("[", true, true);
      this.writeIndicator("]", false);
      return;
    }
    const saved = this.indent;
    this.increaseIndent(false, this.mappingContext && !this.indention);
    for (const item of items) {
      this.writeIndent();
      this.writeIndicator("-", true, false, true);
      this.emitNode(item, { sequence: true });
    }
    this.indent = saved;
  }

  private emitMapping(entries: ReadonlyMap<string, YamlValue>): void {
    if (entries.size === 0) {
      this.writeIndicator("{", true, true);
      this.writeIndicator("}", false);
      return;
    }
    const saved = this.indent;
    this.increaseIndent(false);
    for (const [key, value] of entries) {
      this.writeIndent();
      const analysis = analyzeScalar(key);
      const simple =
        analysis.scalar.length < 128 && !analysis.empty && !analysis.multiline;
      if (simple) {
        this.emitNode(key, { mapping: true, simpleKey: true });
        this.writeIndicator(":", false);
      } else {
        this.writeIndicator("?", true, false, true);
        this.emitNode(key, { mapping: true });
        this.writeIndent();
        this.writeIndicator(":", true, false, true);
      }
      this.emitNode(value, { mapping: true });
    }
    this.indent = saved;
  }

  private emitScalar(value: string | number | boolean | null): void {
    const saved = this.indent;
    this.increaseIndent(true);
    if (typeof value === "string") {
      this.writeString(value);
    } else {
      this.writePlain(Array.from(scalarText(value)), !this.simpleKeyContext);
    }
    this.indent = saved;
  }

  private writeString(value: string): void {
    const analysis = analyzeScalar(value);
    const split = !this.simpleKeyContext;
    const resolvesToString = !IMPLICIT_NON_STRING.some((re) => re.test(value));
    if (
      resolvesToString &&
      !(this.simpleKeyContext && (analysis.empty || analysis.multiline)) &&
      analysis.allowBlockPlain
    ) {
      this.writePlain(analysis.scalar, split);
    } else if (
      analysis.allowSingleQuoted &&
      !(this.simpleKeyContext && analysis.multiline)
    ) {
      this.writeSingleQuoted(analysis.scalar, split);
    } else {
      this.writeDoubleQuoted(analysis.scalar, split);
    }
  }

  private writeIndicator(
    indicator: string,
    needWhitespace: boolean,
    whitespace = false,
    indention = false,
  ): void {
    const data = this.whitespace || !needWhitespace ? indicator : ` ${indicator}`;
    this.whitespace = whitespace;
    this.indention = this.indention && indention;
    this.put(data);
  }

  private writeIndent(): void {
    const indent = this.indent ?? 0;
    if (
      !this.indention ||
      this.column > indent ||
      (this.column === indent && !this.whitespace)
    ) {
      this.writeLineBreak();
    }
    if (this.column < indent) {
      this.whitespace = true;
      this.put(" ".repeat(indent - this.column));
    }
  }

  private writeLineBreak(data = "\n"): void {
    this.whitespace = true;
    this.indention = true;
    this.out += data;
    this.column = 0;
  }

  private writePlain(text: string[], split: boolean): void {
    if (text.length === 0) return;
    if (!this.whitespace) this.put(" ");
    this.whitespace = false;
    this.indention = false;
    let spaces = false;
    let start = 0;
    for (let end = 0; end <= text.length; end += 1) {
      const ch = end < text.length ? (text[end] as string) : null;
      if (spaces) {
        if (ch !== " ") {
          if (start + 1 === end && this.column > BEST_WIDTH && split) {
            this.writeIndent();
            this.whitespace = false;
            this.indention = false;
          } else {
            this.put(text.slice(start, end).join(""), end - start);
          }
          start = end;
        }
      } else if (ch === null || ch === " ") {
        this.put(text.slice(start, end).join(""), end - start);
        start = end;
      }
      if (ch !== null) spaces = ch === " ";
    }
  }

  private writeSingleQuoted(text: string[], split: boolean): void {
    this.writeIndicator("'", true);
    let spaces = false;
    let breaks = false;
    let start = 0;
    for (let end = 0; end <= text.length; end += 1) {
      const ch = end < text.length ? (text[end] as string) : null;
      if (spaces) {
        if (ch === null || ch !== " ") {
          if (
            start + 1 === end &&
            this.column > BEST_WIDTH &&
            split &&
            start !== 0 &&
            end !== text.length
          ) {
            this.writeIndent();
          } else {
            this.put(text.slice(start, end).join(""), end - start);
          }
          start = end;
        }
      } else if (breaks) {
        if (ch === null || !LINE_BREAKS.includes(ch)) {
          if (text[start] === "\n") this.writeLineBreak();
          for (const br of text.slice(start, end)) {
            this.writeLineBreak(br === "\n" ? "\n" : br);
          }
          this.writeIndent();
          start = end;
        }
      } else if (ch === null || ch === "'" || " \n\x85\u2028\u2029".includes(ch)) {
        if (start < end) {
          this.put(text.slice(start, end).join(""), end - start);
          start = end;
        }
      }
      if (ch === "'") {
        this.put("''", 2);
        start = end + 1;
      }
      if (ch !== null) {
        spaces = ch === " ";
        breaks = LINE_BREAKS.includes(ch);
      }
    }
    this.writeIndicator("'", false);
  }

  private writeDoubleQuoted(text: string[], split: boolean): void {
    this.writeIndicator('"', true);
    let start = 0;
    for (let end = 0; end <= text.length; end += 1) {
      const ch = end < text.length ? (text[end] as string) : null;
      const code = ch === null ? 0 : (ch.codePointAt(0) as number);
      if (
        ch === null ||
        '"\\\x85\u2028\u2029\ufeff'.includes(ch) ||
        !(
          (code >= 0x20 && code <= 0x7e) ||
          (code >= 0xa0 && code <= 0xd7ff) ||
          (code >= 0xe000 && code <= 0xfffd)
        )
      ) {
        if (start < end) {
          this.put(text.slice(start, end).join(""), end - start);
          start = end;
        }
        if (ch !== null) {
          const replacement = ESCAPE_REPLACEMENTS.get(ch);
          let data: string;
          if (replacement !== undefined) {
            data = `\\${replacement}`;
          } else if (code <= 0xff) {
            data = `\\x${code.toString(16).toUpperCase().padStart(2, "0")}`;
          } else if (code <= 0xffff) {
            data = `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
          } else {
            data = `\\U${code.toString(16).toUpperCase().padStart(8, "0")}`;
          }
          this.put(data);
          start = end + 1;
        }
      }
      if (
        end > 0 &&
        end < text.length - 1 &&
        (ch === " " || start >= end) &&
        this.column + (end - start) > BEST_WIDTH &&
        split
      ) {
        const data = `${text.slice(start, end).join("")}\\`;
        if (start < end) start = end;
        this.put(data);
        this.writeIndent();
        this.whitespace = false;
        this.indention = false;
        if (text[start] === " ") this.put("\\");
      }
    }
    this.writeIndicator('"', false);
  }
}

function scalarText(value: number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Number.isNaN(value)) return ".nan";
  if (value === Infinity) return ".inf";
  if (value === -Infinity) return "-.inf";
  const text = String(value).toLowerCase();
  return !text.includes(".") && text.includes("e") ? text.replace("e", ".0e") : text;
}

function stringList(values: readonly string[]): YamlValue {
  return values;
}

function plainToYaml(value: unknown): YamlValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") return value;
  if (Array.isArray(value)) return value.map(plainToYaml);
  if (typeof value === "object" && !(value instanceof Date)) {
    return new Map(
      Object.entries(value as Record<string, unknown>).map(
        ([key, item]): [string, YamlValue] => [key, plainToYaml(item)],
      ),
    );
  }
  throw new TypeError(`Cannot write ${typeof value} value to a rule file`);
}

function ruleToYamlTree(rule: DomainRule): YamlValue {
  const classification = new Map<string, YamlValue>();
  for (const [category, values] of rule.classification) {
    const valueMap = new Map<string, YamlValue>();
    for (const [value, match] of values) {
      valueMap.set(
        value,
        new Map<string, YamlValue>([
          ["labels", stringList(match.labels)],
          ["title", stringList(match.title)],
        ]),
      );
    }
    classification.set(category, valueMap);
  }
  const stringListMap = (source: ReadonlyMap<string, string[]>): YamlValue =>
    new Map<string, YamlValue>(
      [...source].map(([key, items]): [string, YamlValue] => [key, stringList(items)]),
    );
  return new Map<string, YamlValue>([
    ["project_ids", rule.project_ids],
    ["team", rule.team],
    ["classification", classification],
    [
      "contexts",
      new Map<string, YamlValue>([
        [
          "rules",
          rule.contexts.rules.map(
            (context): YamlValue =>
              new Map<string, YamlValue>([
                ["name", context.name],
                ["labels", stringList(context.labels)],
                ["title", stringList(context.title)],
              ]),
          ),
        ],
        ["require_assignment", rule.contexts.require_assignment],
      ]),
    ],
    [
      "workflow",
      new Map<string, YamlValue>([
        [
          "stages",
          rule.workflow.stages.map(
            (stage): YamlValue =>
              new Map<string, YamlValue>([
                ["name", stage.name],
                ["labels", stringList(stage.labels)],
                ["type", stage.type],
                ["description", stage.description],
              ]),
          ),
        ],
      ]),
    ],
    [
      "validation",
      new Map<string, YamlValue>([
        ["required_labels", stringListMap(rule.validation.required_labels)],
        ["required_fields", stringListMap(rule.validation.required_fields)],
        ["stale_threshold_days", rule.validation.stale_threshold_days],
        ["max_cycle_time_days", rule.validation.max_cycle_time_days],
      ]),
    ],
    ["colors", plainToYaml(rule.colors)],
  ]);
}

/**
 * Serializes a rule to YAML text, omitting deprecated keys.
 *
 * Key order is preserved because the order of classification values is
 * behaviour (first match wins; priority order is the rank).
 */
export function dumpRule(rule: DomainRule): string {
  return FILE_HEADER + new PyYamlEmitter().dump(ruleToYamlTree(rule));
}

// --- parsing -----------------------------------------------------------------

/**
 * Parses and validates raw YAML text into a DomainRule.
 *
 * @throws RuleYamlParseError when the YAML syntax is invalid, the root is not
 *   a mapping, or the structure does not match the rule schema.
 */
export function parseRuleYaml(text: string): DomainRule {
  const doc = parseDocument(text, { version: "1.1", uniqueKeys: false });
  const syntaxError = doc.errors[0];
  if (syntaxError !== undefined) {
    throw new RuleYamlParseError(`YAML syntax error: ${syntaxError.message}`);
  }
  const data: unknown = doc.toJS({ mapAsMap: true });
  if (data === null || data === undefined) {
    return defaultRule();
  }
  if (!(data instanceof Map)) {
    throw new RuleYamlParseError(
      "YAML root must be a mapping (key: value pairs), not a list or scalar.",
    );
  }
  const parsed = parseRuleFile("rule.yaml", text);
  if (parsed.rule === null) {
    const first = parsed.problems[0];
    const prefix = first !== undefined && first.path !== "" ? `${first.path}: ` : "";
    throw new RuleYamlParseError(
      `Invalid rule structure (${prefix}${first?.message ?? "Invalid rule structure"}).`,
    );
  }
  return parsed.rule;
}

// --- helpers -----------------------------------------------------------------

/**
 * Derives an unused rule set name from a team name: a slug of the team name,
 * suffixed `-2`, `-3`, ... when taken.
 */
export function uniqueName(team: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const slug = team.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const base =
    slug.slice(0, MAX_SLUG_LENGTH).replace(/^-+|-+$/g, "") || "rule-set";
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * Name of the rule set the processor uses for projects without their own:
 * among rule sets with an empty `project_ids` list, the one whose file name
 * sorts first, as in `RuleLoader`.
 */
export function effectiveDefaultName(
  ruleSets: ReadonlyMap<string, DomainRule>,
): string | null {
  let best: string | null = null;
  for (const [name, rule] of ruleSets) {
    if (rule.project_ids.length > 0) continue;
    if (best === null || compareCodePoints(`${name}.yaml`, `${best}.yaml`) < 0) {
      best = name;
    }
  }
  return best;
}

/** SHA-256 of the UTF-8 bytes, as hex: the revision of a rule file. */
export async function computeRevision(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function checkPatterns(
  patterns: readonly string[],
  basePath: string,
  problems: RuleSetProblem[],
): void {
  patterns.forEach((pattern, index) => {
    const path = `${basePath}.${index}`;
    let value = pattern;
    let isRegex = false;
    for (const prefix of PATTERN_PREFIXES) {
      if (pattern.startsWith(prefix)) {
        value = pattern.slice(prefix.length);
        isRegex = prefix === "regex:";
        break;
      }
    }
    if (pyStrip(value) === "") {
      problems.push({
        path,
        message: "This match text is empty. Enter text or remove it.",
      });
    } else if (isRegex) {
      const compiled = compilePythonRegex(value);
      if (!compiled.ok) {
        problems.push({
          path,
          message: `This advanced pattern is not valid: ${compiled.message}.`,
        });
      }
    }
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkColour(value: unknown, path: string, problems: RuleSetProblem[]): void {
  if (typeof value !== "string") {
    problems.push({ path, message: "This colour setting cannot be read." });
  } else if (!COLOUR_PATTERN.test(value)) {
    problems.push({
      path,
      message:
        "Enter a colour as # followed by 3 or 6 letters or digits, " +
        "for example #1a7a62.",
    });
  }
}

function checkColours(
  colors: Record<string, unknown>,
  problems: RuleSetProblem[],
): void {
  for (const [key, value] of Object.entries(colors)) {
    if (!COLOUR_GROUPS.includes(pyStrip(key).toLowerCase())) {
      checkColour(value, `colors.${key}`, problems);
    } else if (isPlainObject(value)) {
      for (const [leafKey, leaf] of Object.entries(value)) {
        checkColour(leaf, `colors.${key}.${leafKey}`, problems);
      }
    } else {
      problems.push({
        path: `colors.${key}`,
        message: "This colour setting cannot be read.",
      });
    }
  }
}

/**
 * Checks a rule set for mistakes a user can fix.
 *
 * @param rule The rule set being validated
 * @param others The other rule sets by name, excluding the one being validated
 */
export function validateRuleSet(
  rule: DomainRule,
  others: ReadonlyMap<string, DomainRule>,
): RuleSetProblem[] {
  const problems: RuleSetProblem[] = [];

  if (pyStrip(rule.team) === "") {
    problems.push({ path: "team", message: "Give this rule set a team name." });
  }

  for (const [category, values] of rule.classification) {
    let index = 0;
    for (const [valueName, match] of values) {
      const base = `classification.${category}.${index}`;
      if (pyStrip(valueName) === "") {
        problems.push({ path: `${base}.name`, message: "Every value needs a name." });
      }
      checkPatterns(match.labels, `${base}.labels`, problems);
      checkPatterns(match.title, `${base}.title`, problems);
      index += 1;
    }
  }

  const seenStages = new Set<string>();
  rule.workflow.stages.forEach((stage, index) => {
    const base = `workflow.stages.${index}`;
    const stageName = pyStrip(stage.name);
    if (stageName === "") {
      problems.push({ path: `${base}.name`, message: "Every stage needs a name." });
    } else if (seenStages.has(stageName)) {
      problems.push({
        path: `${base}.name`,
        message: `There is more than one stage named '${stageName}'.`,
      });
    }
    seenStages.add(stageName);
    if (!STAGE_TYPES.includes(stage.type)) {
      problems.push({
        path: `${base}.type`,
        message: "Choose one of: active, waiting, completed.",
      });
    }
    checkPatterns(stage.labels, `${base}.labels`, problems);
  });

  const seenContexts = new Set<string>();
  rule.contexts.rules.forEach((context, index) => {
    const base = `contexts.rules.${index}`;
    const contextName = pyStrip(context.name);
    if (contextName === "") {
      problems.push({ path: `${base}.name`, message: "Every context needs a name." });
    } else if (seenContexts.has(contextName)) {
      problems.push({
        path: `${base}.name`,
        message: `There is more than one context named '${contextName}'.`,
      });
    }
    seenContexts.add(contextName);
    checkPatterns(context.labels, `${base}.labels`, problems);
    checkPatterns(context.title, `${base}.title`, problems);
  });

  for (const [issueType, patterns] of rule.validation.required_labels) {
    checkPatterns(patterns, `validation.required_labels.${issueType}`, problems);
  }

  if (rule.validation.stale_threshold_days < 1) {
    problems.push({
      path: "validation.stale_threshold_days",
      message: "Enter at least 1 day.",
    });
  }
  if (rule.validation.max_cycle_time_days < 1) {
    problems.push({
      path: "validation.max_cycle_time_days",
      message: "Enter at least 1 day.",
    });
  }

  for (const [otherName, other] of others) {
    const otherIds = new Set(other.project_ids);
    const shared = [...new Set(rule.project_ids)]
      .filter((id) => otherIds.has(id))
      .sort((a, b) => a - b);
    if (shared.length > 0) {
      problems.push({
        path: "project_ids",
        message: `Project ${shared.join(", ")} is already used by the rule set '${otherName}'.`,
      });
    }
    if (rule.project_ids.length === 0 && other.project_ids.length === 0) {
      problems.push({
        path: "project_ids",
        message:
          `The rule set '${otherName}' already applies to all other projects. ` +
          "Only one rule set can do that.",
      });
    }
  }

  checkColours(rule.colors, problems);

  return problems;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && deepEqual(a[key], b[key]))
    );
  }
  return Object.is(a, b);
}

function isColourProblem(problem: RuleSetProblem): boolean {
  return problem.path === "colors" || problem.path.startsWith("colors.");
}

function stamp(micros: number): string {
  const seconds = Math.floor(micros / 1_000_000);
  const iso = new Date(seconds * 1000).toISOString();
  const fraction = String(micros - seconds * 1_000_000).padStart(6, "0");
  return `${iso.slice(0, 19).replace(/[-:]/g, "")}${fraction}Z`;
}

/** Python `datetime.isoformat()` for a snapshot stamp (UTC, `+00:00`). */
function stampToIso(id: string): string | null {
  const parts =
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{6})Z$/.exec(id);
  if (parts === null) return null;
  const [, year, month, day, hour, minute, second, micro] = parts;
  const date = new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    ),
  );
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return null;
  }
  const fraction = micro === "000000" ? "" : `.${micro}`;
  return `${date.toISOString().slice(0, 19)}${fraction}+00:00`;
}

function snapshotName(name: string, versionId: string): string {
  return `${HISTORY_DIR_NAME}/${name}-${versionId}.yaml`;
}

function yamlNames(names: readonly string[]): string[] {
  return names
    .filter((file) => file.endsWith(".yaml") && !file.includes("/"))
    .sort(compareCodePoints);
}

function stem(file: string): string {
  return file.slice(0, -".yaml".length);
}

interface ActiveRules {
  source: "user" | "template";
  /** Null when the template is active and no template store was given. */
  store: RuleFileStore | null;
  files: string[];
}

// --- the store ---------------------------------------------------------------

/** Reads and writes rule sets, copying the template on the first save. */
export class RuleStore {
  private readonly template: RuleFileStore | null;
  private readonly now: () => Date;
  /** Tail of the queue that serializes mutating operations. */
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly files: RuleFileStore,
    options: RuleStoreOptions = {},
  ) {
    this.template = options.template ?? null;
    this.now = options.now ?? (() => new Date());
  }

  /** Whether the active rules come from the user directory or the template. */
  async source(): Promise<"user" | "template"> {
    return (await this.active()).source;
  }

  /** Reads every rule file in the active directory. */
  async listRuleSets(): Promise<RuleSetListing> {
    const ruleSets: StoredRuleSet[] = [];
    const errors: Record<string, string> = {};
    const contents: RuleFile[] = [];
    const active = await this.active();
    for (const file of active.files) {
      const content = await active.store?.read(file);
      if (content === null || content === undefined) continue;
      contents.push({ name: file, text: content });
      const parsed = parseRuleFile(file, content);
      if (parsed.rule === null) {
        errors[file] = parsed.problems
          .filter((p) => p.kind === "yaml" || p.kind === "schema")
          .map((p) => (p.path === "" ? p.message : `${p.path}: ${p.message}`))
          .join("; ");
        continue;
      }
      ruleSets.push({
        name: stem(file),
        revision: await computeRevision(content),
        rule: parsed.rule,
      });
    }
    // Valid files the loader skips stay listed, but are flagged as having no effect.
    for (const problem of loadRules(contents).problems) {
      if (problem.kind === "conflict") {
        errors[problem.file] =
          `${problem.message}. '${problem.file}' has no effect until the conflict is resolved.`;
      } else if (problem.kind === "unused_default") {
        errors[problem.file] = problem.message;
      }
    }
    return { ruleSets, errors };
  }

  /**
   * Checks that a rule set name is safe and refers to an existing file.
   *
   * @throws InvalidRuleSetNameError if the name is not a safe file stem
   * @throws RuleSetNotFoundError if no rule file has this name
   */
  async checkExists(name: string): Promise<void> {
    await this.requireActive(name);
  }

  /**
   * Replaces an existing rule set, keeping a history copy of the old file.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError, RevisionConflictError
   */
  write(
    name: string,
    rule: DomainRule,
    expectedRevision: string,
  ): Promise<StoredRuleSet> {
    return this.exclusive(async () => {
      const active = await this.requireActive(name);
      await this.requireRevision(active, name, expectedRevision);
      await this.seedFromTemplate(active);
      await this.archive(name);
      const content = dumpRule(rule);
      await this.files.write(`${name}.yaml`, content);
      return { name, revision: await computeRevision(content), rule };
    });
  }

  /**
   * Replaces an existing rule set with raw YAML text, preserving comments.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError, RevisionConflictError,
   *   RuleYamlParseError
   */
  writeText(
    name: string,
    text: string,
    expectedRevision: string,
  ): Promise<StoredRuleSet> {
    return this.exclusive(() => this.replaceText(name, text, expectedRevision));
  }

  /**
   * Returns a rule file's display path, its content as stored, and the revision
   * of that content, which a text save needs even when the file cannot be loaded.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError
   */
  async readText(name: string): Promise<{ path: string; text: string; revision: string }> {
    const active = await this.requireActive(name);
    const file = `${name}.yaml`;
    const text = await active.store?.read(file);
    if (text === null || text === undefined) {
      throw new RuleSetNotFoundError(`Rule set '${name}' does not exist.`);
    }
    return {
      path: active.store?.displayPath?.(file) ?? file,
      text,
      revision: await computeRevision(text),
    };
  }

  /**
   * Creates a new rule set.
   *
   * @throws InvalidRuleSetNameError, RuleSetExistsError
   */
  create(name: string, rule: DomainRule): Promise<StoredRuleSet> {
    return this.exclusive(async () => {
      const content = dumpRule(rule);
      await this.createFile(name, content);
      return { name, revision: await computeRevision(content), rule };
    });
  }

  /**
   * Deletes a rule set, keeping a history copy of the removed file.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError, RevisionConflictError
   */
  delete(name: string, expectedRevision: string): Promise<void> {
    return this.exclusive(async () => {
      const active = await this.requireActive(name);
      await this.requireRevision(active, name, expectedRevision);
      await this.seedFromTemplate(active);
      await this.archive(name);
      await this.files.delete(`${name}.yaml`);
    });
  }

  /**
   * Lists earlier versions of a rule set, newest first, then the template.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError
   */
  async listVersions(name: string): Promise<RuleVersion[]> {
    await this.requireActive(name);
    const versions: RuleVersion[] = [];
    const templateText = (await this.template?.read(`${name}.yaml`)) ?? null;
    for (const id of await this.historyIds(name)) {
      const savedAt = stampToIso(id);
      if (savedAt === null) continue;
      // The first save snapshots the template copy it just seeded; the template entry covers it.
      if (templateText !== null && (await this.files.read(snapshotName(name, id))) === templateText) {
        continue;
      }
      versions.push({ id, kind: "history", savedAt });
    }
    if (templateText !== null) {
      versions.push({ id: TEMPLATE_VERSION_ID, kind: "template", savedAt: null });
    }
    return versions;
  }

  /**
   * Loads an earlier version of a rule set.
   *
   * @throws InvalidRuleSetNameError, RuleSetNotFoundError,
   *   RuleVersionNotFoundError, RuleYamlParseError (the snapshot is unreadable)
   */
  async readVersion(name: string, versionId: string): Promise<DomainRule> {
    const text = await this.readVersionText(name, versionId);
    const parsed = parseRuleFile(`${name}.yaml`, text);
    if (parsed.rule === null) {
      const first = parsed.problems[0];
      throw new RuleYamlParseError(first?.message ?? "This version cannot be read.");
    }
    return parsed.rule;
  }

  /** The YAML text of a rule set, as downloaded for an export. */
  async exportRuleSet(name: string): Promise<string> {
    return (await this.readText(name)).text;
  }

  /**
   * Problems that block saving `rule` as `name`, with the filters the
   * dashboard applies: unchanged colours and unchanged `project_ids` of an
   * existing, loadable rule set are not reported again.
   *
   * `exemptColorsOfAnySet` (default true) also accepts colours equal to those of
   * any stored rule set when no loadable rule set has this name. Python
   * (`rules_api.py`) does that only when creating a rule set from the editor;
   * every other path (save, preview, text save, import) passes false.
   */
  async validateDraft(
    name: string,
    rule: DomainRule,
    options: { exemptColorsOfAnySet?: boolean } = {},
  ): Promise<RuleSetProblem[]> {
    return this.draftProblems(name, rule, options.exemptColorsOfAnySet ?? true);
  }

  /**
   * Imports a rule file (copy, not sync). The text goes through the same
   * validation as a text save. A file of that name that exists, even one that
   * fails to load, is snapshotted to `.history` and replaced; colour problems
   * are exempted only when replacing a loadable rule set whose colours are
   * unchanged. Otherwise a new rule set is created. Comments in the imported
   * text are kept.
   *
   * @throws InvalidRuleSetNameError, RuleYamlParseError, RuleValidationError
   */
  importRuleSet(name: string, text: string): Promise<ImportResult> {
    return this.exclusive(async () => {
      if (!NAME_PATTERN.test(name)) {
        throw new InvalidRuleSetNameError(INVALID_NAME_MESSAGE);
      }
      const rule = parseRuleYaml(text);
      const problems = await this.draftProblems(name, rule, false);
      if (problems.length > 0) {
        throw new RuleValidationError(problems);
      }
      const active = await this.active();
      const file = `${name}.yaml`;
      if (active.files.includes(file)) {
        const current = await active.store?.read(file);
        const revision = await computeRevision(current ?? "");
        const stored = await this.replaceText(name, text, revision);
        return { stored, replaced: true };
      }
      const content = text.endsWith("\n") ? text : `${text}\n`;
      await this.createFile(name, content);
      return {
        stored: { name, revision: await computeRevision(content), rule },
        replaced: false,
      };
    });
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async replaceText(
    name: string,
    text: string,
    expectedRevision: string,
  ): Promise<StoredRuleSet> {
    const active = await this.requireActive(name);
    await this.requireRevision(active, name, expectedRevision);
    const rule = parseRuleYaml(text);
    await this.seedFromTemplate(active);
    await this.archive(name);
    const content = text.endsWith("\n") ? text : `${text}\n`;
    await this.files.write(`${name}.yaml`, content);
    return { name, revision: await computeRevision(content), rule };
  }

  private async draftProblems(
    name: string,
    rule: DomainRule,
    colorsOfAnyForNew: boolean,
  ): Promise<RuleSetProblem[]> {
    const { ruleSets } = await this.listRuleSets();
    const others = new Map(
      ruleSets.filter((s) => s.name !== name).map((s) => [s.name, s.rule]),
    );
    const saved = ruleSets.find((s) => s.name === name)?.rule ?? null;
    let problems = validateRuleSet(rule, others);
    let knownColors: Record<string, unknown>[] = [];
    if (saved !== null) {
      knownColors = [saved.colors];
    } else if (colorsOfAnyForNew) {
      knownColors = ruleSets.map((s) => s.rule.colors);
    }
    if (knownColors.some((known) => deepEqual(rule.colors, known))) {
      problems = problems.filter((p) => !isColourProblem(p));
    }
    if (
      saved !== null &&
      new Set(rule.project_ids).size === new Set(saved.project_ids).size &&
      rule.project_ids.every((id) => saved.project_ids.includes(id))
    ) {
      problems = problems.filter((p) => p.path !== "project_ids");
    }
    return problems;
  }

  private async active(): Promise<ActiveRules> {
    const userFiles = yamlNames(await this.files.list());
    if (userFiles.length > 0) {
      return { source: "user", store: this.files, files: userFiles };
    }
    return {
      source: "template",
      store: this.template,
      files: this.template === null ? [] : yamlNames(await this.template.list()),
    };
  }

  private async requireActive(name: string): Promise<ActiveRules> {
    if (!NAME_PATTERN.test(name)) {
      throw new InvalidRuleSetNameError(INVALID_NAME_MESSAGE);
    }
    const active = await this.active();
    if (!active.files.includes(`${name}.yaml`)) {
      throw new RuleSetNotFoundError(`Rule set '${name}' does not exist.`);
    }
    return active;
  }

  private async requireRevision(
    active: ActiveRules,
    name: string,
    expectedRevision: string,
  ): Promise<void> {
    const content = await active.store?.read(`${name}.yaml`);
    if (content === null || content === undefined) {
      throw new RuleSetNotFoundError(`Rule set '${name}' does not exist.`);
    }
    if ((await computeRevision(content)) !== expectedRevision) {
      throw new RevisionConflictError(CONFLICT_MESSAGE(name));
    }
  }

  private async createFile(name: string, content: string): Promise<void> {
    if (!NAME_PATTERN.test(name)) {
      throw new InvalidRuleSetNameError(INVALID_NAME_MESSAGE);
    }
    const active = await this.active();
    if (active.files.includes(`${name}.yaml`)) {
      throw new RuleSetExistsError(`Rule set '${name}' already exists.`);
    }
    await this.seedFromTemplate(active);
    await this.files.write(`${name}.yaml`, content);
  }

  private async readVersionText(name: string, versionId: string): Promise<string> {
    await this.requireActive(name);
    let text: string | null;
    if (versionId === TEMPLATE_VERSION_ID) {
      text = (await this.template?.read(`${name}.yaml`)) ?? null;
    } else if (VERSION_ID_PATTERN.test(versionId)) {
      text = await this.files.read(snapshotName(name, versionId));
    } else {
      text = null;
    }
    if (text === null) {
      throw new RuleVersionNotFoundError(VERSION_NOT_FOUND_MESSAGE);
    }
    return text;
  }

  private async seedFromTemplate(active: ActiveRules): Promise<void> {
    if (active.source !== "template" || this.template === null) return;
    for (const file of active.files) {
      const content = await this.template.read(file);
      if (content !== null) await this.files.write(file, content);
    }
  }

  /** Snapshot ids of a rule set, newest first. */
  private async historyIds(name: string): Promise<string[]> {
    const pattern = new RegExp(
      `^${HISTORY_DIR_NAME.replace(".", "\\.")}/${name}-(\\d{8}T\\d{12}Z)\\.yaml$`,
    );
    const ids: string[] = [];
    for (const entry of await this.files.history(`${name}.yaml`)) {
      const id = pattern.exec(entry)?.[1];
      if (id !== undefined) ids.push(id);
    }
    return [...new Set(ids)].sort().reverse();
  }

  private async archive(name: string): Promise<void> {
    const file = `${name}.yaml`;
    const content = await this.files.read(file);
    if (content === null) return;
    const taken = new Set(await this.historyIds(name));
    let micros = this.now().getTime() * 1000;
    while (taken.has(stamp(micros))) micros += 1;
    await this.files.write(snapshotName(name, stamp(micros)), content);
    taken.add(stamp(micros));
    const newestFirst = [...taken].sort().reverse();
    for (const stale of newestFirst.slice(HISTORY_KEEP)) {
      await this.files.delete(snapshotName(name, stale));
    }
  }
}
