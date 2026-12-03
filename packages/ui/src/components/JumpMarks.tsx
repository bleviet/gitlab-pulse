import { splitHits } from "../lib/jump";

/** The text with the parts that match the jump query marked; plain text without a query. */
export function JumpText({ text, query }: { text: string; query: string }) {
  if (query === "") return <>{text}</>;
  return (
    <>
      {splitHits(text, query).map((part, index) =>
        part.hit ? (
          <mark key={index} className="jump-hit">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** The letter that picks an issue while the jump prompt is open. */
export function JumpBadge({ label }: { label: string }) {
  return (
    <kbd className="jump-label" aria-hidden="true">
      {label}
    </kbd>
  );
}
