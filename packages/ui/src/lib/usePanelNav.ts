import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useCommandHandler } from "./vimKeys";

export type PanelId = "releases" | "mix" | "workflow" | "velocity" | "quality" | "unscheduled";

const ITEM_SELECTOR = "[data-panel-item]";
const CURSOR_ATTRIBUTE = "data-panel-cursor";
const FOCUS_ATTRIBUTE = "data-panel-focus";

interface UsePanelNavOptions {
  /** The panels in screen order, which is also their number (the first is 1). */
  order: readonly PanelId[];
  /** The panels that need the charts shown; the others are on screen while the charts are hidden. */
  chartPanels: ReadonlySet<PanelId>;
  chartsVisible: boolean;
  enabled: boolean;
  rootRef: RefObject<HTMLElement | null>;
  onShowCharts: () => void;
  onActiveChange?: (active: boolean) => void;
}

/** What the screen reader hears for an item. */
function itemLabel(item: Element): string {
  return (
    item.getAttribute("data-panel-label") ??
    item.getAttribute("aria-label") ??
    item.textContent?.trim() ??
    ""
  );
}

function isOn(item: Element): boolean {
  return item.getAttribute("aria-pressed") === "true";
}

/** A panel can name the item its cursor starts on when no filter is on, e.g. the latest day of a time chart. */
function isDefault(item: Element): boolean {
  return item.hasAttribute("data-panel-default");
}

/** A chart item is activated the way the mouse does it, so the filter logic stays in the chart handlers. */
function click(item: Element): void {
  item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/**
 * Keyboard focus for the chart panels. The number keys focus a panel, `j`/`k`/`h`/`l` move an item
 * cursor over the elements marked `data-panel-item` in DOM order, Space clicks the item, Enter
 * clicks it unless its filter is on and returns to the list. The panels are the elements marked
 * `data-panel="<id>"`. Returns the active panel and the text for the live region.
 */
export function usePanelNav({
  order,
  chartPanels,
  chartsVisible,
  enabled,
  rootRef,
  onShowCharts,
  onActiveChange,
}: UsePanelNavOptions): { active: PanelId | null; announcement: string } {
  const [active, setActive] = useState<PanelId | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const cursor = useRef(0);
  // Read by the focus listeners, which must only ever end the panel mode, never start it.
  const activeRef = useRef<PanelId | null>(null);
  const activate = (id: PanelId | null) => {
    activeRef.current = id;
    setActive(id);
  };
  const pending = useRef<PanelId | null>(null);
  const lastPanel = useRef<PanelId | null>(null);

  const panelElement = (id: PanelId): HTMLElement | null =>
    rootRef.current?.querySelector<HTMLElement>(`[data-panel="${id}"]`) ?? null;

  const itemsOf = (id: PanelId): Element[] => [...(panelElement(id)?.querySelectorAll(ITEM_SELECTOR) ?? [])];

  const markCursor = (id: PanelId | null, announce: boolean) => {
    rootRef.current?.querySelectorAll(`[${CURSOR_ATTRIBUTE}]`).forEach((el) => el.removeAttribute(CURSOR_ATTRIBUTE));
    if (id === null) {
      rootRef.current?.querySelectorAll(`[${FOCUS_ATTRIBUTE}]`).forEach((el) => el.removeAttribute(FOCUS_ATTRIBUTE));
      return;
    }
    const items = itemsOf(id);
    const item = items[Math.min(cursor.current, items.length - 1)];
    if (!item) return;
    item.setAttribute(CURSOR_ATTRIBUTE, "");
    if (announce) setAnnouncement(itemLabel(item));
  };

  const focusPanel = (id: PanelId) => {
    const element = panelElement(id);
    if (!element) return;
    const items = itemsOf(id);
    const on = items.findIndex(isOn);
    cursor.current = on >= 0 ? on : Math.max(0, items.findIndex(isDefault));
    lastPanel.current = id;
    activate(id);
    markCursor(id, true);
    // Switching panels with a digit: only the new panel carries the keyboard outline.
    rootRef.current?.querySelectorAll(`[${FOCUS_ATTRIBUTE}]`).forEach((el) => el.removeAttribute(FOCUS_ATTRIBUTE));
    element.setAttribute(FOCUS_ATTRIBUTE, "");
    element.focus();
  };

  /** Back to the list: the panel loses focus and its cursor. */
  const leave = () => {
    markCursor(null, false);
    activate(null);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.dataset.panel) focused.blur();
  };

  /** Focuses the panel; the charts are shown first when it needs them and they are hidden. */
  const enter = (target: PanelId) => {
    if (!chartsVisible && chartPanels.has(target)) {
      pending.current = target;
      onShowCharts();
    } else {
      focusPanel(target);
    }
  };

  useCommandHandler((id, key) => {
    switch (id) {
      case "panel.focus": {
        const target = order[Number(key) - 1];
        if (!target) return false;
        enter(target);
        return true;
      }
      // Ctrl+h from the list: the panel used last, else the first.
      case "panel.enter": {
        const last = lastPanel.current;
        const target = last !== null && order.includes(last) ? last : order[0];
        if (!target) return false;
        enter(target);
        return true;
      }
      case "list.focus":
      case "panel.leave":
        leave();
        return true;
      default:
        break;
    }
    if (active === null) return false;
    const items = itemsOf(active);
    switch (id) {
      case "panel.next":
      case "panel.prev": {
        if (items.length === 0) return true;
        cursor.current = Math.min(items.length - 1, Math.max(0, cursor.current + (id === "panel.next" ? 1 : -1)));
        markCursor(active, true);
        return true;
      }
      case "panel.toggle": {
        const item = items[Math.min(cursor.current, items.length - 1)];
        if (item) click(item);
        return true;
      }
      case "panel.apply": {
        const item = items[Math.min(cursor.current, items.length - 1)];
        if (item && !isOn(item)) click(item);
        leave();
        return true;
      }
      default:
        return false;
    }
  });

  // Charts that were hidden when their number key was pressed take focus once they are on screen.
  useEffect(() => {
    if (!chartsVisible || pending.current === null) return;
    const target = pending.current;
    pending.current = null;
    focusPanel(target);
  }, [chartsVisible]);

  // The cursor mark belongs to the elements, so it is put on again after the charts render.
  useEffect(() => {
    if (active !== null) markCursor(active, false);
  });

  useEffect(() => {
    onActiveChange?.(active !== null);
  }, [active, onActiveChange]);

  // The panel mode ends with its shortcuts, its panel (a layout change, hidden charts) or its number.
  useEffect(() => {
    if (active === null) return;
    if (!enabled || !order.includes(active) || !panelElement(active) || (!chartsVisible && chartPanels.has(active))) {
      markCursor(null, false);
      activate(null);
    }
  });

  // Focus that goes anywhere but the panel itself (a click, Tab, one of its own buttons) ends the panel mode.
  const sync = useCallback(() => {
    const focused = document.activeElement;
    if (activeRef.current !== null && focused instanceof HTMLElement && focused.dataset.panel === activeRef.current) return;
    if (activeRef.current === null) return;
    markCursor(null, false);
    activate(null);
  }, [rootRef]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    let timer: number | undefined;
    const onFocusOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, 0);
    };
    root.addEventListener("focusin", sync);
    root.addEventListener("focusout", onFocusOut);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener("focusin", sync);
      root.removeEventListener("focusout", onFocusOut);
    };
  }, [enabled, sync, rootRef]);

  return { active, announcement };
}
