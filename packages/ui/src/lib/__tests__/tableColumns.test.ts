import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearLayout,
  COLUMN_CATALOG,
  DEFAULT_LAYOUT,
  loadLayout,
  moveColumn,
  moveColumnTo,
  parseLayout,
  saveLayout,
  serializeLayout,
  TABLE_COLUMNS_STORAGE_KEY,
  toggleColumn,
  type ColumnId,
  type TableLayout,
} from "../tableColumns";

const ids = (layout: TableLayout): ColumnId[] => layout.map((column) => column.id);
const visibleIds = (layout: TableLayout): ColumnId[] =>
  layout.filter((column) => column.visible).map((column) => column.id);

describe("the catalog and the default layout", () => {
  it("shows the seven classic columns first, in their order, and hides the rest", () => {
    expect(visibleIds(DEFAULT_LAYOUT)).toEqual([
      "context",
      "stage",
      "priority",
      "days_in_stage",
      "milestone",
      "assignee",
      "quality_hints",
    ]);
    expect(ids(DEFAULT_LAYOUT)).toEqual(COLUMN_CATALOG.map((column) => column.id));
    expect(COLUMN_CATALOG).toHaveLength(19);
  });

  it("has no Title entry and hints only the columns that hide themselves", () => {
    expect(ids(DEFAULT_LAYOUT)).not.toContain("title");
    expect(COLUMN_CATALOG.filter((column) => column.hint).map((column) => column.id)).toEqual([
      "context",
      "stage",
      "quality_hints",
    ]);
  });
});

describe("parseLayout", () => {
  const text = (columns: unknown, v: unknown = 1) => JSON.stringify({ v, columns });

  it("round-trips a serialized layout", () => {
    const layout = toggleColumn(moveColumn(DEFAULT_LAYOUT, "assignee", -1), "team");
    expect(parseLayout(serializeLayout(layout))).toEqual(layout);
    expect(JSON.parse(serializeLayout(layout))).toEqual({ v: 1, columns: layout });
  });

  it("returns null for nothing, bad JSON, another version and a wrong shape", () => {
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout("")).toBeNull();
    expect(parseLayout("{not json")).toBeNull();
    expect(parseLayout("null")).toBeNull();
    expect(parseLayout("[]")).toBeNull();
    expect(parseLayout(text([{ id: "stage", visible: true }], 2))).toBeNull();
    expect(parseLayout(JSON.stringify({ columns: [{ id: "stage", visible: true }] }))).toBeNull();
    expect(parseLayout(JSON.stringify({ v: 1 }))).toBeNull();
    expect(parseLayout(text("stage"))).toBeNull();
    expect(parseLayout(text(["stage"]))).toBeNull();
    expect(parseLayout(text([{ id: 3, visible: true }]))).toBeNull();
    expect(parseLayout(text([{ id: "stage", visible: "yes" }]))).toBeNull();
  });

  it("returns null when no column is known", () => {
    expect(parseLayout(text([]))).toBeNull();
    expect(parseLayout(text([{ id: "title", visible: true }, { id: "nope", visible: true }]))).toBeNull();
  });

  it("ignores unknown ids and keeps the first of a repeated id", () => {
    const layout = parseLayout(
      text([
        { id: "team", visible: true },
        { id: "nope", visible: true },
        { id: "stage", visible: false },
        { id: "team", visible: false },
      ]),
    );
    expect(layout?.slice(0, 2)).toEqual([
      { id: "team", visible: true },
      { id: "stage", visible: false },
    ]);
    expect(layout).toHaveLength(COLUMN_CATALOG.length);
    expect(ids(layout ?? [])).not.toContain("nope");
  });

  it("appends the columns the text does not mention, hidden, in catalog order", () => {
    const layout = parseLayout(text([{ id: "assignee", visible: true }, { id: "stage", visible: true }]));
    expect(layout?.slice(0, 2)).toEqual([
      { id: "assignee", visible: true },
      { id: "stage", visible: true },
    ]);
    const rest = layout?.slice(2) ?? [];
    expect(rest.every((column) => !column.visible)).toBe(true);
    expect(ids(rest)).toEqual(
      COLUMN_CATALOG.map((column) => column.id).filter((id) => id !== "assignee" && id !== "stage"),
    );
  });
});

describe("changing a layout", () => {
  it("moves a column one place and stops at the ends", () => {
    expect(ids(moveColumn(DEFAULT_LAYOUT, "stage", -1)).slice(0, 3)).toEqual(["stage", "context", "priority"]);
    expect(ids(moveColumn(DEFAULT_LAYOUT, "context", 1)).slice(0, 3)).toEqual(["stage", "context", "priority"]);
    expect(moveColumn(DEFAULT_LAYOUT, "context", -1)).toBe(DEFAULT_LAYOUT);
    const last = DEFAULT_LAYOUT[DEFAULT_LAYOUT.length - 1]?.id ?? "context";
    expect(moveColumn(DEFAULT_LAYOUT, last, 1)).toBe(DEFAULT_LAYOUT);
  });

  it("moves a hidden column like any other and keeps what is visible", () => {
    const moved = moveColumnTo(DEFAULT_LAYOUT, "team", 0);
    expect(ids(moved)[0]).toBe("team");
    expect(moved[0]?.visible).toBe(false);
    expect(visibleIds(moved)).toEqual(visibleIds(DEFAULT_LAYOUT));
    expect(moved).toHaveLength(DEFAULT_LAYOUT.length);
  });

  it("toggles one column and leaves the input alone", () => {
    const toggled = toggleColumn(DEFAULT_LAYOUT, "stage");
    expect(visibleIds(toggled)).not.toContain("stage");
    expect(visibleIds(DEFAULT_LAYOUT)).toContain("stage");
    expect(visibleIds(toggleColumn(toggled, "stage"))).toContain("stage");
  });
});

describe("storage", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("loads the default layout when nothing or something invalid is stored", () => {
    expect(loadLayout()).toBe(DEFAULT_LAYOUT);
    localStorage.setItem(TABLE_COLUMNS_STORAGE_KEY, "{broken");
    expect(loadLayout()).toBe(DEFAULT_LAYOUT);
  });

  it("saves, loads and clears under its key", () => {
    const layout = toggleColumn(DEFAULT_LAYOUT, "team");
    saveLayout(layout);
    expect(localStorage.getItem(TABLE_COLUMNS_STORAGE_KEY)).toBe(serializeLayout(layout));
    expect(loadLayout()).toEqual(layout);
    clearLayout();
    expect(localStorage.getItem(TABLE_COLUMNS_STORAGE_KEY)).toBeNull();
    expect(TABLE_COLUMNS_STORAGE_KEY).toBe("insights_table_columns");
  });

  it("ignores a storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(loadLayout()).toBe(DEFAULT_LAYOUT);
    expect(() => saveLayout(DEFAULT_LAYOUT)).not.toThrow();
    expect(() => clearLayout()).not.toThrow();
  });
});

describe("the merge requests column", () => {
  it("is optional, hidden by default and added hidden to a layout stored before it existed", () => {
    expect(COLUMN_CATALOG.find((column) => column.id === "merge_requests")?.label).toBe("Merge requests");
    expect(visibleIds(DEFAULT_LAYOUT)).not.toContain("merge_requests");
    const stored = parseLayout(serializeLayout(DEFAULT_LAYOUT.filter((column) => column.id !== "merge_requests")));
    expect(stored?.find((column) => column.id === "merge_requests")).toEqual({ id: "merge_requests", visible: false });
  });
});
