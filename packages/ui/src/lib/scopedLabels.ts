/**
 * GitLab scoped labels, `scope::value`. The scope is everything before the
 * last `::` (`a::b::c` has scope `a::b` and value `c`). Both parts must be
 * non-empty; anything else is an ordinary label.
 */

export interface ScopedLabel {
  scope: string;
  value: string;
}

const SEPARATOR = "::";

export function splitScopedLabel(name: string): ScopedLabel | null {
  const at = name.lastIndexOf(SEPARATOR);
  if (at <= 0 || at + SEPARATOR.length >= name.length) return null;
  return { scope: name.slice(0, at), value: name.slice(at + SEPARATOR.length) };
}
