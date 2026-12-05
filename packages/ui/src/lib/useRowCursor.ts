import { useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { halfPage, moveRows } from "./listCursor";
import type { Paging } from "./listTable";
import { useCommandHandler } from "./vimKeys";

interface RowCursorOptions<T extends { id: number }> {
  /** Every row of the list in display order, over all pages. */
  rows: readonly T[];
  paging: Paging;
  /** The keyboard shortcuts preference; the cursor is hidden while it is off. */
  enabled: boolean;
  /** The scrolling body of the list; its rows carry `data-row-id`. */
  bodyRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Enter, o or Space on the row under the cursor. */
  onOpen: (row: T) => void;
}

export interface RowCursor<T extends { id: number }> {
  /** The row under the cursor; null while the cursor is hidden or on a row of another page. */
  row: T | null;
  /** Whether the cursor is shown on a row of the page on screen, as of the last render. */
  isShown: () => boolean;
  /** Moves the cursor to `to` when it is still on `from`, as a key would. */
  moveCursorFrom: (from: number, to: number) => void;
  /** Enter in the search box: the cursor goes to the first row of the page. False when there is none. */
  submitSearch: () => boolean;
  /** A click on a row moves a shown cursor there, so j and k go on from the clicked row. */
  onBodyClick: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * The keyboard cursor of a table of rows with a pager (merge requests, to-dos): it stays hidden until a
 * key moves it, follows its row by id, and the existing list commands move it. Arrows, Space and the page
 * keys act only once it is shown, so they still scroll the page before.
 */
export function useRowCursor<T extends { id: number }>({
  rows,
  paging,
  enabled,
  bodyRef,
  searchRef,
  onOpen,
}: RowCursorOptions<T>): RowCursor<T> {
  const [cursorId, setCursorId] = useState<number | null>(null);
  const cursorRef = useRef(cursorId);
  cursorRef.current = cursorId;
  /** Set when a key moved the cursor, so that a reload of the data does not scroll the list. */
  const scrollToCursor = useRef(false);
  const cursorShown = enabled ? cursorId : null;
  // A cursor on another page (turned by the mouse) is not on screen: keys neither act on it nor read it out.
  const row =
    cursorShown === null ? null : (rows.slice(paging.start, paging.stop).find((item) => item.id === cursorShown) ?? null);
  const rowRef = useRef(row);
  rowRef.current = row;

  const moveCursor = (id: number) => {
    if (id !== cursorRef.current) scrollToCursor.current = true;
    setCursorId(id);
    // The keys must not meet a button that kept the focus after a click: Enter or Space would press it.
    const body = bodyRef.current;
    const active = document.activeElement;
    if (body && active instanceof HTMLElement && active !== body && body.contains(active)) {
      body.focus({ preventScroll: true });
    }
  };

  useEffect(() => {
    if (!enabled) setCursorId(null);
  }, [enabled]);

  // The cursor follows its row; a row that left the list (a filter, a refresh) takes the cursor with it.
  useEffect(() => {
    setCursorId((current) => (current !== null && !rows.some((item) => item.id === current) ? null : current));
  }, [rows]);

  // When the page size or the rows change under the cursor, the page follows it. A page turned by the user
  // is not undone: this runs only for those changes. It sets the page unconditionally because the page
  // reset of a filter change runs first in the same pass.
  useEffect(() => {
    if (cursorShown === null) return;
    const at = rows.findIndex((item) => item.id === cursorShown);
    if (at < 0) return;
    const page = Math.floor(at / paging.size);
    if (page !== paging.page) scrollToCursor.current = true;
    paging.setPage(page);
  }, [paging.size, rows]);

  useEffect(() => {
    if (cursorShown === null || !scrollToCursor.current) return;
    scrollToCursor.current = false;
    bodyRef.current?.querySelector(`[data-row-id="${cursorShown}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [cursorShown, paging.page]);

  useCommandHandler((id, key) => {
    if (id === "search.focus") {
      const input = searchRef.current;
      if (!input) return false;
      input.focus();
      input.select();
      return true;
    }
    if (rows.length === 0) return false;
    // Arrows, Space and the page keys scroll the page; they act only once the keyboard has put the cursor there.
    const scrolls =
      key === "ArrowDown" || key === "ArrowUp" || key === "PageDown" || key === "PageUp" || key === "Space";
    if (scrolls && row === null) return false;
    const lanes = [rows.slice(paging.start, paging.stop).map((item) => item.id)];

    switch (id) {
      case "move.down":
      case "move.up":
      case "move.halfDown":
      case "move.halfUp": {
        const distance = id === "move.halfDown" || id === "move.halfUp" ? halfPage(lanes, cursorShown) : 1;
        const next = moveRows(lanes, cursorShown, id === "move.down" || id === "move.halfDown" ? distance : -distance);
        if (next !== null) moveCursor(next);
        return true;
      }
      case "move.first":
      case "move.last": {
        // The whole list, not only the page on screen.
        const index = id === "move.first" ? 0 : rows.length - 1;
        const target = rows[index];
        if (!target) return true;
        moveCursor(target.id);
        paging.setPage(Math.floor(index / paging.size));
        return true;
      }
      case "page.next":
      case "page.prev": {
        const page = Math.min(paging.pages - 1, Math.max(0, paging.page + (id === "page.next" ? 1 : -1)));
        const first = rows[page * paging.size];
        if (page !== paging.page && first) {
          moveCursor(first.id);
          paging.setPage(page);
        }
        return true;
      }
      case "cursor.clear":
        if (cursorShown === null) return false;
        setCursorId(null);
        return true;
      case "issue.open":
        if (!row) return false;
        onOpen(row);
        return true;
      // Back from a chart panel: the cursor is shown where it was, on the first row when it was hidden.
      case "list.focus":
      case "panel.leave":
      case "panel.apply": {
        const target = row?.id ?? lanes[0]?.[0];
        if (target !== undefined) moveCursor(target);
        return true;
      }
      default:
        return false;
    }
  });

  return {
    row,
    isShown: () => rowRef.current !== null,
    submitSearch: () => {
      const first = enabled ? rows[paging.start] : undefined;
      if (!first) return false;
      moveCursor(first.id);
      return true;
    },
    onBodyClick: (event) => {
      if (cursorRef.current === null || !(event.target instanceof Element)) return;
      const id = Number(event.target.closest("[data-row-id]")?.getAttribute("data-row-id"));
      if (Number.isInteger(id) && id > 0) setCursorId(id);
    },
    moveCursorFrom: (from, to) => {
      if (cursorRef.current === from) moveCursor(to);
    },
  };
}
