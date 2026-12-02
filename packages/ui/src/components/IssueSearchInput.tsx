import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { useCommandHandler } from "../lib/vimKeys";
import {
  buildSuggestions,
  removeToken,
  type SearchSuggestion,
  type SuggestionKind,
  type SuggestionSource,
} from "../lib/searchSuggestions";

interface IssueSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  source: SuggestionSource;
  /** An assignee, label or milestone was picked; `text` is the typed text without its token. */
  onPickField: (kind: Exclude<SuggestionKind, "text">, value: string, text: string) => void;
  /**
   * Enter on the search text (not on a field suggestion): returns true when the list took the
   * keyboard (the cursor is on its first result), so the box gives up the focus.
   */
  onSubmit?: () => boolean;
}

const KIND_LABELS: Record<Exclude<SuggestionKind, "text">, string> = {
  assignee: "Assignee",
  label: "Label",
  milestone: "Milestone",
};

export function IssueSearchInput({ value, onChange, source, onPickField, onSubmit }: IssueSearchInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const listId = useId();

  const suggestions = useMemo(() => buildSuggestions(value, source), [value, source]);
  const { options } = suggestions;
  const listOpen = open && options.length > 0;
  const activeIndex = active !== null && active < options.length ? active : suggestions.defaultIndex;

  const pick = (option: SearchSuggestion) => {
    setOpen(false);
    setActive(null);
    if (option.kind === "text" || suggestions.token === null) return;
    onPickField(option.kind, option.value, removeToken(value, suggestions.token, option.value));
  };

  const shortcut = useMemo(() => {
    const platform = typeof navigator !== "undefined" ? navigator.platform : "";
    return /Mac|iPhone|iPad/i.test(platform) ? "⌘K" : "Ctrl K";
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        // Ctrl/Cmd+K inserts a link in a Markdown field.
        if (event.target instanceof Element && event.target.closest("[data-markdown-editor]")) return;
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useCommandHandler((id) => {
    const input = inputRef.current;
    if (!input) return false;
    const prefix =
      id === "search.assignee" ? "@" : id === "search.label" ? "~" : id === "search.milestone" ? "%" : null;
    if (id === "search.focus") {
      input.focus();
      input.select();
      return true;
    }
    if (prefix === null) return false;
    const separator = value !== "" && !/\s$/.test(value) ? " " : "";
    input.focus();
    setOpen(true);
    setActive(null);
    onChange(`${value}${separator}${prefix}`);
    return true;
  });

  const expanded = focused || value.trim().length > 0;

  return (
    <div className={`insights-search ${expanded ? "expanded" : ""}`}>
      <Search size={14} className="insights-search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder="Search issues"
        aria-label="Search issues"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listOpen}
        aria-controls={listId}
        aria-activedescendant={listOpen ? `${listId}-${activeIndex}` : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
        }}
        onChange={(e) => {
          setActive(null);
          setOpen(true);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            if (listOpen) {
              e.preventDefault();
              setOpen(false);
            } else {
              inputRef.current?.blur();
            }
          } else if (e.key === "Tab") {
            setOpen(false);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (options.length === 0) return;
            e.preventDefault();
            if (!listOpen) {
              setOpen(true);
              return;
            }
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((activeIndex + step + options.length) % options.length);
          } else if (e.key === "Enter") {
            const option = listOpen ? options[activeIndex] : undefined;
            // A field suggestion becomes a chip and keeps the box for the next filter.
            if (option && option.kind !== "text") {
              e.preventDefault();
              pick(option);
              return;
            }
            e.preventDefault();
            setOpen(false);
            setActive(null);
            // The search text: go to the results, like vim's / and Enter. Without results the box stays.
            if (onSubmit?.()) inputRef.current?.blur();
          }
        }}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Search suggestions"
        className="insights-search-list"
        hidden={!listOpen}
      >
        {listOpen &&
          options.map((option, index) => (
            <li
              key={`${option.kind}:${option.value}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className="insights-search-option"
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setActive(index)}
              onClick={() => pick(option)}
            >
              {option.kind !== "text" && (
                <span className="insights-search-option-kind">{KIND_LABELS[option.kind]}</span>
              )}
              <span className="insights-search-option-value">
                {option.kind === "text" ? `Search text "${option.value}"` : option.value}
              </span>
            </li>
          ))}
      </ul>
      {!expanded && (
        <kbd className="insights-search-kbd" aria-hidden="true">
          {shortcut}
        </kbd>
      )}
      {value && (
        <button
          type="button"
          className="insights-search-clear"
          aria-label="Clear search"
          onClick={() => {
            setOpen(false);
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}
