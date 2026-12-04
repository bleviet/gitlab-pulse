import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, ChevronUp, Columns3, GripVertical, X } from "lucide-react";
import { downloadTextFile } from "../lib/ruleFile";
import {
  COLUMN_CATALOG,
  moveColumn,
  moveColumnTo,
  parseLayout,
  serializeLayout,
  toggleColumn,
  type ColumnId,
  type TableLayout,
} from "../lib/tableColumns";

interface ColumnPickerProps {
  layout: TableLayout;
  onChange: (layout: TableLayout) => void;
  onReset: () => void;
}

const POPOVER_WIDTH = 380;
const EDGE = 12;
const GAP = 8;
/** Room the popover needs to be usable: the head, a few rows and the footer. */
const MIN_ROOM = 260;
/** While dragging this close to an end of the list, it scrolls by `SCROLL_STEP` per frame. */
const SCROLL_ZONE = 24;
const SCROLL_STEP = 6;
const LAYOUT_FILE = "insights-table-columns.json";

/**
 * Fixed to the window beside the button, so the panel's clipping does not cut it and a narrow or short
 * window fits it: below when there is room, else above, and no taller than that room (the list scrolls, the
 * footer stays). With little room on both sides it fills the window and may overlap the button. The top bar
 * is drawn over the popover, so the window starts below it.
 */
export function placePopover(trigger: HTMLElement, popoverWidth = POPOVER_WIDTH): CSSProperties {
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(popoverWidth, window.innerWidth - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(rect.right - width, window.innerWidth - width - EDGE));
  const barBottom = document.querySelector(".insights-topbar")?.getBoundingClientRect().bottom ?? 0;
  const ceiling = Math.max(0, barBottom) + EDGE;
  const below = window.innerHeight - rect.bottom - GAP - EDGE;
  const above = rect.top - GAP - ceiling;
  const room = window.innerHeight - ceiling - EDGE;
  if (Math.max(below, above) < MIN_ROOM) return { top: ceiling, left, width, maxHeight: room };
  // The limits also hold when the page scrolls the button out of the window.
  if (below >= MIN_ROOM) {
    return { top: Math.max(ceiling, rect.bottom + GAP), left, width, maxHeight: Math.min(below, room) };
  }
  // `.scope-popover` sets a top, which would win over the bottom.
  const bottom = Math.max(EDGE, window.innerHeight - rect.top + GAP);
  return { top: "auto", bottom, left, width, maxHeight: Math.min(above, room) };
}

export function ColumnPicker({ layout, onChange, onReset }: ColumnPickerProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const [dragId, setDragId] = useState<ColumnId | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The move that further clicks at this spot repeat, until the mouse leaves it. */
  const [repeat, setRepeat] = useState<{ id: ColumnId; direction: -1 | 1; x: number; y: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const focusAfterMove = useRef<{ id: ColumnId; direction: -1 | 1 } | null>(null);
  const latest = useRef({ layout, onChange });
  latest.current = { layout, onChange };

  const specOf = new Map(COLUMN_CATALOG.map((column) => [column.id, column]));

  useEffect(() => {
    if (!open) return;
    const place = () => {
      if (triggerRef.current) setPlacement(placePopover(triggerRef.current));
    };
    const onPointerDown = (e: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Taken, so the list keys do not also hide the list cursor with this Escape.
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && anchorRef.current?.contains(e.target))) place();
    };
    place();
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  // While the grip is held, the row under the pointer decides where the column goes.
  useEffect(() => {
    const list = listRef.current;
    if (dragId === null || !list) return;
    let pointerY: number | null = null;
    let frame = 0;
    const reorder = (clientY: number) => {
      const view = list.getBoundingClientRect();
      const y = Math.min(Math.max(clientY, view.top), view.bottom);
      const rows = Array.from(list.querySelectorAll("li[data-column-id]"));
      const from = rows.findIndex((row) => row.getAttribute("data-column-id") === dragId);
      const dragged = rows[from];
      if (!dragged) return;
      // How far the pointer must be into a neighbour to pass it: the smaller of both heights, so that rows
      // of different heights do not flip back and forth.
      const height = dragged.getBoundingClientRect().height;
      const passes = (row: Element | undefined, up: boolean): boolean => {
        if (!row) return false;
        const other = row.getBoundingClientRect();
        const depth = Math.min(height, other.height);
        return up ? y < other.top + depth : y > other.bottom - depth;
      };
      let target = from;
      while (passes(rows[target - 1], true)) target--;
      if (target === from) while (passes(rows[target + 1], false)) target++;
      if (target === from) return;
      const { layout: current, onChange: change } = latest.current;
      change(moveColumnTo(current, dragId, target));
    };
    const onPointerMove = (e: PointerEvent) => {
      pointerY = e.clientY;
      reorder(pointerY);
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (pointerY === null) return;
      const view = list.getBoundingClientRect();
      const before = list.scrollTop;
      if (pointerY < view.top + SCROLL_ZONE) list.scrollTop -= SCROLL_STEP;
      else if (pointerY > view.bottom - SCROLL_ZONE) list.scrollTop += SCROLL_STEP;
      if (list.scrollTop !== before) reorder(pointerY);
    };
    frame = requestAnimationFrame(scroll);
    const end = () => setDragId(null);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
    };
  }, [dragId]);

  // A moved row is re-rendered in place: keep the focus on its button, or on the other one if it is now disabled.
  useLayoutEffect(() => {
    const pending = focusAfterMove.current;
    if (!pending) return;
    focusAfterMove.current = null;
    const row = listRef.current?.querySelector(`[data-column-id="${pending.id}"]`);
    const same = row?.querySelector<HTMLButtonElement>(`[data-move="${pending.direction}"]`);
    const other = row?.querySelector<HTMLButtonElement>(`[data-move="${-pending.direction}"]`);
    (same?.disabled ? other : same)?.focus();
  }, [layout]);

  const move = (id: ColumnId, direction: -1 | 1) => {
    const next = moveColumn(layout, id, direction);
    if (next === layout) return;
    focusAfterMove.current = { id, direction };
    onChange(next);
  };

  // The button moves away with its row, so a mouse click leaves a target under the pointer that repeats the move.
  const moveByClick = (e: ReactMouseEvent, id: ColumnId, direction: -1 | 1) => {
    move(id, direction);
    const byKeyboard = e.detail === 0;
    const byTouch = "pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "touch";
    if (!byKeyboard && !byTouch) setRepeat({ id, direction, x: e.clientX, y: e.clientY });
  };

  const save = () => {
    setError(null);
    downloadTextFile(LAYOUT_FILE, serializeLayout(layout), "application/json").catch(() =>
      setError("The layout could not be saved."),
    );
  };

  const restore = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    // Cleared so that choosing the same file again fires a change.
    input.value = "";
    if (!file) return;
    setError(null);
    let parsed: TableLayout | null = null;
    try {
      parsed = parseLayout(await file.text());
    } catch {
      parsed = null;
    }
    if (parsed === null) {
      setError("This file is not a saved column layout.");
      return;
    }
    onChange(parsed);
  };

  return (
    <div ref={anchorRef} className="column-picker-anchor">
      <button
        ref={triggerRef}
        type="button"
        className={`insights-icon-btn insights-toggle-btn${open ? " active" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setError(null);
          setRepeat(null);
          setOpen((v) => !v);
        }}
      >
        <Columns3 size={14} aria-hidden="true" />
        <span>Columns</span>
      </button>

      {open && (
        <div
          className="scope-popover column-picker-popover"
          role="dialog"
          aria-label="Table columns"
          style={placement}
        >
          <div className="scope-popover-head">
            <span className="insights-panel-title">Columns</span>
            <button
              type="button"
              className="insights-icon-btn rule-popover-close"
              aria-label="Close columns"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <X size={12} />
            </button>
          </div>

          <ul ref={listRef} className={`column-picker-list${dragId ? " dragging" : ""}`}>
            <li className="column-picker-row">
              <span className="column-picker-grip placeholder" aria-hidden="true" />
              <div className="column-picker-text">
                <label className="column-picker-check">
                  <input type="checkbox" checked disabled aria-describedby="column-hint-title" />
                  <span>Title</span>
                </label>
                <span id="column-hint-title" className="column-picker-hint">
                  Always shown
                </span>
              </div>
            </li>
            {layout.map(({ id, visible }, index) => {
              const spec = specOf.get(id);
              const label = spec?.label ?? id;
              return (
                <li
                  key={id}
                  className={`column-picker-row${dragId === id || repeat?.id === id ? " is-dragged" : ""}`}
                  data-column-id={id}
                >
                  <span
                    className="column-picker-grip"
                    aria-hidden="true"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      setDragId(id);
                    }}
                  >
                    <GripVertical size={14} />
                  </span>
                  <div className="column-picker-text">
                    <label className="column-picker-check">
                      <input
                        type="checkbox"
                        checked={visible}
                        aria-describedby={spec?.hint ? `column-hint-${id}` : undefined}
                        onChange={() => onChange(toggleColumn(layout, id))}
                      />
                      <span>{label}</span>
                    </label>
                    {spec?.hint && (
                      <span id={`column-hint-${id}`} className="column-picker-hint">
                        {spec.hint}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="column-picker-move"
                    data-move="-1"
                    aria-label={`Move ${label} up`}
                    disabled={index === 0}
                    onClick={(e) => moveByClick(e, id, -1)}
                  >
                    <ChevronUp size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="column-picker-move"
                    data-move="1"
                    aria-label={`Move ${label} down`}
                    disabled={index === layout.length - 1}
                    onClick={(e) => moveByClick(e, id, 1)}
                  >
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>

          {repeat && (
            <div
              className="column-picker-repeat"
              aria-hidden="true"
              style={{ left: repeat.x, top: repeat.y }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => move(repeat.id, repeat.direction)}
              onPointerLeave={() => setRepeat(null)}
              onWheel={() => setRepeat(null)}
            />
          )}

          {error && (
            <p className="settings-error-text" role="alert">
              {error}
            </p>
          )}

          <div className="column-picker-foot">
            <button
              type="button"
              className="insights-btn-secondary"
              onClick={() => {
                setError(null);
                onReset();
              }}
            >
              Reset to default
            </button>
            <button type="button" className="insights-btn-secondary" onClick={save}>
              Save to file
            </button>
            <button type="button" className="insights-btn-secondary" onClick={() => fileRef.current?.click()}>
              Restore from file
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="settings-visually-hidden"
              tabIndex={-1}
              aria-label="Column layout file"
              onChange={(e) => void restore(e.target)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
