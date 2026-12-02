import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useCommandHandler } from "./vimKeys";

/** The sections of the issue drawer, in screen order. A section's number is its place in this list. */
export const DRAWER_SECTION_ORDER = ["description", "children", "linked", "development", "activity"] as const;
export type DrawerSection = (typeof DRAWER_SECTION_ORDER)[number];

export const DRAWER_SECTION_NUMBER: Record<DrawerSection, number> = {
  description: 1,
  children: 2,
  linked: 3,
  development: 4,
  activity: 5,
};

const SECTION_NOUN: Record<DrawerSection, string> = {
  description: "description",
  children: "child items",
  linked: "linked items",
  development: "development items",
  activity: "activity",
};

const CURSOR_ATTRIBUTE = "data-zone-cursor";
const ITEM_SELECTOR = "[data-zone-item]";
const REPLY_SELECTOR = "[data-zone-reply]";
const HEADINGS = "h1, h2, h3, h4, h5, h6";

/** `items` are the section's own items; `replies` are the replies of one activity thread. */
export type ZoneLevel = "items" | "replies";

export interface DrawerZone {
  section: DrawerSection;
  level: ZoneLevel;
}

interface UseDrawerZoneOptions {
  rootRef: RefObject<HTMLElement | null>;
  /** The open issue; the zone ends when it changes. */
  issueId: number;
  enabled: boolean;
  onNotify?: (text: string) => void;
}

const sectionOf = (key: string): DrawerSection | undefined =>
  DRAWER_SECTION_ORDER.find((section) => String(DRAWER_SECTION_NUMBER[section]) === key);

/** The items of a section in DOM order: marked rows, a thread's replies, or the description's headings (else its paragraphs). */
function listItems(root: HTMLElement, section: DrawerSection, level: ZoneLevel, threadKey: string | null): HTMLElement[] {
  const element = root.querySelector<HTMLElement>(`[data-drawer-section="${section}"]`);
  if (!element) return [];
  if (section === "description") {
    const body = element.querySelector<HTMLElement>(".gitlab-html");
    if (!body) return [];
    const headings = [...body.querySelectorAll<HTMLElement>(HEADINGS)];
    return headings.length > 0 ? headings : [...body.querySelectorAll<HTMLElement>("p")];
  }
  const items = [...element.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
  if (level === "items") return items;
  const thread = items.find((item) => item.dataset.zoneKey === threadKey);
  return thread ? [...thread.querySelectorAll<HTMLElement>(REPLY_SELECTOR)] : [];
}

/** What the screen reader hears for an item. */
function itemLabel(item: HTMLElement): string {
  if (item.dataset.zoneLabel) return item.dataset.zoneLabel;
  const text = (item.textContent ?? "").trim().replace(/\s+/g, " ");
  return /^H[1-6]$/.test(item.tagName) ? `Heading: ${text}` : `Paragraph: ${text.slice(0, 80)}`;
}

/**
 * The keyboard zone of the issue drawer. A number key enters a section, `j`/`k` move an item cursor
 * (`data-zone-cursor`, a token-based outline) over its items, `Esc` leaves, and `{`/`}` jump between
 * the sections. The items are the elements marked `data-zone-item` (and `data-zone-reply` for the
 * replies of a thread); the drawer reads `current()` to act on one. The zone starts only with a key,
 * focus moving away (a click, Tab, an editor opening) can only end it, so the mouse never changes
 * which keys do what.
 */
export function useDrawerZone({ rootRef, issueId, enabled, onNotify }: UseDrawerZoneOptions) {
  const [zone, setZone] = useState<DrawerZone | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const zoneRef = useRef<DrawerZone | null>(null);
  const cursor = useRef(0);
  const itemKey = useRef<string | null>(null);
  const threadKey = useRef<string | null>(null);
  const heading = useRef<HTMLElement | null>(null);
  const lastJumped = useRef<DrawerSection | null>(null);
  const scrollNext = useRef(false);
  // Where the zone was when a key opened an editor or composer; it resumes when focus comes back to a button there.
  const suspended = useRef<{ section: DrawerSection; level: ZoneLevel; itemKey: string | null; threadKey: string | null } | null>(null);

  const items = (current: DrawerZone): HTMLElement[] => {
    const root = rootRef.current;
    return root ? listItems(root, current.section, current.level, threadKey.current) : [];
  };

  const clearMarks = () => {
    rootRef.current?.querySelectorAll(`[${CURSOR_ATTRIBUTE}]`).forEach((el) => el.removeAttribute(CURSOR_ATTRIBUTE));
  };

  const setActive = (next: DrawerZone | null) => {
    zoneRef.current = next;
    setZone(next);
  };

  const end = () => {
    clearMarks();
    heading.current = null;
    setActive(null);
    setAnnouncement("");
  };

  const scrollTo = (item: HTMLElement, section: DrawerSection) => {
    item.scrollIntoView?.({ block: section === "description" ? "start" : "nearest" });
  };

  /** Puts the cursor on the item with the remembered key, else keeps the index; marks it and, when asked, announces it. */
  const place = (current: DrawerZone, announce: boolean) => {
    clearMarks();
    const list = items(current);
    if (list.length === 0) {
      if (announce) setAnnouncement(`No ${SECTION_NOUN[current.section]}`);
      return;
    }
    const byKey = itemKey.current === null ? -1 : list.findIndex((item) => item.dataset.zoneKey === itemKey.current);
    cursor.current = byKey >= 0 ? byKey : Math.min(Math.max(cursor.current, 0), list.length - 1);
    const item = list[cursor.current];
    if (!item) return;
    item.setAttribute(CURSOR_ATTRIBUTE, "");
    itemKey.current = item.dataset.zoneKey ?? null;
    if (announce) setAnnouncement(itemLabel(item));
    if (scrollNext.current) {
      scrollNext.current = false;
      scrollTo(item, current.section);
    }
  };

  const sections = (): DrawerSection[] => {
    const root = rootRef.current;
    if (!root) return [];
    return DRAWER_SECTION_ORDER.filter((section) => root.querySelector(`[data-drawer-section="${section}"]`));
  };

  /** Scrolls the section to the top of the drawer body and focuses its heading. */
  const reveal = (section: DrawerSection): boolean => {
    const element = rootRef.current?.querySelector<HTMLElement>(`[data-drawer-section="${section}"]`);
    if (!element) return false;
    element.scrollIntoView?.({ block: "start" });
    heading.current = element.querySelector<HTMLElement>("h3");
    heading.current?.focus({ preventScroll: true });
    lastJumped.current = section;
    return true;
  };

  const enter = (section: DrawerSection): boolean => {
    const next: DrawerZone = { section, level: "items" };
    cursor.current = 0;
    itemKey.current = null;
    threadKey.current = null;
    // Set before focusing: the focus listeners end the zone for any focus but its own heading.
    zoneRef.current = next;
    suspended.current = null;
    if (!reveal(section)) {
      zoneRef.current = null;
      onNotify?.(`No ${SECTION_NOUN[section]} on this issue`);
      return false;
    }
    setZone(next);
    place(next, true);
    return true;
  };

  const move = (to: number | "first" | "last") => {
    const current = zoneRef.current;
    if (!current) return;
    const list = items(current);
    if (list.length === 0) return;
    const last = list.length - 1;
    cursor.current = to === "first" ? 0 : to === "last" ? last : Math.min(last, Math.max(0, cursor.current + to));
    itemKey.current = null;
    scrollNext.current = true;
    place(current, true);
  };

  /** Call before a key opens an editor: the zone ends with the focus change and resumes when the editor closes. */
  const suspend = () => {
    const current = zoneRef.current;
    if (!current) return;
    suspended.current = {
      section: current.section,
      level: current.level,
      itemKey: items(current)[cursor.current]?.dataset.zoneKey ?? null,
      threadKey: threadKey.current,
    };
  };

  /** Focus came back to a button of the item the editor was opened from: the zone returns with its cursor there. */
  const resume = (target: Element | null) => {
    const saved = suspended.current;
    const root = rootRef.current;
    if (!saved || !root || zoneRef.current) return;
    // The editor itself and the drawer's "Discard your changes?" question keep the suspension.
    if (
      target instanceof Element &&
      target.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [role="alertdialog"]')
    ) {
      return;
    }
    const element = root.querySelector<HTMLElement>(`[data-drawer-section="${saved.section}"]`);
    const owner =
      saved.section === "activity" && saved.itemKey
        ? [...element?.querySelectorAll<HTMLElement>("[data-zone-key]") ?? []].find((el) => el.dataset.zoneKey === (saved.threadKey ?? saved.itemKey))
        : element;
    suspended.current = null;
    if (!element || !owner || !(target instanceof Element) || !owner.contains(target)) return;
    threadKey.current = saved.threadKey;
    itemKey.current = saved.itemKey;
    const next: DrawerZone = { section: saved.section, level: saved.level };
    zoneRef.current = next;
    heading.current = element.querySelector<HTMLElement>("h3");
    heading.current?.focus({ preventScroll: true });
    setZone(next);
    place(next, true);
  };

  const leave = () => {
    const current = zoneRef.current;
    if (!current) return;
    if (current.level === "replies") {
      const thread = items({ ...current, level: "items" }).findIndex((item) => item.dataset.zoneKey === threadKey.current);
      cursor.current = Math.max(0, thread);
      itemKey.current = threadKey.current;
      const next: DrawerZone = { ...current, level: "items" };
      setActive(next);
      place(next, true);
      return;
    }
    end();
  };

  /** Moves the cursor of an activity thread into its replies; false when it has none. */
  const stepIn = (): boolean => {
    const current = zoneRef.current;
    if (!current || current.section !== "activity" || current.level !== "items") return false;
    const thread = items(current)[cursor.current];
    if (!thread?.dataset.zoneKey) return false;
    threadKey.current = thread.dataset.zoneKey;
    const next: DrawerZone = { section: "activity", level: "replies" };
    if (items(next).length === 0) {
      threadKey.current = null;
      setAnnouncement("No replies");
      return false;
    }
    cursor.current = 0;
    itemKey.current = null;
    scrollNext.current = true;
    setActive(next);
    place(next, true);
    return true;
  };

  /** The current section's neighbour in screen order; without a zone, the one after the focused or last jumped section. */
  const neighbour = (delta: 1 | -1): DrawerSection | null => {
    const rendered = sections();
    const focused = document.activeElement?.closest<HTMLElement>("[data-drawer-section]")?.dataset.drawerSection;
    const from = zoneRef.current?.section ?? (rendered.find((s) => s === focused) ?? lastJumped.current);
    const at = from === null ? -1 : rendered.indexOf(from);
    if (at < 0) return rendered[0] ?? null;
    return rendered[at + delta] ?? null;
  };

  useCommandHandler((id, key) => {
    switch (id) {
      case "drawer.section": {
        const section = sectionOf(key);
        if (!section) return false;
        enter(section);
        return true;
      }
      case "drawer.sectionNext":
      case "drawer.sectionPrev": {
        const target = neighbour(id === "drawer.sectionNext" ? 1 : -1);
        if (!target) return true;
        if (zoneRef.current) enter(target);
        else reveal(target);
        return true;
      }
      default:
        break;
    }
    if (!zoneRef.current) return false;
    switch (id) {
      case "zone.next":
        move(1);
        return true;
      case "zone.prev":
        move(-1);
        return true;
      case "zone.first":
        move("first");
        return true;
      case "zone.last":
        move("last");
        return true;
      case "zone.leave":
        leave();
        return true;
      default:
        return false;
    }
  });

  // The cursor mark belongs to the elements, so it is put on again after the section re-renders.
  useEffect(() => {
    const current = zoneRef.current;
    if (!current) return;
    const root = rootRef.current;
    if (!enabled || !root?.querySelector(`[data-drawer-section="${current.section}"]`)) {
      end();
      return;
    }
    place(current, false);
  });

  useEffect(() => {
    if (zoneRef.current) end();
    suspended.current = null;
    lastJumped.current = null;
  }, [issueId]);

  useEffect(() => end, []);

  // Focus that goes anywhere but the section heading (a click, Tab, an editor) ends the zone.
  const sync = useCallback(() => {
    if (zoneRef.current && document.activeElement !== heading.current) end();
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    let timer: number | undefined;
    const onFocusOut = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, 0);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (suspended.current && !zoneRef.current) resume(event.target instanceof Element ? event.target : null);
      else sync();
    };
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
    };
  }, [enabled, sync, rootRef]);

  return {
    zone,
    announcement,
    /** True while the zone is active; read synchronously by key listeners. */
    isActive: () => zoneRef.current !== null,
    /** The item under the cursor. */
    current: (): HTMLElement | null => {
      const active = zoneRef.current;
      return active ? (items(active)[cursor.current] ?? null) : null;
    },
    stepIn,
    suspend,
    /** After a change that re-renders the items (a filter, an order), the cursor scrolls into view once. */
    scrollAfterRender: () => {
      scrollNext.current = true;
    },
    announce: setAnnouncement,
  };
}
