import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadRules, parseRuleFile } from "../../src/rules/loader.js";
import { hasAnyLabel, matchText } from "../../src/rules/match.js";
import {
  compilePythonRegex,
  translatePythonRegex,
} from "../../src/rules/regex.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../../..");

const WORD = "[\\p{L}\\p{N}_]";
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const NOT_BOUNDARY = `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`;

function translated(pattern: string): { source: string; flags: string } {
  const result = translatePythonRegex(pattern);
  if (!result.ok) {
    throw new Error(`unexpected rejection of ${pattern}: ${result.message}`);
  }
  return { source: result.source, flags: result.flags };
}

describe("translatePythonRegex: translations", () => {
  const cases: [string, string, string][] = [
    // pattern, expected source, expected flags
    ["abc", "abc", "u"],
    ["(?i)abc", "abc", "iu"],
    ["(?m)^a$", "(?<![^\\n])a(?![^\\n])", "u"],
    ["(?s)a.b", "a[^]b", "u"],
    ["(?im)x", "x", "iu"],
    ["(?i)(?m)y", "y", "iu"],
    ["(?ims)a", "a", "iu"],
    ["(?u)a", "a", "u"],
    ["(?P<n>a)(?P=n)", "(?<n>a)\\k<n>", "u"],
    ["\\Afoo\\Z", "^foo$", "u"],
    ["a.b", "a[^\\n]b", "u"],
    ["^foo", "^foo", "u"],
    ["foo$", "foo(?=\\n?$)", "u"],
    ["\\bgo\\b", `${BOUNDARY}go${BOUNDARY}`, "u"],
    ["\\Bgo", `${NOT_BOUNDARY}go`, "u"],
    ["\\d\\D\\w\\W", `\\p{Nd}\\P{Nd}${WORD}[^\\p{L}\\p{N}_]`, "u"],
    ["\\s\\S", "\\s\\S", "u"],
    ["[\\w-]", "[_\\p{L}\\p{N}-]", "u"],
    ["[\\d.]", "[\\p{Nd}.]", "u"],
    ["[\\D]", "[\\P{Nd}]", "u"],
    ["[\\b]", "[\\x08]", "u"],
    ["[]a]", "[\\]a]", "u"],
    ["[^]a]", "[^\\]a]", "u"],
    ["[a[b]", "[a\\[b]", "u"],
    ["[\\101]", "[\\u{41}]", "u"],
    ["a{,2}", "a{0,2}", "u"],
    ["a{,}", "a{0,}", "u"],
    ["a{2,3}?", "a{2,3}?", "u"],
    ["a{", "a\\{", "u"],
    ["a{x}", "a\\{x\\}", "u"],
    ["a{}", "a\\{\\}", "u"],
    ["}x", "\\}x", "u"],
    ["x]", "x\\]", "u"],
    ["a*?b+?c??", "a*?b+?c??", "u"],
    ["a\\-b", "a-b", "u"],
    ["a\\ b", "a b", "u"],
    ["a\\:b", "a:b", "u"],
    ["\\.\\*\\/", "\\.\\*\\/", "u"],
    ["\\x41", "\\x41", "u"],
    ["\\u00e9", "\\u00e9", "u"],
    ["\\U0001F600", "\\u{1f600}", "u"],
    ["\\a", "\\x07", "u"],
    ["\\0", "\\u{0}", "u"],
    ["\\101", "\\u{41}", "u"],
    ["(a)\\1", "(a)(?:\\1)", "u"],
    ["(a)\\10b", "(a)(?:\\10)b", "u"],
    ["(?#note)x", "x", "u"],
    ["(?:a|b)(?=c)(?!d)(?<=e)(?<!f)", "(?:a|b)(?=c)(?!d)(?<=e)(?<!f)", "u"],
  ];

  it.each(cases)("%s", (pattern, source, flags) => {
    expect(translated(pattern)).toEqual({ source, flags });
  });
});

describe("translatePythonRegex: rejections", () => {
  const cases: [string, string][] = [
    ["(?x) a b", "verbose"],
    ["(?i:a)b", "scoped inline flags"],
    ["(?-i:a)", "scoped inline flags"],
    ["(?i)(?-i:a)", "scoped inline flags"],
    ["a(?i)b", "start of the pattern"],
    ["a*+", "possessive"],
    ["a++", "possessive"],
    ["a?+", "possessive"],
    ["a{2}+", "possessive"],
    ["(?>a)", "atomic"],
    ["(a)?(?(1)b|c)", "conditional"],
    ["\\N{DIGIT ONE}", "\\N"],
    ["(?a)\\w", "(?a)"],
    ["(?L)a", "(?L)"],
    ["[\\W]", "\\W inside"],
    ["[\\A]", "\\A"],
    ["\\p{L}", "bad escape"],
    ["\\z", "bad escape"],
    ["(?<n>a)", "not valid Python"],
    ["[a", "unterminated"],
    ["\\", "end of pattern"],
    ["\\777", "outside of range"],
    ["\\xZ", "incomplete"],
  ];

  it.each(cases)("%s", (pattern, fragment) => {
    const result = translatePythonRegex(pattern);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain(fragment);
    }
  });

  it("reports patterns the translation accepts but RegExp rejects as not compiled", () => {
    for (const pattern of ["(", "a**", "(?P<1>a)", "a{3,2}", "(?P=nope)", "[\\w-z]", "[\\w-.]"]) {
      expect(compilePythonRegex(pattern).ok).toBe(false);
    }
  });
});

interface RegexCases {
  texts: string[];
  cases: { pattern: string; results: (boolean | "error")[] }[];
}

/** Python-valid patterns that deliberately have no JavaScript translation. */
const UNSUPPORTED_BY_DESIGN = new Set([
  "(?x) a b",
  "(?x)a  #c",
  "(?i:a)b",
  "(?-i:a)",
  "a(?s:.)",
  "a*+",
  "a++",
  "a?+",
  "a{2}+",
  "(?>a)",
  "(a)?(?(1)b|c)",
  "\\N{DIGIT ONE}",
  "(?a)\\w",
  "[\\W]",
  "[^\\W_]",
  "(?i)(?-i:a)",
]);

describe("agreement with Python re.search", () => {
  const data = JSON.parse(
    readFileSync(join(here, "../golden/regex_cases.json"), "utf8"),
  ) as RegexCases;

  it("covers a broad table", () => {
    expect(data.cases.length).toBeGreaterThan(150);
    expect(data.texts.length).toBeGreaterThan(50);
  });

  for (const { pattern, results } of data.cases) {
    const pythonRejects = results.every((r) => r === "error");
    it(`${JSON.stringify(pattern)}`, () => {
      const compiled = compilePythonRegex(pattern);
      if (pythonRejects || UNSUPPORTED_BY_DESIGN.has(pattern)) {
        // Python raises re.error (a never-matching pattern) or the construct
        // is unsupported by design: either way no JavaScript pattern exists.
        expect(compiled.ok).toBe(false);
        return;
      }
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      const actual = data.texts.map((text) => compiled.regex.test(text));
      expect(actual).toEqual(results);
    });
  }

  it("lists every unsupported-by-design pattern in the table", () => {
    const patterns = new Set(data.cases.map((c) => c.pattern));
    for (const pattern of UNSUPPORTED_BY_DESIGN) {
      expect(patterns.has(pattern)).toBe(true);
    }
  });
});

describe("matchText", () => {
  it("matches contains: and exact: case-sensitively", () => {
    expect(matchText("Hello World", "contains:World")).toBe(true);
    expect(matchText("Hello World", "contains:world")).toBe(false);
    expect(matchText("type::bug", "exact:type::bug")).toBe(true);
    expect(matchText("type::bug2", "exact:type::bug")).toBe(false);
    expect(matchText("Bug", "exact:bug")).toBe(false);
  });

  it("treats unprefixed patterns as exact", () => {
    expect(matchText("type::bug", "type::bug")).toBe(true);
    expect(matchText("type::bug2", "type::bug")).toBe(false);
    expect(matchText("regex", "regex")).toBe(true);
  });

  it("uses search semantics for regex:", () => {
    expect(matchText("say go now", "regex:go")).toBe(true);
    expect(matchText("say go now", "regex:^go")).toBe(false);
    expect(matchText("anything", "regex:")).toBe(true);
  });

  it("is case-sensitive for regex: unless (?i) is given", () => {
    expect(matchText("GO", "regex:go")).toBe(false);
    expect(matchText("GO", "regex:(?i)go")).toBe(true);
  });

  it("never matches a regex: pattern that cannot be translated", () => {
    expect(matchText("aaa", "regex:a*+")).toBe(false);
    expect(matchText("(", "regex:(")).toBe(false);
  });

  it("is Unicode-aware like Python 3 str patterns", () => {
    expect(matchText("gö", "regex:(?i)\\bgo\\b")).toBe(false);
    expect(matchText("go!", "regex:(?i)\\bgo\\b")).toBe(true);
    expect(matchText("٣٤٥", "regex:^\\d+$")).toBe(true);
  });

  it("matches labels against any target", () => {
    expect(hasAnyLabel(["a", "b"], ["x", "contains:b"])).toBe(true);
    expect(hasAnyLabel(["a", "b"], ["x", "y"])).toBe(false);
    expect(hasAnyLabel([], ["x"])).toBe(false);
    expect(hasAnyLabel(["a"], [])).toBe(false);
  });
});

/** Extracts `"regex:..."` strings (also from commented examples) with YAML double-quote unescaping of `\\`. */
function regexLiterals(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/"regex:((?:[^"\\]|\\.)*)"/g)) {
    found.push((m[1] ?? "").replace(/\\\\/g, "\\"));
  }
  return found;
}

function ruleDirectoryTexts(dir: string): { name: string; text: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

describe("rule files in the repository", () => {
  const directories = [
    join(repoRoot, "packages/core/templates/rules"),
    join(repoRoot, "data/rules"),
  ];

  // Saved rule files (dump_rule) write plain scalars, so the files are parsed
  // rather than scanned for quoted literals.
  for (const dir of directories) {
    for (const file of ruleDirectoryTexts(dir)) {
      it(`loads ${dir.slice(repoRoot.length + 1)}/${file.name} without regex problems`, () => {
        const parsed = parseRuleFile(file.name, file.text);
        expect(parsed.problems).toEqual([]);
        expect(parsed.rule).not.toBeNull();
        expect(loadRules([file]).problems).toEqual([]);
      });
    }
  }

  it("translates the regex: examples, including commented ones, in default.yaml", () => {
    const text = readFileSync(join(repoRoot, "packages/core/templates/rules/default.yaml"), "utf8");
    for (const literal of regexLiterals(text)) {
      const result = translatePythonRegex(literal);
      expect(result.ok, `${literal}: ${result.ok ? "" : result.message}`).toBe(true);
      expect(compilePythonRegex(literal).ok).toBe(true);
    }
  });

  it("finds the commented examples in default.yaml", () => {
    const text = readFileSync(join(repoRoot, "packages/core/templates/rules/default.yaml"), "utf8");
    const literals = regexLiterals(text);
    expect(literals).toEqual(
      expect.arrayContaining([
        "(?i)\\bgo\\b",
        "(?i)vulnerability",
        "^iteration-\\d+$",
        "^sprint-\\d+$",
        "^iteration-\\d+::verify$",
        "^qa::.+$",
      ]),
    );
  });
});
