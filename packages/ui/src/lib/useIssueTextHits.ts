import { useEffect, useState } from "react";
import { searchIssueText } from "./api";
import { hasDescriptionTerm } from "./search";

const DEBOUNCE_MS = 250;
const NO_HITS: ReadonlyMap<number, string> = new Map();

/**
 * Description hits of `query` (issue id to snippet, best match first). The
 * request is sent once typing pauses and again when `dataVersion` changes
 * (the dashboard was reloaded). The previous hits stay until the new answer
 * arrives, so refining a query does not make rows blink; an answer for an
 * older query is dropped, and a failed request leaves the search on the issue
 * fields alone. A query without a searchable term has no hits at once.
 */
export function useIssueTextHits(query: string, dataVersion = ""): ReadonlyMap<number, string> {
  const [hits, setHits] = useState<ReadonlyMap<number, string>>(NO_HITS);
  const searchable = hasDescriptionTerm(query);

  useEffect(() => {
    if (!searchable) {
      setHits(NO_HITS);
      return undefined;
    }
    let current = true;
    const timer = setTimeout(() => {
      searchIssueText(query).then(
        (result) => {
          if (current) setHits(new Map(result.hits.map((hit) => [hit.id, hit.snippet])));
        },
        () => undefined,
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, searchable, dataVersion]);

  return searchable ? hits : NO_HITS;
}
