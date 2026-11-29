/**
 * Translation of Python `re` patterns (as used in `regex:` rule matchers) to
 * JavaScript `RegExp`.
 *
 * The Python processor evaluates `re.search(pattern, text)` with no flags other
 * than those embedded in the pattern. The translation therefore targets
 * `search` semantics on a Unicode `RegExp` (`u` flag) and rewrites the
 * constructs whose meaning differs between the two engines:
 *
 * - `\d`, `\w`, `\b`, `\B` are Unicode-aware in Python 3 `str` patterns but
 *   ASCII-only in JavaScript.
 * - `.` excludes only `\n` in Python (JavaScript also excludes `\r`, U+2028,
 *   U+2029), `$` also matches before a trailing `\n`, and `^`/`$` in `(?m)`
 *   mode only treat `\n` as a line break.
 * - Python accepts escapes, lone `{`, `}`, `]` and `{,n}` quantifiers that a
 *   `u`-mode `RegExp` rejects.
 *
 * Constructs with no safe equivalent are rejected with a message; the caller
 * treats the pattern as never matching (Python does the same for patterns
 * `re` rejects).
 */

export type RegexTranslation =
  | { readonly ok: true; readonly source: string; readonly flags: string }
  | { readonly ok: false; readonly message: string };

export type CompiledRegex =
  | { readonly ok: true; readonly regex: RegExp }
  | { readonly ok: false; readonly message: string };

const WORD = "[\\p{L}\\p{N}_]";
const NOT_WORD = "[^\\p{L}\\p{N}_]";
const WORD_BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const NOT_WORD_BOUNDARY = `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`;

const SYNTAX_CHARS = "^$\\.*+?()[]{}|/";
const LEADING_FLAGS = /^\(\?([aiLmsux]+)\)/;
const QUANTIFIER = /^\{(\d*)(,(\d*))?\}/;
const ASCII_LETTER = /^[A-Za-z]$/;
const HEX_2 = /^[0-9a-fA-F]{2}/;
const HEX_4 = /^[0-9a-fA-F]{4}/;
const HEX_8 = /^[0-9a-fA-F]{8}/;

class Rejection extends Error {}

function reject(message: string): never {
  throw new Rejection(message);
}

function escapeLiteral(ch: string, inClass: boolean): string {
  if (SYNTAX_CHARS.includes(ch) || (inClass && ch === "-")) {
    return `\\${ch}`;
  }
  return ch;
}

function codePointLiteral(code: number): string {
  return `\\u{${code.toString(16)}}`;
}

/**
 * Translates one escape sequence. `i` points just past the backslash; returns
 * the JavaScript text and the index after the consumed escape.
 */
function translateEscape(
  p: string,
  i: number,
  inClass: boolean,
): { text: string; next: number } {
  if (i >= p.length) {
    reject("bad escape (end of pattern)");
  }
  const c = p.charAt(i);

  if (c >= "0" && c <= "9") {
    return translateNumericEscape(p, i, inClass);
  }

  if (ASCII_LETTER.test(c)) {
    switch (c) {
      case "a":
        return { text: "\\x07", next: i + 1 };
      case "b":
        return {
          text: inClass ? "\\x08" : WORD_BOUNDARY,
          next: i + 1,
        };
      case "B":
        if (inClass) {
          reject("\\B is not valid inside a character set");
        }
        return { text: NOT_WORD_BOUNDARY, next: i + 1 };
      case "d":
        return { text: "\\p{Nd}", next: i + 1 };
      case "D":
        return { text: "\\P{Nd}", next: i + 1 };
      case "w":
        return { text: inClass ? "_\\p{L}\\p{N}" : WORD, next: i + 1 };
      case "W":
        if (inClass) {
          reject("\\W inside a character set cannot be translated");
        }
        return { text: NOT_WORD, next: i + 1 };
      case "s":
      case "S":
      case "f":
      case "n":
      case "r":
      case "t":
      case "v":
        return { text: `\\${c}`, next: i + 1 };
      case "A":
        if (inClass) {
          reject("\\A is not valid inside a character set");
        }
        return { text: "^", next: i + 1 };
      case "Z":
        if (inClass) {
          reject("\\Z is not valid inside a character set");
        }
        return { text: "$", next: i + 1 };
      case "x": {
        const hex = HEX_2.exec(p.slice(i + 1, i + 3))?.[0];
        if (hex === undefined) {
          reject("incomplete escape \\x");
        }
        return { text: `\\x${hex}`, next: i + 3 };
      }
      case "u": {
        const hex = HEX_4.exec(p.slice(i + 1, i + 5))?.[0];
        if (hex === undefined) {
          reject("incomplete escape \\u");
        }
        return { text: `\\u${hex}`, next: i + 5 };
      }
      case "U": {
        const hex = HEX_8.exec(p.slice(i + 1, i + 9))?.[0];
        if (hex === undefined) {
          reject("incomplete escape \\U");
        }
        const code = Number.parseInt(hex, 16);
        if (code > 0x10ffff) {
          reject("bad escape \\U (code point out of range)");
        }
        return { text: codePointLiteral(code), next: i + 9 };
      }
      case "N":
        return reject("\\N{name} escapes are not supported");
      default:
        return reject(`bad escape \\${c}`);
    }
  }

  const cp = p.codePointAt(i) ?? 0;
  const ch = String.fromCodePoint(cp);
  return { text: escapeLiteral(ch, inClass), next: i + ch.length };
}

function translateNumericEscape(
  p: string,
  i: number,
  inClass: boolean,
): { text: string; next: number } {
  const c = p.charAt(i);
  const isOctal = (ch: string): boolean => ch >= "0" && ch <= "7";

  if (c === "0" || inClass) {
    if (!isOctal(c)) {
      reject(`bad escape \\${c}`);
    }
    let end = i + 1;
    while (end < p.length && end < i + 3 && isOctal(p.charAt(end))) {
      end += 1;
    }
    return {
      text: codePointLiteral(Number.parseInt(p.slice(i, end), 8)),
      next: end,
    };
  }

  const second = p.charAt(i + 1);
  const third = p.charAt(i + 2);
  if (isOctal(c) && isOctal(second) && isOctal(third)) {
    const code = Number.parseInt(p.slice(i, i + 3), 8);
    if (code > 0o377) {
      reject(`octal escape value \\${p.slice(i, i + 3)} outside of range 0-0o377`);
    }
    return { text: codePointLiteral(code), next: i + 3 };
  }

  const digits = second >= "0" && second <= "9" ? c + second : c;
  return { text: `(?:\\${digits})`, next: i + digits.length };
}

function translateClass(p: string, start: number): { text: string; next: number } {
  let i = start + 1;
  let out = "[";
  if (p.charAt(i) === "^") {
    out += "^";
    i += 1;
  }
  if (p.charAt(i) === "]") {
    out += "\\]";
    i += 1;
  }
  while (i < p.length) {
    const c = p.charAt(i);
    if (c === "]") {
      return { text: `${out}]`, next: i + 1 };
    }
    if (c === "\\") {
      const esc = translateEscape(p, i + 1, true);
      out += esc.text;
      i = esc.next;
    } else if (c === "[") {
      out += "\\[";
      i += 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return reject("unterminated character set");
}

interface GroupResult {
  readonly text: string;
  readonly next: number;
}

function translateGroup(p: string, i: number): GroupResult {
  if (p.charAt(i + 1) !== "?") {
    return { text: "(", next: i + 1 };
  }
  const rest = p.slice(i + 2);
  const head = rest.charAt(0);

  if (head === ":" || head === "=" || head === "!") {
    return { text: `(?${head}`, next: i + 3 };
  }
  if (rest.startsWith("<=") || rest.startsWith("<!")) {
    return { text: `(?${rest.slice(0, 2)}`, next: i + 4 };
  }
  if (rest.startsWith("P<")) {
    return { text: "(?<", next: i + 4 };
  }
  if (rest.startsWith("P=")) {
    const close = p.indexOf(")", i);
    if (close === -1) {
      reject("missing ), unterminated name");
    }
    const name = p.slice(i + 4, close);
    return { text: `\\k<${name}>`, next: close + 1 };
  }
  if (head === "#") {
    const close = p.indexOf(")", i);
    if (close === -1) {
      reject("missing ), unterminated comment");
    }
    return { text: "", next: close + 1 };
  }
  if (head === ">") {
    return reject("atomic groups (?>...) are not supported");
  }
  if (head === "(") {
    return reject("conditional groups (?(id)yes|no) are not supported");
  }
  if (head === "<") {
    return reject("(?<name>...) is not valid Python syntax; use (?P<name>...)");
  }
  if (/^[aiLmsux]*(-[imsx]*)?:/.test(rest)) {
    return reject("scoped inline flags (?flags:...) are not supported");
  }
  if (/^[aiLmsux]+\)/.test(rest)) {
    return reject("global inline flags must be at the start of the pattern");
  }
  return reject(`unknown extension (?${head}`);
}

interface Flags {
  ignoreCase: boolean;
  multiline: boolean;
  dotAll: boolean;
}

function readLeadingFlags(p: string): { flags: Flags; next: number } {
  const flags: Flags = { ignoreCase: false, multiline: false, dotAll: false };
  let i = 0;
  for (;;) {
    const m = LEADING_FLAGS.exec(p.slice(i));
    if (m === null) {
      return { flags, next: i };
    }
    for (const f of m[1] ?? "") {
      switch (f) {
        case "i":
          flags.ignoreCase = true;
          break;
        case "m":
          flags.multiline = true;
          break;
        case "s":
          flags.dotAll = true;
          break;
        case "u":
          break;
        case "x":
          return reject("verbose mode (?x) is not supported");
        default:
          return reject(`inline flag (?${f}) is not supported`);
      }
    }
    i += m[0].length;
  }
}

function translateBody(p: string, start: number, flags: Flags): string {
  let out = "";
  let i = start;
  let afterQuantifier = false;

  while (i < p.length) {
    const c = p.charAt(i);
    const wasAfterQuantifier = afterQuantifier;
    afterQuantifier = false;

    switch (c) {
      case "\\": {
        const esc = translateEscape(p, i + 1, false);
        out += esc.text;
        i = esc.next;
        break;
      }
      case "[": {
        const cls = translateClass(p, i);
        out += cls.text;
        i = cls.next;
        break;
      }
      case "(": {
        const group = translateGroup(p, i);
        out += group.text;
        i = group.next;
        break;
      }
      case ".":
        out += flags.dotAll ? "[^]" : "[^\\n]";
        i += 1;
        break;
      case "^":
        out += flags.multiline ? "(?<![^\\n])" : "^";
        i += 1;
        break;
      case "$":
        out += flags.multiline ? "(?![^\\n])" : "(?=\\n?$)";
        i += 1;
        break;
      case "*":
      case "+":
      case "?": {
        if (c === "+" && wasAfterQuantifier) {
          reject("possessive quantifiers are not supported");
        }
        out += c;
        i += 1;
        if (c !== "?" || !wasAfterQuantifier) {
          afterQuantifier = true;
          if (p.charAt(i) === "?") {
            out += "?";
            i += 1;
          }
        }
        break;
      }
      case "{": {
        const m = QUANTIFIER.exec(p.slice(i));
        if (m === null || m[0] === "{}") {
          out += "\\{";
          i += 1;
          break;
        }
        const lo = m[1] === "" ? "0" : (m[1] ?? "0");
        const hi = m[3];
        out += m[2] === undefined ? `{${lo}}` : `{${lo},${hi ?? ""}}`;
        i += m[0].length;
        afterQuantifier = true;
        if (p.charAt(i) === "?") {
          out += "?";
          i += 1;
        }
        break;
      }
      case "}":
        out += "\\}";
        i += 1;
        break;
      case "]":
        out += "\\]";
        i += 1;
        break;
      default:
        out += c;
        i += 1;
    }
  }
  return out;
}

/**
 * Translates a Python regex (the text after `regex:`) to a JavaScript
 * `RegExp` source and flags. Never throws.
 */
export function translatePythonRegex(pattern: string): RegexTranslation {
  try {
    const { flags, next } = readLeadingFlags(pattern);
    const source = translateBody(pattern, next, flags);
    return { ok: true, source, flags: flags.ignoreCase ? "iu" : "u" };
  } catch (error) {
    if (error instanceof Rejection) {
      return { ok: false, message: error.message };
    }
    throw error;
  }
}

const compiledCache = new Map<string, CompiledRegex>();

/** Translates and compiles a Python regex; results are cached per pattern. */
export function compilePythonRegex(pattern: string): CompiledRegex {
  const cached = compiledCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  const translation = translatePythonRegex(pattern);
  let result: CompiledRegex;
  if (!translation.ok) {
    result = translation;
  } else {
    try {
      result = {
        ok: true,
        regex: new RegExp(translation.source, translation.flags),
      };
    } catch (error) {
      result = {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
  compiledCache.set(pattern, result);
  return result;
}
