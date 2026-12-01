import { parseSnippet } from "../lib/snippet";

/** The excerpt of a description that matched the search, hits highlighted. */
export function IssueSnippet({ snippet }: { snippet: string }) {
  return (
    <div className="issue-snippet">
      {parseSnippet(snippet).map((part, index) =>
        part.mark ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
      )}
    </div>
  );
}
