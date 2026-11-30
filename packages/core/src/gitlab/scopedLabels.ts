/**
 * GitLab scoped labels: `scope::value`. The scope is everything before the
 * last `::`, so `a::b::c` has scope `a::b`. Both parts must be non-empty;
 * anything else is an ordinary label.
 */

const SEPARATOR = "::";

export function labelScope(name: string): string | null {
  const at = name.lastIndexOf(SEPARATOR);
  if (at <= 0 || at + SEPARATOR.length >= name.length) return null;
  return name.slice(0, at);
}

/**
 * The labels in `current` that adding `add` replaces: those sharing a scope
 * with an added scoped label, other than the added labels themselves. GitLab
 * enforces one label per scope only on paid tiers, so Pulse does it for all.
 */
export function replacedScopedLabels(
  current: readonly string[],
  add: readonly string[],
): string[] {
  const scopes = new Set(add.map(labelScope).filter((scope): scope is string => scope !== null));
  if (scopes.size === 0) return [];
  return current.filter((name) => {
    const scope = labelScope(name);
    return scope !== null && scopes.has(scope) && !add.includes(name);
  });
}
