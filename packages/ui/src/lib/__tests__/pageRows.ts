import { act } from "@testing-library/react";
import { afterEach } from "vitest";

// The issue table fits its page to the window. In jsdom the body has no height,
// so the row count is floor((innerHeight - 60) / 34), within 5 and 100.
const ROW_HEIGHT = 34;
const RESERVED_HEIGHT = 60;
const initialHeight = window.innerHeight;

afterEach(() => {
  window.innerHeight = initialHeight;
});

/** Makes the issue table show `rows` rows per page (6 to 100). */
export function setTableRows(rows: number): void {
  window.innerHeight = rows * ROW_HEIGHT + RESERVED_HEIGHT;
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}
