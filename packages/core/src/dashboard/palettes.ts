/**
 * Semantic color palette and priority-order resolution from YAML rules. Port
 * of `app/dashboard/palettes.py`.
 */

import type { DomainRule } from "../rules/index.js";
import { defaultRule } from "../rules/index.js";
import type { ThemePalettes } from "./types.js";

const SEMANTIC_LIGHT: Readonly<Record<string, string>> = {
  bug: "#b51c3c",
  feature: "#1a7a62",
  task: "#005e9e",
  epic: "#8a0ea8",
  active: "#1a7a62",
  waiting: "#b06000",
  completed: "#8a0ea8",
  stale: "#b51c3c",
  opened: "#005e9e",
  closed: "#1a7a62",
  primary: "#ff512f",
  accent: "#006ea3",
  neutral: "#3d5370",
  critical: "#F43F5E",
  high: "#FB923C",
  medium: "#FBBF24",
  low: "#1a7a62",
  unset: "#3d5370",
  p1: "#b51c3c",
  p2: "#b06000",
  p3: "#1a7a62",
  ms_complete: "#006ea3",
  ms_incomplete: "#b06000",
  ms_on_track: "#1a7a62",
  ms_overdue: "#b51c3c",
  ms_highlight: "#b06000",
  ms_unscheduled: "#4f6585",
  now_marker: "#dd2476",
};

const SEMANTIC_DARK: Readonly<Record<string, string>> = {
  bug: "#f5576c",
  feature: "#56d4b0",
  task: "#4facfe",
  epic: "#c76bff",
  active: "#56d4b0",
  waiting: "#f4a44a",
  completed: "#c76bff",
  stale: "#f5576c",
  opened: "#4facfe",
  closed: "#56d4b0",
  primary: "#ff512f",
  accent: "#00f2fe",
  neutral: "#7a8fa8",
  critical: "#e06565",
  high: "#e88236",
  medium: "#f4a44a",
  low: "#56d4b0",
  unset: "#7a8fa8",
  p1: "#dd2476",
  p2: "#f4a44a",
  p3: "#56d4b0",
  ms_complete: "#00f2fe",
  ms_incomplete: "#f4a44a",
  ms_on_track: "#56d4b0",
  ms_overdue: "#f5576c",
  ms_highlight: "#f4a44a",
  ms_unscheduled: "#9fb2cc",
  now_marker: "#dd2476",
};

/** Copies of the built-in light and dark semantic color maps. */
export function defaultPalettes(): { light: Record<string, string>; dark: Record<string, string> } {
  return { light: { ...SEMANTIC_LIGHT }, dark: { ...SEMANTIC_DARK } };
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lower-cased, trimmed keys of a mapping; non-string values are dropped. */
function normalizeColorMapping(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (isMapping(value)) {
    for (const [key, color] of Object.entries(value)) {
      if (typeof color === "string") {
        result[key.trim().toLowerCase()] = color;
      }
    }
  }
  return result;
}

/**
 * Returns the rule set that applies to all projects without their own.
 *
 * Prefers the rule set registered for "all other projects" (key 0), then one
 * whose team is `default`, then the first rule set. Null when there are none.
 */
export function findDefaultRule(rules: ReadonlyMap<number, DomainRule>): DomainRule | null {
  const global = rules.get(0);
  if (global !== undefined) {
    return global;
  }
  for (const rule of rules.values()) {
    if (rule.team === "default") {
      return rule;
    }
  }
  return rules.values().next().value ?? null;
}

/** Resolves light/dark semantic color maps and the priority order from the rules. */
export function resolvePalettes(rules: ReadonlyMap<number, DomainRule>): ThemePalettes {
  const light = { ...SEMANTIC_LIGHT };
  const dark = { ...SEMANTIC_DARK };

  const overrides = (findDefaultRule(rules) ?? defaultRule()).colors;
  const globalOverrides: Record<string, string> = {};
  const lightOverrides: Record<string, string> = {};
  const darkOverrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const keyLower = key.trim().toLowerCase();
    if (keyLower === "light") {
      Object.assign(lightOverrides, normalizeColorMapping(value));
    } else if (keyLower === "dark") {
      Object.assign(darkOverrides, normalizeColorMapping(value));
    } else if (keyLower === "global") {
      Object.assign(globalOverrides, normalizeColorMapping(value));
    } else if (typeof value === "string") {
      globalOverrides[keyLower] = value;
    }
  }
  Object.assign(light, globalOverrides, lightOverrides);
  Object.assign(dark, globalOverrides, darkOverrides);

  const priorityOrder: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules.values()) {
    for (const name of rule.classification.get("priority")?.keys() ?? []) {
      if (!seen.has(name)) {
        seen.add(name);
        priorityOrder.push(name);
      }
    }
  }

  return { light, dark, priority_order: priorityOrder };
}
