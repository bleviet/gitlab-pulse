# How to find issues with search and filters

For: everyone who uses the dashboard.

This solves: narrowing the issue list to the issues you are looking for.

It works the same in the browser, the VS Code extension and the desktop app.
The static demo has no database, so it does not search descriptions.

## Set the scope

The scope bar in the top bar sets the team, context and milestone. Type a few
letters of each, for example `proj v14`, and pick a suggestion. The date
presets next to it (30d, 90d, 1y, All) limit the time range.

## Search the issue list

Click the search box above the list, or press `Ctrl+K` (`Cmd+K` on macOS).

- Plain words match the title, assignee, context, milestone, priority and stage.
  The match tolerates small typos.
- A word with `::` or a leading `~` (`sprint::XYZ`, `~bug`) matches a whole
  label name. `sprint::XYZ` does not match `abc-sprint::XYZ`. Case does not
  matter.
- While you type, the box suggests assignees, labels and milestones. Pick one
  with the arrow keys and `Enter`, or with the mouse. Start a word with `@`
  (assignees), `~` (labels) or `%` (milestones) to see only that kind.
  - An assignee or a label becomes a filter chip, for example
    `Assignee: Ada`. `Unassigned` finds issues without an assignee.
  - A milestone sets the milestone of the scope.
- `Enter` on the search text itself moves the keyboard cursor to the first
  result, so `j` and `k` work at once.
- `Esc` closes the suggestions.

You can also click an assignee or milestone in the table, an assignee on a
board card, or a context label in the table to filter by it.

## Find words in descriptions

The search also looks in the descriptions of the issues (words of at least 3
characters; comments are not searched). These hits are not added to the list
by themselves, so that a name you type to filter by assignee does not pull in
every issue that mentions it.

1. Type your words. If descriptions match, a line below the box says
   **Also found in N descriptions**.
2. Click **Show**. The table lists those issues in a separate group, **Found in
   descriptions (N)**, after the other results. Each row shows an excerpt with
   the match highlighted.
3. Click **Hide**, or clear the search, to remove the group.

The board does not show description hits. Switch to the table to see them.

## Show closed issues

The list shows open issues by default. The switch **Open | Closed | All** next
to the issue count shows closed issues or both. From the keyboard, `S` cycles through the three.

## Filter from a chart

With **Charts** on, click a donut slice, a workflow-state bar, a day in the
velocity chart or a quality signal. The list shows only the matching issues.
Click it again to clear it.

## Remove filters

Each filter is a chip in the toolbar. Click its remove button, or **Clear all**.
From the keyboard, `x` removes the last chip and `X` removes all chips. Both
keys leave the scope (team, context, milestone, date range) alone.

The search, the filters and the scope are kept in the page address, so a copied
link opens the same view.

## Related

- [Work from the keyboard](work-from-the-keyboard.md)
- [Walk through issues in a standup](run-a-standup.md)
