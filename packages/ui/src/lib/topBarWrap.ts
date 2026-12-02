/** Slack in px before a wrapped top bar returns to one row, so it does not flip at the boundary. */
export const TOPBAR_WRAP_HYSTERESIS = 8;

/**
 * Whether the top bar needs its wrapped two-row layout. `required` is the width of
 * the single-row content, `available` the width of the bar's content box.
 */
export function shouldWrapTopBar(
  required: number,
  available: number,
  wasWrapped: boolean,
  hysteresis: number = TOPBAR_WRAP_HYSTERESIS,
): boolean {
  return wasWrapped ? available < required + hysteresis : available < required;
}
