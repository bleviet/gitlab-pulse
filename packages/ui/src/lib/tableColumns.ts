/**
 * The optional columns of the issue table and the user's layout of them. The Title column is not
 * here: it is always shown, always first and cannot be moved.
 *
 * The layout is stored on this device only (see `TABLE_COLUMNS_STORAGE_KEY`) and can be saved to
 * and restored from a file in the same format.
 */

const COLUMNS = [
  { id: "context", label: "Context", defaultVisible: true, hint: "Hidden while no issue has one" },
  { id: "stage", label: "Stage", defaultVisible: true, hint: "Hidden while filtered to one stage" },
  { id: "priority", label: "Priority", defaultVisible: true },
  { id: "days_in_stage", label: "In stage", defaultVisible: true },
  { id: "milestone", label: "Milestone", defaultVisible: true },
  { id: "assignee", label: "Assignee", defaultVisible: true },
  {
    id: "quality_hints",
    label: "Quality hints",
    defaultVisible: true,
    hint: "Hidden while no issue on the page has one",
  },
  { id: "issue_type", label: "Type", defaultVisible: false },
  { id: "team", label: "Team", defaultVisible: false },
  { id: "impact", label: "Impact", defaultVisible: false },
  { id: "labels", label: "Labels", defaultVisible: false },
  { id: "merge_requests", label: "Merge requests", defaultVisible: false },
  { id: "state", label: "State", defaultVisible: false },
  { id: "age_days", label: "Age", defaultVisible: false },
  { id: "created_at", label: "Created", defaultVisible: false },
  { id: "updated_at", label: "Updated", defaultVisible: false },
  { id: "closed_at", label: "Closed", defaultVisible: false },
  { id: "cycle_time", label: "Cycle time", defaultVisible: false },
  { id: "milestone_due_date", label: "Milestone due", defaultVisible: false },
] as const satisfies readonly { id: string; label: string; defaultVisible: boolean; hint?: string }[];

export type ColumnId = (typeof COLUMNS)[number]["id"];

export interface ColumnSpec {
  id: ColumnId;
  label: string;
  defaultVisible: boolean;
  /** Small text in the picker, for a column that hides itself in some situations. */
  hint?: string;
}

export const COLUMN_CATALOG: readonly ColumnSpec[] = COLUMNS;

export interface ColumnSetting {
  id: ColumnId;
  visible: boolean;
}

/** Every catalog column once, in table order. A hidden column keeps its position. */
export type TableLayout = readonly ColumnSetting[];

export const TABLE_COLUMNS_STORAGE_KEY = "insights_table_columns";

const STORAGE_VERSION = 1;

export const DEFAULT_LAYOUT: TableLayout = COLUMN_CATALOG.map(({ id, defaultVisible }) => ({
  id,
  visible: defaultVisible,
}));

function isColumnId(id: string): id is ColumnId {
  return COLUMN_CATALOG.some((column) => column.id === id);
}

/**
 * Reads a stored or saved layout. Invalid JSON, another version, a wrong shape and a text without
 * any known column give null. Unknown ids and repeated ids are ignored; catalog columns the text
 * does not mention are appended hidden, so a column added by a later release does not disturb it.
 */
export function parseLayout(raw: string | null): TableLayout | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { v, columns } = parsed as { v?: unknown; columns?: unknown };
  if (v !== STORAGE_VERSION || !Array.isArray(columns)) return null;
  const seen = new Set<ColumnId>();
  const layout: ColumnSetting[] = [];
  for (const entry of columns) {
    if (typeof entry !== "object" || entry === null) return null;
    const { id, visible } = entry as { id?: unknown; visible?: unknown };
    if (typeof id !== "string" || typeof visible !== "boolean") return null;
    if (!isColumnId(id) || seen.has(id)) continue;
    seen.add(id);
    layout.push({ id, visible });
  }
  if (layout.length === 0) return null;
  for (const { id } of COLUMN_CATALOG) {
    if (!seen.has(id)) layout.push({ id, visible: false });
  }
  return layout;
}

export function serializeLayout(layout: TableLayout): string {
  return JSON.stringify({ v: STORAGE_VERSION, columns: layout });
}

/** The stored layout, or the default one when nothing valid is stored. */
export function loadLayout(): TableLayout {
  try {
    return parseLayout(localStorage.getItem(TABLE_COLUMNS_STORAGE_KEY)) ?? DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(layout: TableLayout): void {
  try {
    localStorage.setItem(TABLE_COLUMNS_STORAGE_KEY, serializeLayout(layout));
  } catch {
    // ignore storage restriction
  }
}

/** Removes the stored layout, so a user who never customized follows the defaults of later releases. */
export function clearLayout(): void {
  try {
    localStorage.removeItem(TABLE_COLUMNS_STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
}

/** Puts the column at `index` of the layout; an unknown id or an index out of range changes nothing. */
export function moveColumnTo(layout: TableLayout, id: ColumnId, index: number): TableLayout {
  const from = layout.findIndex((column) => column.id === id);
  const moved = layout[from];
  if (!moved || index < 0 || index >= layout.length || index === from) return layout;
  const next = layout.filter((column) => column.id !== id);
  next.splice(index, 0, moved);
  return next;
}

/** Moves the column one place up (-1) or down (1). */
export function moveColumn(layout: TableLayout, id: ColumnId, direction: -1 | 1): TableLayout {
  return moveColumnTo(
    layout,
    id,
    layout.findIndex((column) => column.id === id) + direction,
  );
}

export function toggleColumn(layout: TableLayout, id: ColumnId): TableLayout {
  return layout.map((column) => (column.id === id ? { ...column, visible: !column.visible } : column));
}
