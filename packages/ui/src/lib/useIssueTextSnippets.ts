import { useEffect, useState } from "react";
import { fetchIssueTextSnippets } from "./api";
import { hasDescriptionTerm } from "./search";

const NO_SNIPPETS: ReadonlyMap<number, string> = new Map();

interface Answer {
  query: string;
  snippets: ReadonlyMap<number, string>;
}

/**
 * Description snippets of `query` for the issues `ids` (the rows on screen),
 * keyed by issue id. A request is sent when `query`, the ids (compared by
 * value), or `dataVersion` change, and only for a query with a searchable
 * term. The previous snippets stay while only the ids change, so paging does
 * not make rows blink; a new query drops them. An answer for an older request
 * is dropped and a failed request leaves the current snippets.
 */
export function useIssueTextSnippets(
  query: string,
  ids: readonly number[],
  dataVersion = "",
): ReadonlyMap<number, string> {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const idsKey = ids.join(",");
  const active = idsKey !== "" && hasDescriptionTerm(query);

  useEffect(() => {
    if (!active) {
      setAnswer(null);
      return undefined;
    }
    let current = true;
    fetchIssueTextSnippets(query, idsKey.split(",").map(Number)).then(
      (result) => {
        if (current) {
          setAnswer({ query, snippets: new Map(result.snippets.map((item) => [item.id, item.snippet])) });
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [query, idsKey, dataVersion, active]);

  return active && answer !== null && answer.query === query ? answer.snippets : NO_SNIPPETS;
}
