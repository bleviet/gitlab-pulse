import { it } from "vitest";

import type { Target } from "./servers.js";

/**
 * Marks a documented difference. On `differing` the test body is expected to
 * fail (`it.fails`), so the suite stays green while the difference exists and
 * turns red the moment it is resolved, at which point the marker must be
 * removed. On every other target the test runs as a normal contract test.
 * Each use is listed under "Known differences" in README.md.
 */
export function itKnownDifference(target: Target, differing: Target): typeof it {
  return target === differing ? (it.fails as typeof it) : it;
}
