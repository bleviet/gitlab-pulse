import type { KeyboardEvent } from "react";
import { matchCountLabel } from "../lib/jump";

interface IssueJumpPromptProps {
  query: string;
  matchCount: number;
  /** The letter on each labelled issue, by issue id. */
  labels: ReadonlyMap<number, string>;
  onQueryChange: (query: string) => void;
  /** A label was typed: jump to that issue. */
  onPick: (issueId: number) => void;
  /** Enter: jump to the first match at or after the cursor. */
  onSubmit: () => void;
  onClose: () => void;
}

/** The "Jump to" prompt docked under the issue list. It handles its own keys, so the global keymap stays out. */
export function IssueJumpPrompt({
  query,
  matchCount,
  labels,
  onQueryChange,
  onPick,
  onSubmit,
  onClose,
}: IssueJumpPromptProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    for (const [id, label] of labels) {
      if (label === event.key) {
        event.preventDefault();
        onPick(id);
        return;
      }
    }
  };

  return (
    <div className="issue-jump" role="search">
      <label className="issue-jump-field">
        <span className="issue-jump-title">Jump to</span>
        <input
          type="text"
          className="issue-jump-input"
          aria-label="Jump to an issue"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onClose}
        />
      </label>
      <span className="issue-jump-count" role="status">
        {query === "" ? "" : matchCountLabel(matchCount)}
      </span>
      <span className="issue-jump-hint">Enter: first · letter: jump · Esc</span>
    </div>
  );
}
