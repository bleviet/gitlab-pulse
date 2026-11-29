import type { RuleSetItem } from "./types";

export interface LoadErrorItem {
  file: string;
  /** The rule set name, the file name without `.yaml`. */
  name: string;
  /** False when the file could not be parsed, so it is not among the rule sets. */
  readable: boolean;
  text: string;
}

const MAX_REASON_LENGTH = 240;

function tidy(reason: string): string {
  const flat = reason.replace(/\s+/g, " ").trim();
  return flat.length > MAX_REASON_LENGTH ? `${flat.slice(0, MAX_REASON_LENGTH)}…` : flat;
}

/**
 * One line per rule file the server reports in `load_errors`. A file that
 * cannot be parsed is ignored; a file that parses but is listed shares a
 * project with another file or is a second "all other projects" file, and the
 * server already words that case in full.
 */
export function describeLoadErrors(
  loadErrors: Record<string, string>,
  ruleSets: readonly RuleSetItem[],
): LoadErrorItem[] {
  const parsed = new Set(ruleSets.map((r) => `${r.name}.yaml`));
  return Object.entries(loadErrors).map(([file, reason]) => {
    const readable = parsed.has(file);
    const why = tidy(reason);
    return {
      file,
      name: file.replace(/\.yaml$/, ""),
      readable,
      text: readable
        ? why
        : `${file} could not be read and is ignored${why === "" ? "." : `: ${why}`}`,
    };
  });
}
