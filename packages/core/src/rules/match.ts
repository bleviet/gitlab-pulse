/**
 * Text matchers shared by classification, contexts, stages, and validation.
 * Port of `app/processor/utils.py` (`match_text`, `has_any_label`).
 */

import { compilePythonRegex } from "./regex.js";

const REGEX_PREFIX = "regex:";
const CONTAINS_PREFIX = "contains:";
const EXACT_PREFIX = "exact:";

/**
 * Matches `text` against one pattern. `regex:` uses `re.search` semantics,
 * `contains:` is a case-sensitive substring test, `exact:` and unprefixed
 * patterns are case-sensitive equality. A `regex:` pattern that cannot be
 * translated never matches (Python swallows `re.error` the same way).
 */
export function matchText(text: string, pattern: string): boolean {
  if (pattern.startsWith(REGEX_PREFIX)) {
    const compiled = compilePythonRegex(pattern.slice(REGEX_PREFIX.length));
    return compiled.ok && compiled.regex.test(text);
  }
  if (pattern.startsWith(CONTAINS_PREFIX)) {
    return text.includes(pattern.slice(CONTAINS_PREFIX.length));
  }
  if (pattern.startsWith(EXACT_PREFIX)) {
    return text === pattern.slice(EXACT_PREFIX.length);
  }
  return text === pattern;
}

/** True when any label matches any of the target patterns. */
export function hasAnyLabel(
  labels: readonly string[],
  targets: readonly string[],
): boolean {
  return targets.some((target) =>
    labels.some((label) => matchText(label, target)),
  );
}
