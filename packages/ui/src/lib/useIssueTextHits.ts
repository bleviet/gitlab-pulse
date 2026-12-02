import { useEffect, useRef, useState } from "react";
import { searchIssueTextIds } from "./api";
import { hasDescriptionTerm } from "./search";

const DEBOUNCE_MS = 250;

export interface IssueTextHits {
  /** Ids of the issues whose description matches, best match first. */
  ids: readonly number[];
  /** The query these hits answer; it lags behind the typed query until the next answer. */
  query: string;
}

const NO_HITS: IssueTextHits = { ids: [], query: "" };

/**
 * The issues whose description matches `query` (ids, best match first) and
 * the query the answer belongs to. The
 * request is sent once typing pauses and again when `dataVersion` changes
 * (the dashboard was reloaded). At most one request is in flight: a query that
 * is due while one is pending waits, only the newest waiting query is kept,
 * and it is sent when the pending request settles if it is still the current
 * one. The previous hits stay until the new answer arrives, so refining a
 * query does not make rows blink; an answer for an older query is dropped, and
 * a failed request leaves the previous hits. A query without a searchable term
 * has no hits at once. Snippets are fetched separately
 * (`useIssueTextSnippets`) with the answered query, so they follow the hit
 * answers and not every keystroke, and only for the rows on screen.
 */
export function useIssueTextHits(query: string, dataVersion = ""): IssueTextHits {
  const [hits, setHits] = useState<IssueTextHits>(NO_HITS);
  const searchable = hasDescriptionTerm(query);
  const latest = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const busy = useRef(false);

  useEffect(
    () => () => {
      latest.current = null;
      pending.current = null;
    },
    [],
  );

  useEffect(() => {
    latest.current = searchable ? query : null;
    if (!searchable) {
      pending.current = null;
      setHits(NO_HITS);
      return undefined;
    }
    const send = (text: string): void => {
      busy.current = true;
      Promise.resolve()
        .then(() => searchIssueTextIds(text))
        .then(
          (result) => {
            if (latest.current === text) setHits({ ids: result.hits.map((hit) => hit.id), query: text });
          },
          () => undefined,
        )
        .then(() => {
          busy.current = false;
          const next = pending.current;
          pending.current = null;
          if (next !== null && next === latest.current) send(next);
        });
    };
    const timer = setTimeout(() => {
      if (busy.current) pending.current = query;
      else send(query);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, searchable, dataVersion]);

  return searchable ? hits : NO_HITS;
}
