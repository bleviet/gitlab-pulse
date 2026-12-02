# How to walk through issues in a standup

For: people who go through the open issues of a team in a daily meeting.

This solves: knowing which issues the meeting has already talked about, and
which are still left.

It works the same in the browser, the VS Code extension and the desktop app.

## How issues get marked

An issue counts as **covered today** when you open it: a click on its title,
or `Enter`, `Space` or `o` on the row under the keyboard cursor. A covered
issue has a filled check circle at the start of its row (in the board, on its
card), and the issue the drawer shows is tagged **Viewing**.

Moving the keyboard cursor with `j` and `k` does not mark anything, so you can
scan the list first.

To mark or unmark an issue by hand, click its check circle, or press `v` on it.

The marks are kept in your browser (in VS Code and the desktop app, in the
app's own storage). They belong to the current day: the next day the list
starts empty again. Other people do not see your marks.

## Steps

1. Set the scope of the meeting, for example the team and the milestone, in the
   scope bar of the top bar.
2. Open the first issue (click it, or press `j` and then `Enter`). The drawer
   opens and the issue is marked. The keys stay in the list.
3. Press `j` to move to the next issue and `Enter` (or `Space`) to show it in
   the drawer. Repeat for each issue.
4. To see only what is left, click the pill **n/N covered** in the toolbar, or
   press `V`. It cycles through **Remaining (n)**, **Covered only (n)** and back
   to all issues.

The pill appears once at least one issue is covered today. Its numbers count
the issues in the current view, after the filters and the search.

## Start again

Click the reset button next to the pill, or press `R`. All covered marks of
today are removed. For 8 seconds you can undo this with **Undo** in the message
or with `u`.

## Related

- [Work from the keyboard](work-from-the-keyboard.md)
- [Find issues with search and filters](find-issues.md)
