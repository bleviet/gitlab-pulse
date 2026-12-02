/**
 * Cursor movement over the visible issues. The table is one lane (its page); the board is one
 * lane per column. Every function takes the lanes in the order they are shown and returns the
 * issue id the cursor lands on; the cursor stays where it is when it cannot move.
 */

export type Lanes = readonly (readonly number[])[];

export interface Position {
  lane: number;
  row: number;
}

export function locate(lanes: Lanes, id: number | null): Position | null {
  if (id === null) return null;
  for (let lane = 0; lane < lanes.length; lane++) {
    const row = lanes[lane]?.indexOf(id) ?? -1;
    if (row >= 0) return { lane, row };
  }
  return null;
}

/** The first issue of the first lane that has one. */
export function firstId(lanes: Lanes): number | null {
  for (const lane of lanes) {
    const id = lane[0];
    if (id !== undefined) return id;
  }
  return null;
}

export function containsId(lanes: Lanes, id: number | null): boolean {
  return locate(lanes, id) !== null;
}

/** Moves `delta` rows within the lane of the cursor; without a cursor it lands on the first issue. */
export function moveRows(lanes: Lanes, current: number | null, delta: number): number | null {
  const at = locate(lanes, current);
  if (!at) return firstId(lanes);
  const lane = lanes[at.lane] ?? [];
  return lane[Math.min(lane.length - 1, Math.max(0, at.row + delta))] ?? current;
}

/**
 * Jumps to a row of the cursor's lane: `row` is zero-based and clamped, "last" is the final
 * row. Without a cursor the first lane with issues is used.
 */
export function jumpRow(lanes: Lanes, current: number | null, row: number | "last"): number | null {
  const at = locate(lanes, current);
  const lane = at ? (lanes[at.lane] ?? []) : (lanes.find((l) => l.length > 0) ?? []);
  const index = row === "last" ? lane.length - 1 : Math.min(lane.length - 1, Math.max(0, row));
  return lane[index] ?? current;
}

/** Moves to the next lane with issues in the direction `step` (-1 or 1), keeping the row where it can. */
export function moveLane(lanes: Lanes, current: number | null, step: -1 | 1): number | null {
  const at = locate(lanes, current);
  if (!at) return firstId(lanes);
  for (let lane = at.lane + step; lane >= 0 && lane < lanes.length; lane += step) {
    const target = lanes[lane] ?? [];
    if (target.length > 0) return target[Math.min(at.row, target.length - 1)] ?? current;
  }
  return current;
}

/** How many rows half a page is for the lane of the cursor, at least one. */
export function halfPage(lanes: Lanes, current: number | null): number {
  const at = locate(lanes, current);
  const lane = at ? (lanes[at.lane] ?? []) : (lanes.find((l) => l.length > 0) ?? []);
  return Math.max(1, Math.floor(lane.length / 2));
}
