import { describe, expect, it } from "vitest";
import { containsId, firstId, halfPage, jumpRow, moveLane, moveRows } from "../listCursor";

const page = [[10, 11, 12, 13, 14]];
const board = [[1, 2, 3], [], [7], [8, 9, 10, 11]];

describe("moveRows", () => {
  it("starts on the first issue without a cursor", () => {
    expect(moveRows(page, null, 1)).toBe(10);
    expect(moveRows(page, 999, -1)).toBe(10);
  });

  it("moves by the delta and stays at the ends", () => {
    expect(moveRows(page, 10, 2)).toBe(12);
    expect(moveRows(page, 12, -1)).toBe(11);
    expect(moveRows(page, 14, 1)).toBe(14);
    expect(moveRows(page, 10, -1)).toBe(10);
    expect(moveRows(page, 11, 50)).toBe(14);
  });

  it("stays inside the lane of the cursor", () => {
    expect(moveRows(board, 3, 1)).toBe(3);
    expect(moveRows(board, 8, 2)).toBe(10);
  });

  it("has nothing to land on in an empty list", () => {
    expect(moveRows([[]], null, 1)).toBeNull();
    expect(moveRows([], null, 1)).toBeNull();
  });
});

describe("jumpRow", () => {
  it("goes to a zero-based row, clamped, or to the last", () => {
    expect(jumpRow(page, 12, 0)).toBe(10);
    expect(jumpRow(page, 12, "last")).toBe(14);
    expect(jumpRow(page, 12, 3)).toBe(13);
    expect(jumpRow(page, 12, 40)).toBe(14);
    expect(jumpRow(board, 9, "last")).toBe(11);
    expect(jumpRow(board, null, "last")).toBe(3);
  });
});

describe("moveLane", () => {
  it("keeps the row where it can, skipping empty lanes", () => {
    expect(moveLane(board, 3, 1)).toBe(7);
    expect(moveLane(board, 7, 1)).toBe(8);
    expect(moveLane(board, 10, -1)).toBe(7);
    expect(moveLane(board, 2, 1)).toBe(7);
  });

  it("stays when there is no lane in that direction", () => {
    expect(moveLane(board, 1, -1)).toBe(1);
    expect(moveLane(board, 11, 1)).toBe(11);
  });
});

describe("helpers", () => {
  it("finds the first issue, membership and half a page", () => {
    expect(firstId([[], [5, 6]])).toBe(5);
    expect(firstId([[]])).toBeNull();
    expect(containsId(board, 9)).toBe(true);
    expect(containsId(board, 4)).toBe(false);
    expect(containsId(board, null)).toBe(false);
    expect(halfPage(page, 10)).toBe(2);
    expect(halfPage([[1]], 1)).toBe(1);
    expect(halfPage(board, 9)).toBe(2);
  });
});
