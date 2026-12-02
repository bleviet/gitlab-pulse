import { parseSnippet } from "../lib/snippet";

/**
 * The excerpt of a description that matched the search, hits highlighted;
 * `marker` puts "in description" in front of it (the row was found only there).
 */
export function IssueSnippet({ snippet = "", marker = false }: { snippet?: string; marker?: boolean }) {
  return (
    <div className="issue-snippet">
      {marker && <span className="issue-desc-marker">in description</span>}
      {parseSnippet(snippet).map((part, index) =>
        part.mark ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
      )}
    </div>
  );
}
