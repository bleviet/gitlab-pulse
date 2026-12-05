import type { MouseEventHandler, ReactNode, Ref } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { LIST_PAGE_SIZES, type Paging } from "../lib/listTable";

/** The search box of a list. */
export function ListSearch({
  label,
  value,
  onChange,
  inputRef,
  onSubmit,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
  /** Enter: true when the keyboard went to the results, which leaves the box. */
  onSubmit?: () => boolean;
}) {
  return (
    <div className="insights-search list-search">
      <Search size={14} className="insights-search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder="Search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          // Escape leaves the box (and does not clear it, as a search field does by itself); Enter goes to the results.
          if (e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Enter" && onSubmit?.()) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

/** A select that narrows a list; the first option, `allLabel`, means no narrowing. */
export function ListSelect({
  label,
  allLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select className="list-select" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{allLabel}</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

interface ListPanelFrameProps {
  /** The name of the list, for assistive technology. */
  label: string;
  /** First in the toolbar: the switch between the lists. */
  controls: ReactNode;
  /** The count of rows, and what narrows them; on the left of the pager row. */
  summary: ReactNode;
  /** The search and the selects, on the right of the controls row. */
  filters: ReactNode;
  paging: Paging;
  /** A short muted line under the toolbar. */
  note?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  /** What a screen reader says for the row under the keyboard cursor. */
  announcement?: string;
  onBodyClick?: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}

/** The toolbar, pager and scrolling body that the merge request and to-do tables share with the issue panel. */
export function ListPanelFrame({ label, controls, summary, filters, paging, note, bodyRef, announcement, onBodyClick, children }: ListPanelFrameProps) {
  return (
    <section className="issue-panel" aria-label={label}>
      <div className="settings-visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div className="issue-panel-sticky-head">
        <div className="issue-toolbar-row issue-toolbar-row--controls">
          <div className="analytics-bar-left">{controls}</div>
          <div className="analytics-bar-right">{filters}</div>
        </div>
        <div className="issue-toolbar-row issue-toolbar-row--status">
          <div className="analytics-bar-left">{summary}</div>
          <div className="issue-pager">
            <div className="insights-segmented compact" role="group" aria-label="Rows per page">
              {LIST_PAGE_SIZES.map((size) => (
                <button key={size} type="button" aria-pressed={paging.size === size} onClick={() => paging.setSize(size)}>
                  {size}
                </button>
              ))}
            </div>
            <span className="issue-count-caption">
              {paging.total === 0 ? "0 of 0" : `${paging.start + 1}–${paging.stop} of ${paging.total.toLocaleString()}`}
            </span>
            {paging.pages > 1 && (
              <div className="list-pager-buttons">
                <button
                  type="button"
                  className="pager-btn"
                  aria-label="Previous page"
                  disabled={paging.page === 0}
                  onClick={() => paging.setPage(paging.page - 1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="pager-btn"
                  aria-label="Next page"
                  disabled={paging.page >= paging.pages - 1}
                  onClick={() => paging.setPage(paging.page + 1)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
        {note}
      </div>
      <div ref={bodyRef} className="issue-panel-body" tabIndex={-1} onClick={onBodyClick}>
        {children}
      </div>
    </section>
  );
}
