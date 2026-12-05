# Insights for GitLab

The project was called GitLab Pulse; the repository moved from bleviet/gitlab-pulse.

Insights for GitLab is a local-first analytics application for GitLab issue data. It syncs issues from the GitLab API into a local SQLite database, applies custom workflow mapping rules, and serves a React/TypeScript dashboard from a Node server. It is designed to run on a local PC or internal server, allowing teams to inspect issue flow through their web browser.

## Features

- **Analytics Dashboards**: Visualizes workflow state, issue velocity, priority/type mix, unscheduled milestones, and quality hints.
- **Interactive Data Filtering**: Charts support drill-down filtering to inspect the underlying issue data in a table or Kanban board.
- **Search and Filters**: Typo-tolerant issue search, exact label terms (`~bug`, `sprint::XYZ`), assignee and label filters suggested while you type, opt-in matches in issue descriptions, and an Open / Closed / All switch. See [Find issues with search and filters](docs/variants/how-to/find-issues.md).
- **Issue Reminders**: Set a private reminder on an issue for a day; due reminders are listed above the issues with Done and Snooze. Reminders stay on your device, not in GitLab and not in links. See [Set a reminder on an issue](docs/variants/how-to/set-a-reminder.md).
- **Work on Issues in GitLab**: Open an issue in a side drawer with its live GitLab details, comment, edit the title, labels, assignees, milestone, due date, weight, state, description, child and linked items, and create new issues with **New issue**. Writes use your own GitLab token. See [Edit an issue from Insights](docs/variants/how-to/edit-an-issue-from-insights.md).
- **Keyboard Navigation**: Vim-style keys for the list, the chart panels and the issue drawer, with `Ctrl+h` / `Ctrl+l` to move between them. See [Work from the keyboard](docs/variants/how-to/work-from-the-keyboard.md).
- **Standup Walk-Through**: Issues you open are marked as covered for the day, with a Remaining / Covered filter and a reset with undo. See [Walk through issues in a standup](docs/variants/how-to/run-a-standup.md).
- **In-Dashboard Rule Editing**: Unlock edit mode directly on the dashboard to map labels to workflow stages, issue types, impact levels, priorities, contexts, and quality checks—or edit YAML directly while preserving comments.
- **Ask an AI Assistant**: The server and the VS Code extension can act as a read-only MCP server, so an AI assistant can search and summarise the synced issues without access to GitLab. See [Ask an AI assistant about your issues](docs/variants/how-to/ask-an-ai-assistant.md).
- **Personal Light & Dark Themes**: Every user can pick from Bahonavi Insights, Catppuccin (Mocha/Latte), Dracula (Dark/Alucard), GitHub, Nord, Tokyo Night (Night/Day), and Gruvbox in the top bar without admin access.
- **Three Variants**: A Docker server for the team, a VS Code extension and a desktop app (Windows, macOS, Linux). Installers and the `.vsix` are in the [GitHub releases](https://github.com/bleviet/insights-for-gitlab/releases); see [Variants](#variants).

**Live demo:** <https://bleviet.github.io/insights-for-gitlab/demo/> (read-only, synthetic data, rebuilt weekly). To build it locally, run `npm run build:demo -w @insights-for-gitlab/ui` and then `npm run export-demo` from the repository root (it seeds synthetic data into a temporary database and writes `packages/ui/dist-demo/demo-data/dashboard.json`), and serve `packages/ui/dist-demo/` under the path `/insights-for-gitlab/demo/` (for example, copy it to `site/insights-for-gitlab/demo/` and serve `site/` with any static file server).

---

## Visual Insights

### One workspace, toggleable charts
Insights for GitLab renders a single-viewport Overview workspace with a persistent Release Timeline rail, a unified tokenized scope bar in the top navigation bar (type `proj v14` to quick-apply context and milestone together), and a collapse handle for the charts. Keep the charts shown (default) for `Open Mix` (`Priority · Type`), `Workflow State` (open stages and closed `Done` with inline priority counts), `Daily New vs. Closed`, `Issue Quality Signals`, and `Unscheduled Milestones` (open issues of milestones without a due date, shown beneath the quality signals in the wide layout, or in a popover from the release rail tray otherwise); collapse them (`?view=compact`) to reveal quick-filter summary pills and maximize space for the issue table or board. The handle is a round chevron on the edge between the charts and the list (`Hide charts`; also `gc`); while the charts are collapsed, a slim vertical `Charts` tab at the left edge of the list brings them back (`Show charts`). Scopes, facets, search, and chart visibility all stay synced in the URL. A `#` / `%` switch in the top bar shows chart numbers as counts or as percentages; the choice is stored in the browser, not in the URL.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_analytics_dark.png">
  <img alt="Charts ON cockpit layout" src="docs/images/screenshots/hp_analytics.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_compact_dark.png">
  <img alt="Charts OFF triage layout" src="docs/images/screenshots/hp_compact.png">
</picture>

### Board and table
Each board lane shows its stage's priority mix; pick a priority there, or a pill in the summary line above the board, to filter the board. The toolbar, the page bar and the lane headers stay pinned while you scroll. The issue list opens as a table with as many rows as fit in the window (the page size follows the window height); the board shows 10 cards per lane. The list shows open issues; the **Open / Closed / All** switch in the toolbar shows closed issues or both. The page bar on the right of the second toolbar row (below the controls, beside the filter chips) gives the count (`1–22 of 11,146` in the table, `Page 1 of 11 · 11,146 issues` on the board). The **Columns** button above the table lets you show, hide and reorder the table's columns (drag the grip, or use the move buttons; Title is always first). The choice is kept in this browser, per device, and applies at once. **Reset to default** goes back to the standard columns, **Save to file** writes the layout to `insights-table-columns.json` and **Restore from file** loads it again, on another device or after clearing cookies and site data, which removes the stored layout. Clicking a card's or a row's title opens the issue in a side drawer (see below); Ctrl/Cmd+click or middle-click still opens it in GitLab in a new tab.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_board_dark.png">
  <img alt="Board lanes with a priority picked" src="docs/images/screenshots/hp_board.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_table_dark.png">
  <img alt="Issue table" src="docs/images/screenshots/hp_table.png">
</picture>

### Search
Use the TopBar scope bar to fuzzy-search `Context`, `Milestone`, or `Team` (`proj v14`), or press `Ctrl+K` (`⌘K` on macOS) to focus the toolbar issue search field with typo-tolerant matching across title, assignee, context, milestone, priority, and stage.

In the issue search, a term with `::` or a leading `~` (`sprint::XYZ`, `~bug`) matches whole label names exactly, ignoring case. The issue search can also find issues by the text of their description; terms need at least 3 characters to match there, and comments are not searched. These hits are opt-in so that a name typed to narrow the list does not pull in every issue that mentions it: under the search box a line says "Also found in N descriptions" with a **Show** button (in the board it says to switch to the table). With **Show**, the table lists those issues in a separate group, "Found in descriptions (N)", after the field matches, each with an excerpt (match highlighted) and an "in description" marker; **Hide** or clearing the search turns it off. The board never lists them. On the server, excerpts of confidential issues are visible to anyone who can open the dashboard, as their titles already are.

While you type, the search box suggests matching assignees, labels and milestones below the entry "Search text". Pick one with the arrow keys and Enter, a mouse click, or start the last word with `@` (assignees), `~` (labels) or `%` (milestones) to see only that kind. An assignee or label becomes a removable filter chip (`Assignee: ...`, `Label: ...`, exact match, ignoring case; `Unassigned` matches issues without an assignee); a milestone sets the same milestone filter as the sidebar. The rest of the text stays a normal search, and the box keeps the focus so you can add another filter. Enter on the search text itself goes to the results: the cursor lands on the first issue and `j` / `k` work right away (with the keyboard shortcuts on; without a result the box keeps the focus). Escape closes the list. You can also click an assignee or milestone in the table, an assignee on a board card, or a context label in the table to filter by it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_search_dark.png">
  <img alt="Unified scope search and issue search filtering the table" src="docs/images/screenshots/hp_search.png">
</picture>

### Charts as filters
With Charts on, clicking a donut slice or legend item, a workflow-state bar segment or stage name (open or `Done`), a velocity day point, or a quality signal filters the issue list in place; clicking the active element again clears it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_chart_filter_dark.png">
  <img alt="A workflow-state bar selected as a filter" src="docs/images/screenshots/hp_chart_filter.png">
</picture>

### Issue drawer and GitLab account
A plain click on an issue title opens a drawer on the right with the issue's live GitLab details (description, labels, milestone, and an activity timeline of comments, system notes and label, milestone and state changes with filter and sort), fetched from GitLab when the drawer opens. Under the header a one-line Insights strip shows the stage, days in stage, age, a stale marker, quality hints, and parent and children links. While the details load, when GitLab cannot be reached, and in the static demo, the strip is replaced by the full Insights fact list (stage, age, priority, assignee, milestone, team, labels, hints, hierarchy). Local synthetic data has no live counterpart, so the drawer then shows an "unavailable" note and the full Insights list. Images attached in GitLab are loaded through an Insights proxy so they also show for private projects (GitLab 17.4 or later; otherwise the image falls back to its direct GitLab URL). Clicking an image in a description or comment enlarges it in a preview (close with the button, a click outside the image, or Escape; Ctrl/Cmd+click still opens the original in GitLab). The drawer can be resized by dragging its left edge or maximized with the header button; from about 900px wide the attributes (assignees, labels, milestone, due date, weight and the Insights fields) move to a sticky sidebar on the right. The drawer has its own URL parameter (`issue=<id>`), so a link to it can be shared.

Scoped labels (`type::bug`) are shown in two parts, as in GitLab, in the drawer, the label pickers and the Context column of the table. On the Node server, with a token, **New issue** in the top bar creates an issue (project, template, title, Markdown description, labels, assignees, milestone, due date and weight, as in GitLab's form), and the drawer can also edit the title, the assignees (a search over the project's members, several at once; GitLab Free keeps one), the milestone (project and group milestones), the due date, the weight (only where GitLab sends one, a paid-plan field), the open/closed state (Close issue and Reopen issue buttons), the linked items (add with a link type and an issue search, remove), the child items (create a task, attach or detach an issue of the same project) and the description (Markdown with an Edit/Preview toggle rendered by GitLab and a formatting toolbar with keyboard shortcuts over the text box). Labels are sent to GitLab as chosen; its paid plans keep one label per scope. A description save is refused with a "changed in GitLab since you opened it" message when someone changed the issue meanwhile. While the drawer is open it picks up changes made in GitLab (quietly, or with a Reload bar when you are editing), and a save of the assignees, milestone, due date, weight or title is refused with GitLab's current value when someone else changed that field since you opened its editor, so you can use theirs or apply yours anyway. The drawer also shows the issue's merge requests, branches and participants, read-only, as GitLab's Development section does, and the emoji reactions on the description and on each comment, which you can toggle or add; typing `!` or `&` in a comment suggests merge requests and, where GitLab has them, epics. See [Edit an issue from Insights](docs/variants/how-to/edit-an-issue-from-insights.md).

To comment or change labels, enter a GitLab personal access token with the `api` scope under **Connect GitLab account** in the drawer, or in the account menu (the person button at the right end of the top bar), where **Update access token** replaces the stored one and **Disconnect GitLab account** removes it. The token is stored in your browser's `localStorage` and sent to the Insights backend in an `X-GitLab-Token` header on each request; the backend uses it for that request only and never persists or logs it. Writes are made with your own token, so GitLab attributes them to you. Without a token, the drawer is read-only and, for projects Insights already tracks, uses the server's `GITLAB_TOKEN` (internal notes are hidden, and confidential issues ask you to connect your account). For other projects a token is required. After a write, Insights checks that your token can read the project and re-syncs that one (tracked) project in the background so the board and the stale flag follow. In the comment box and the description editor, typing `@`, `%`, `~` or `#` suggests users, milestones, labels and issues of the project; Enter or Tab inserts the reference; a `/` at the start of a line suggests quick actions; Ctrl/Cmd+Enter posts the comment; the **Close issue** button next to **Comment** closes or reopens the issue, and posts the typed comment first. Comments are grouped in threads with a **Reply** button; your own comments have edit and delete buttons; **Show older activity** loads the notes before the newest 100. Both fields have a Preview tab, and unsent comments and descriptions are kept in the browser per issue until they are posted, saved or discarded. **Disconnect** removes the token from the browser.

### Merge requests and to-dos
Above the list, a switch **Issues | Merge requests** (not in the static demo) changes what the main area lists; while the to-dos are shown, a third segment **To-dos** is pressed so you can see where you are and switch back. The choice is the URL parameter `list=merge-requests` or `list=todos` (absent for issues). The to-dos are reached from the account menu (**My to-dos**) or with `g d`. We put them next to the issues, not in a popover, because they need the same things the issue list has: sorting, search, filters and paging.

**Merge requests** lists the open merge requests of the tracked projects, which the sync keeps in the database (newest update first): title with `!iid` and a Draft mark (a link to GitLab), project (left out when all merge requests are of one project), author, reviewers, the issues in the dashboard the merge request relates to (`#iid`, opening the issue drawer) and the update date. The headers sort; a text search matches every typed word in the title, the reference (with the project path), the author, the assignees and the reviewers; there is a **Clear all** button and a pager with 20 rows per page. The scope bar and the charts do not filter this list, because a merge request has no stage, milestone or context; while a scope filter is active the list says so. Merge requests of a project that has no issue in the dashboard are listed too.

**To-dos** lists your pending GitLab to-dos (up to 2000, `2000+` when GitLab has more): title, reason, project (left out when all to-dos are of one project), date and **Mark as done**, with a text search over the title, the project and the reason. They are read from GitLab with your own token when the list is shown and when you press the refresh button; they are not polled and are not stored in the browser, because they are private. A to-do for an issue that is in the dashboard opens in the issue drawer on a plain click; anything else, and a click with a modifier key or the middle button, is a link to GitLab. **Mark as done** marks it done in GitLab and removes the row. Without a token, or when GitLab rejects it, the list shows the **Connect GitLab account** form. Viewing needs the `read_api` scope; **Mark as done** needs `api` (with `read_api` only, GitLab answers 403 and the list says so). To-dos use only your personal access token, never the server's token or `GITLAB_DEFAULT_USER_TOKEN`: the to-dos of a shared account would be shown to every visitor. In the VS Code extension and the desktop app, a Local profile uses its own token.

The **account menu**, the person button at the far right of the top bar (initials of your GitLab user when known, a person icon otherwise; not in the static demo), has **My issues** (the issues, with the Assignee filter set to your username, other filters kept), **My merge requests** (the merge requests you wrote, are assigned to or review, shown as a removable **Mine: @username** chip next to the count; **Clear all** removes it too) and **My to-dos**, then **Update access token** and **Disconnect GitLab account**. The first two set the filter; they never switch it off. On the issues the filter is the same as picking yourself in the Assignee filter, so the chip, the link and the URL behave alike. Your username is read from GitLab with your own token (once on load, again when the token or the profile changes). While the user is not known the menu is the connect form: a personal access token with `read_api` (it stays in this browser), after which the menu shows. The issues hold one assignee, so **My issues** finds the issues where you are the first one. Clicking a chart, a summary pill or a table or board key goes back to the issues, because they act on issues.

The issue table has an optional **Merge requests** column (hidden by default; **Columns** shows it) with the open merge requests linked to the issue as `!iid` links to GitLab, the first three and then `+n`, sortable by count.

### Keyboard shortcuts
The dashboard can be driven from the keyboard in the style of Vim. Press `?` for the cheat sheet. A sequence such as `gg` must be finished within one second, and `Esc` cancels it. Keys typed in a text field, and keys while a dialog or menu is open, are never taken. **Keyboard shortcuts (vim-style)** in the cheat sheet and in the Appearance picker turns all single-key shortcuts off (stored in the browser, on by default); `Ctrl/Cmd+K` and `Esc` keep working. `Ctrl+[` works as `Esc` everywhere, as in Vim (on a German layout `Ctrl+Ü`, the key in the `[` position); it is not affected by the preference.

| Keys | Action |
|---|---|
| `j` `k` (or `↓` `↑`) | Next and previous issue, merge request or to-do. With the keys in the drawer (see `Ctrl+l`), `j` `k` scroll the open issue instead (the arrows are left to the browser) |
| `J` `K` | With the keys in the drawer: open the next or previous issue of the list in the drawer, crossing to the next or previous page at the edge of a page |
| `gg` `G` | First and last row of the whole list (issue, merge request or to-do), across pages; on the board, of the column of the cursor. With the drawer open: scroll the issue to the top or bottom |
| `Ctrl+d` `Ctrl+u` (or `PgDn` `PgUp`) | Half a page down and up; with the drawer open, scroll the issue by half its height |
| `]` `[` | Next and previous page; the cursor goes to the first row |
| `s` | Jump to an issue, modelled on flash.nvim and EasyMotion: type part of a title, a reference (`#12`) or an assignee, then press the letter shown on the issue to move the cursor there (`Enter`: first match at or after the cursor; with no match the prompt stays open, on an empty text it closes; `Esc` or leaving the prompt: cancel). Only issues in view get a letter. Searches the whole filtered list, across pages and board columns |
| `n` `N` | Next and previous match of the last jump (wrapping, turning pages) |
| `h` `l` | Previous and next board column |
| `Ctrl+h` `Ctrl+l` | Move the keys between the panes, as vim windows: charts, list, drawer. `Ctrl+h` goes from the drawer to the list (the cursor stays where it was) and from the list to the charts (the last panel used, else panel 1; hidden charts are shown first); `Ctrl+l` goes from the charts to the list and from the list to the open drawer. At the ends nothing happens. They are not taken in a text field. Once you have used a key, a thin accent line marks the pane the keys work in. Clicking into the drawer moves the keys to it, clicking into the table or a chart moves them to the list. VS Code can reserve `Ctrl+H` (Replace) and `Ctrl+L` (Select line) in some setups; check them in your VS Code before relying on them there |
| `Enter` `o` | Open the issue under the cursor in the drawer and mark it as covered today. In the merge requests and the to-dos the same keys (and `Space`) open the row like a click on its title: a to-do for an issue of the dashboard in the drawer, anything else in GitLab (through the host in VS Code and the desktop app; a failure shows as a toast). The keys stay in the list: `j` `k` move the cursor and the drawer keeps showing the opened issue until another one is opened. `Enter` on the row that is open closes the drawer. In the drawer pane `Enter` `o` mark the issue it shows as covered (after `J` `K`) |
| `v` `V` `R` `u` | Standup: toggle "covered today" for the cursor issue (the issue the drawer shows, with the keys in the drawer pane); cycle the covered filter (All, Remaining, Covered today); reset today's covered issues; undo the reset within 8 seconds (also the Undo button in the toast) |
| `Space` | In the list: the same as `Enter` (a second `Space` on the open row closes the drawer). In the drawer pane: close the drawer and go back to the list, the cursor stays on the issue. `Esc` in the list closes an open drawer before it hides the cursor |
| `1`-`6` | In the list: focus a chart panel, numbered in screen order as the badges in the panel titles show: 1 Releases, 2 Open mix (both donuts), 3 Workflow state, 4 Daily new vs. closed, 5 Issue quality signals, 6 Unscheduled milestones (only where it is a panel next to the list, not in the board view). Hidden charts are shown first. The cursor starts on the item whose filter is on; otherwise on the first item, except in Daily new vs. closed, where it starts on the most recent day with new or closed issues |
| `0` | Back to the issue list, with the cursor where it was (on the first row when it was hidden) |
| In a panel: `j` `k` `h` `l` (or arrows), `Space`, `Enter`, `Esc` | Move over the panel's items (slices, stage bars, days, signals, milestones, and in Releases also its earlier/later/Today controls and the unscheduled button); `Space` toggles the item's filter like a click and stays; `Enter` applies it if it is not on yet, then goes to the list; `Esc` goes to the list without changing a filter |
| `/`, `@`, `~`, `%` | In the list: focus the search box of the list (in the merge requests and the to-dos only `/`), or start the issue search with an assignee, label or milestone prefix. In the drawer `/` searches the drawer instead (see below) |
| `x` `X` | Remove the last filter chip; clear all filters. Both leave the scope alone (team, context, milestone, date range; a milestone picked in the search is a scope filter too): remove those with their chip or **Clear all**. In the merge requests `x` removes Mine, then the search text; in the to-dos both clear the search |
| `S` | Cycle the issue state: Open, Closed, All, and back to Open (the switch in the issue toolbar) |
| `a` `l` `m` `d` `e` `r` | In the drawer: edit assignees, labels, milestone, due date, description; write a comment (in a drawer section `e` and `r` act on the item under the cursor, see below) |
| `yy` `yu` | Copy the issue reference (`group/project#12`) or its link. In a drawer section: the item's reference, branch name or link |
| `<` `>` `=` | Narrower and wider drawer by 80 px, and the default width (also leave the maximized mode); from the list or the drawer |
| `z` | Maximize the drawer to the full window, or restore its width (as the button in the drawer header); from the list or the drawer |
| `gx` | Open the issue (in a drawer section: the item) in GitLab: in a new tab in the browser, in the system browser in the desktop app and VS Code (through the host, not a link click) |
| `c` | New issue |
| `b` | Remind me about the issue: opens the reminder dialog for the cursor issue (the issue the drawer shows, with the keys in the drawer pane) |
| `M` | Toggle Mine: set the Assignee filter to you on the issues, or the **Mine** filter on the merge requests, and clear it again. When the user is not known it opens the account menu with the connect form and applies Mine once connected; no effect in the to-dos |
| `D` | In the to-dos: mark the to-do under the cursor as done, as its button does, and move the cursor to the next row (else the previous one); without a cursor a toast says to select one first. Nothing in the other lists. A capital letter so that a slow `gd` cannot mark a to-do as done. The focus never lands on a **Mark as done** button after it, so the next `Enter` or `Space` cannot mark another one |
| `gi` `gm` `gd` | Show the issues, the merge requests or the to-dos, as the switch and the account menu do (not in the static demo, not before the data is loaded) |
| `gt` `gb` `gc` `gs` | Table view, board view, toggle charts, filter the scope |
| `?` | Show the cheat sheet |

The merge requests and the to-dos have the same cursor, with the same keys (`j` `k`, `gg` `G`, `Ctrl+d` `Ctrl+u`, `]` `[`, `Esc`, `/`, `Enter` `o` `Space`). It looks like the cursor of the issue table, stays hidden until a key moves it (the arrows, `Space` and the page keys keep scrolling the page until then), follows its row when the list reloads, is announced to screen readers, and is hidden when the keyboard shortcuts are off. `j` and `k` stop at the ends of a page; `]` and `[` turn it. In the search box `Esc` leaves it and `Enter` leaves it with the cursor on the first row; `0` and leaving a chart panel bring the cursor back. A click on a row moves a shown cursor there. Keys act only on a row of the page on screen, so a cursor left on another page by the mouse is ignored. `D` ignores a repeated keydown, so holding it marks one to-do. `gi` `gm` `gd` also move the keys from the drawer or a chart panel to the list.

**The drawer in the same style: a number enters an area, `j` `k` move inside it, `Esc` leaves it.** The sections of the drawer are numbered in screen order, and the number is shown in the section heading as `[n]` while the shortcuts are on: `1` Description, `2` Child items, `3` Linked items, `4` Development (merge requests and branches), `5` Activity. The number belongs to the section, so Development stays `4` when there are no linked items; a number whose section the issue does not have shows a short message and does nothing else. A mouse click never enters a section.

| Keys | Action |
|---|---|
| `1`-`5` | Enter the section: it scrolls to the top of the drawer, its heading takes focus and an item cursor appears. In a section, another number or `{` `}` enters that section instead, with the cursor on its first item |
| `}` `{` | In the drawer: next and previous section that is on screen, scrolled to the top, without entering it. Inside a section they enter the next or previous section, cursor on its first item, so `j` works at once |
| `j` `k` (or `↓` `↑`), `gg` `G` | In a section: next, previous, first and last item (they stop at the ends). Items: the child, linked and development rows; the comments of the activity (system notes are skipped; a thread is one item); the headings of the description (its paragraphs when it has none). The cursor is announced, for example "Comment by Ada, 2 replies" |
| `Esc` | Leave the section: `j` `k` go back to scrolling the issue. In a thread's replies `Esc` returns to the thread first |
| `Enter` | Child and linked items: open the issue in the drawer (in GitLab when it is not in the dataset). Development: open the merge request or branch in GitLab. Activity: step into the replies of the thread (`j` `k` then walk them). Description: nothing |
| `Space` | In the activity: hide or show the replies of the thread. Elsewhere in a section it does nothing (it closes the drawer only outside a section) |
| `yy` `yu` `gx` | Copy the item's reference (`group/project#12`) or, for development, the source branch of a merge request or the branch name; copy its link; open it in GitLab. For a comment `yy`, `yu` and `gx` use the comment's link (`<issue link>#note_<id>`); in the description they act on the issue |
| `r` `e` | In the activity: reply to the thread under the cursor; edit the comment under the cursor (only where its Edit button is offered; otherwise a short message says so). When the composer or editor closes, the section and the cursor come back. Outside the activity `r` writes a comment and `e` edits the description, as in the drawer |
| `f` `o` | In the activity: switch the filter between comments only and all activity; switch the order between oldest and newest first. The cursor stays on its comment. (`o` in the drawer outside a section still marks the issue as covered) |
| `H` `L` | Back to the issue the drawer showed before, and forward again (the same as `Alt+ArrowLeft` and `Alt+ArrowRight` and the arrow buttons in the drawer header). A message says "No previous issue" or "No next issue" at the ends. Opening another issue from the drawer drops the forward trail |
| `/`, `n` `N` | Search the description and the comments of the open issue: a small field opens in the drawer header and the matches are highlighted as you type (case-insensitive, plain text, after a short pause in typing; a blank query highlights nothing; the count is shown, also "No matches"). `Enter` jumps to the first match, closes the field and keeps the highlights; `n` and `N` go to the next and previous match and wrap with a message. A thread whose replies are hidden opens when a match in it is reached. `Esc` in the field cancels and removes the highlights; `Esc` in the drawer removes them before it closes the drawer. The highlights go when the issue changes. `Ctrl/Cmd+F` is the browser's or VS Code's find and is not touched |

Entering a section ends when you click or Tab elsewhere, open an editor or the search field, switch the issue or close the drawer. The editor keys `a` `l` `m` `d`, the width keys `<` `>` `=`, scrolling (`Ctrl+d` `Ctrl+u` `PgDn` `PgUp`) and the standup keys `v` `R` `u` also work inside a section.

The cursor appears on the first `j`; `Esc` hides it. The arrow keys, `PgDn`, `PgUp` and `Space` act only once it is shown, so they keep scrolling the page before that. The panel number badges are hidden, and the digits do nothing, while the shortcuts are off. `Esc` (or `Ctrl+[`) in the drawer's comment box leaves the box and keeps the draft; the next `Esc` closes the drawer. `Esc` in an open drawer editor cancels it (like its Cancel button) and keeps the drawer open; a second `Esc` closes the drawer. An open suggestion list closes first, an editor with changed text asks before it discards them, and an editor that is saving ignores `Esc`. Focus returns to the Edit button. The editor keys only open the editor that its Edit button would open, and do nothing where that button is not offered.

### Personal light & dark themes
Every user can open the top-bar **Appearance** picker (no admin access needed) to switch between Dark and Light mode and choose among **Bahonavi Insights**, **Catppuccin** (Mocha/Latte), **Dracula** (Dark/Alucard), **GitHub**, **Nord**, **Tokyo Night** (Night/Day), and **Gruvbox**. Selections stay in each user's browser (`localStorage`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_themes_dark.png">
  <img alt="Top-bar Appearance picker with Catppuccin theme selected" src="docs/images/screenshots/hp_themes.png">
</picture>

### In-dashboard rule editing
Unlock **Edit** in the top bar to reveal panel edit buttons and a slim edit bar. Anchored popovers let you edit priorities, issue types, impact levels, workflow stages, contexts, and quality checks with live issue counts and inline color swatches—or switch to **YAML** to edit the rule file directly while preserving comments.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_rule_edit_dark.png">
  <img alt="Unlocked rule edit mode with anchored Open Mix Rules popover" src="docs/images/screenshots/hp_rule_edit.png">
</picture>

---

## Architecture

Insights for GitLab syncs GitLab data into one SQLite file per instance and derives the dashboard from it on read, using the YAML rules of that instance.

```mermaid
flowchart LR
    A[GitLab API] -->|REST + GraphQL| B(Tiered sync)
    B -->|Upsert| C[("SQLite<br>insights.db")]
    C -->|Apply YAML rules| D(Rule engine)
    D -->|Dashboard payload| E(Node server)
    E -->|React/TS SPA| F[Web Dashboard]
    
    classDef gitlab fill:#e24329,color:white,stroke:none
    class A gitlab
```

### Example Workflow Mapping

The repository includes a template configuration (`packages/core/templates/rules/default.yaml`) that maps standard labels to a lifecycle. For instance, the label `workflow::implementation` is mapped to the "Active" phase.

Visualize exactly where issues are sitting across your custom lifecycle stages on the dashboard:
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshots/hp_board_dark.png">
  <img alt="Board lanes per workflow stage" src="docs/images/screenshots/hp_board.png">
</picture>

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Backlog: No Workflow Label
    Backlog --> Architecture: architecture
    Architecture --> Implementation: implementation
    Implementation --> Review: review
    Review --> Testing: test
    Testing --> Done: done
    Done --> [*]

    classDef active fill:#1a7a62,color:white,stroke:none
    classDef waiting fill:#b06000,color:white,stroke:none
    classDef completed fill:#8a0ea8,color:white,stroke:none
    classDef backlog fill:#3d5370,color:white,stroke:none

    Backlog ::: backlog
    Architecture ::: active
    Implementation ::: active
    Review ::: waiting
    Testing ::: waiting
    Done ::: completed
```

---

## Quick Start (Synthetic Demo)

To evaluate the dashboard without configuring API access to a live GitLab instance, you can generate synthetic project data locally.

### Prerequisites
- **Node.js**: `>=22.5` (see `.nvmrc`; it builds the server and the React/TypeScript UI in `packages/ui`, and runs SQLite through `node:sqlite`)

### Native Setup (Mac/Linux/WSL)
Run the automated setup script. It will verify prerequisites, install dependencies, build the dashboard, and offer to generate local test data automatically.

```bash
./setup.sh
npm run start:server      # http://localhost:8501
```

### Docker Evaluation
If you prefer not to install Node locally, you can spin up the entire stack, including synthetic data generation, via Docker. `docker compose` builds the `Dockerfile`, a `node:22-alpine` image that runs `apps/server` (Node 22, SQLite) and serves the built UI:

```bash
cp .env.example .env
echo 'ADMIN_PASSWORD=choose-a-secret' >> .env   # required, see below
docker compose up --build
```
*Your dashboard will be available at `http://localhost:8501`.*

The image listens on `0.0.0.0`, so the server refuses to start with the default admin password: `ADMIN_PASSWORD` must be set to a secret value (in `.env` for compose, or `-e ADMIN_PASSWORD=...` for `docker run`). Set `SEED_LOCAL_DATA=true` in `.env` (see `.env.example`) to seed 1000 synthetic issues into a fresh evaluation instance. It is skipped when `insights.db` has a project or an issue, when `data/processed/issues_*.parquet` exists (left by an earlier deployment), or when `GITLAB_TOKEN` or `PROJECT_IDS` is set, so it never mixes synthetic data into a real deployment.

Without compose:

```bash
docker build -t insights-for-gitlab:node .
docker run --rm -p 8501:8501 -e ADMIN_PASSWORD=choose-a-secret -e SEED_LOCAL_DATA=true \
  -v "$PWD/data:/app/data" insights-for-gitlab:node
```

The image sets `HOST=0.0.0.0`, `PORT=8501`, `DATA_DIR=/app/data`, `INSIGHTS_UI_DIST=/app/packages/ui/dist`, and `INSIGHTS_RULES_TEMPLATE=/app/packages/core/templates/rules`; the data volume holds `insights.db` and `rules/`. The container runs as the non-root `node` user (uid 1000), so a bind-mounted `./data` must be writable by that user.

**Data directory from an earlier deployment.** `data/rules/*.yaml` is used as is. `data/insights.db` is created on first start. The Parquet files and `data/state/sync_state.json` of the earlier Python server are ignored, so the new database starts empty. The first start does not sync by itself: set `SYNC_INTERVAL_MINUTES` (the scheduler runs immediately) or run a sync as admin. Do not set `SEED_LOCAL_DATA=true` on such a deployment (it is ignored when Parquet files or GitLab settings are present). To go back to an earlier release, restore the `data/` backup you took before the update and run the older image tag on it (see the [deploy, update and roll back guide](docs/variants/how-to/deploy-update-rollback.md)).

**Install as an app (PWA).** A hosted instance served over HTTPS (or `localhost`) can be installed from the browser (install icon in the address bar, or *Add to Home Screen*). The service worker caches the app shell only; `/api/*` is never cached, so data always comes from the server.

---

## Variants

The TypeScript workspaces ship the dashboard in four forms from one code base (`packages/core` and `packages/ui`). Each instance owns its data and rules; nothing is shared between instances.

User and admin documentation for all variants (tutorials, how-to guides, reference, explanation): [`docs/variants/README.md`](docs/variants/README.md).

| Variant | What it is | Docs |
|---|---|---|
| Server (Docker) | Node 22 + Hono server with SQLite. The `Dockerfile` builds it | [`apps/server/README.md`](apps/server/README.md) |
| PWA | A hosted server over HTTPS can be installed from the browser; the app shell is cached, data is not | [Install as an app](#docker-evaluation) |
| VS Code extension | Dashboard in a webview with an Activity Bar issue tree and a status bar age. A Local profile syncs with your own token into SQLite; a Remote profile shows a hosted server | [`apps/vscode/README.md`](apps/vscode/README.md) |
| Desktop app | Tauri v2 app (Windows, macOS, Linux) with Local and Remote profiles, tray, and OS keychain | [`apps/desktop/README.md`](apps/desktop/README.md) |

Architecture and rationale: [`docs/architecture/ARCH_Master.md`](docs/architecture/ARCH_Master.md), section 8.

---

## Connecting Live GitLab Data

Once you are ready to analyze your actual projects, the transition is simple:

### 1. Configure the Environment
Copy the example environment file and fill in your GitLab URL and Token.
```bash
cp .env.example .env
```
Ensure you provide a Personal Access Token with the `read_api` scope, and specify the `PROJECT_IDS` (comma-separated) you want to sync.

### 2. Configure Your Rules
Rules determine how issues are classified (Bug, Feature, etc.), which labels place an issue in which workflow stage, how issues are grouped into contexts, and which quality checks apply.

**In the dashboard (no file editing):** click **Edit** (`Lock`) in the top bar and enter the admin password (`ADMIN_PASSWORD`, default `admin`) to unlock direct edit mode. Rule-backed panels (**Open Mix**, **Workflow State**, **Issue Quality Signals**, and the **ScopeBar**) display an **Edit** button that opens an anchored popover right next to the chart, while the edit bar at the top gives quick access to **Impact**, **Contexts**, **Projects**, **YAML** (direct YAML editor preserving comments), **Rule colours**, and **Earlier versions**. Each row shows live before/after issue counts and an inline colour swatch for the active theme. **Save & apply** writes the rules and reloads the dashboard. If a rule file cannot be read, or is valid but has no effect (a project claimed twice, or a second file for all other projects), the edit bar lists it with the reason, and **Edit YAML** next to an unreadable file opens it for repair. If a project's rules cannot be applied, the project is left out of the dashboard and a banner below the top bar names the team and the reason.

**Personal appearance themes:** click the palette button in the top bar (no admin login needed) to switch between **Dark / Light** mode and popular personal themes (**Bahonavi Insights**, **Catppuccin Mocha/Latte**, **Dracula / Alucard**, **GitHub**, **Nord**, **Tokyo Night / Day**, and **Gruvbox**). Choices are saved in your browser (`localStorage`) and do not affect other users.

**Several teams:** **More -> New team rule set** creates rules for one team and the projects you tick; all other projects keep using the default rule set. **Projects** changes the assignment later, and **Earlier versions** loads a previous version (or the version shipped with Insights for GitLab) back into the editor, where you can check its effect before saving.

**Starting from existing labels:** if your projects already use scoped labels such as `type::bug`, `impact::high` (or `severity::high`), `priority::1`, or `workflow::review`, **Suggest** in the type, impact, priority, and stage popovers proposes the matching rows. Labels that only mean "not started" (`To Do`, `todo`, `Backlog`, `open`) get no stage, because issues without a stage are in `Backlog` already. Inline swatches and **More -> Rule colours** change the default colours used for types, impacts, priorities, and stages in both themes.

**Where rules are stored:** `packages/core/templates/rules/default.yaml` is a read-only template. The first save from the dashboard copies the template rules to `data/rules/` and writes there from then on. `data/rules/` is gitignored and sits on the Docker data volume, so saved rules survive image rebuilds. The previous version of a file is kept in `data/rules/.history/` on every save.

**Direct YAML editing (in-browser or on disk):** click **YAML** in the edit bar (while unlocked) to view, copy, or edit the stored YAML directly—saving from the YAML editor validates syntax and rule constraints, preserves comments and formatting, and applies it to the dashboard automatically. You can also edit files directly on disk in `data/rules/` (or `packages/core/templates/rules/` before the first save; the dashboard picks the change up on the next read). Comments are dropped only when saving through the structured form editors.

### 3. Run the Server
Build and start the server; it syncs from GitLab on request or on a schedule:

```bash
npm ci
npm run build:ui
npm run start:server      # builds core and server, then listens on http://localhost:8501
```

`.env` is read from the working directory. Unlock **Edit** as admin and run a sync from the Admin Operations dialog, or set `SYNC_INTERVAL_MINUTES` (for example `60`) in `.env` and the server syncs on that interval. The first scheduled run is a full check of each project only if none is recorded in `insights.db` or the last one is older than `FULL_SYNC_INTERVAL_HOURS` (default 24), so a restart does not force one; further full checks run every `FULL_SYNC_INTERVAL_HOURS`. The scheduler is off by default; see [Operations Guide](docs/guidelines/GUIDE_Operations.md) section 6.

---

## Data Management & Testing

If you are developing locally and want to manage your synthetic datasets, use the built-in terminal manager:

```bash
npm run data
```
This CLI allows you to reseed specific projects, delete or reset them, and adjust the assignment rates or team sizes for realistic testing. `npm run seed -- --count 1000 --inject-errors` writes synthetic issues into `data/insights.db` directly. See [`apps/server/README.md`](apps/server/README.md).

> **AI Support**: A dedicated `SKILL.md` is provided in the repository to help AI assistants automatically detect, manage, and interact with the local data manager on your behalf.

---

## Security & Deployment

- **Least Privilege**: The `GITLAB_TOKEN` only requires `read_api`. Sync never requests write permissions. Writes from the issue drawer use each user's own personal access token (`api` scope), which the server never stores or logs; the server token is never used for writes. Run Insights behind HTTPS or a trusted network, because the token travels in a request header.
- **Persistent Storage**: If deploying via Docker, ensure the `./data` directory is mapped to a persistent volume. It holds `insights.db` and the saved rules in `data/rules/`.
- **Intranet Ready**: The dashboard is designed for internal team use or corporate VPNs. It has an `ADMIN_PASSWORD` (set in `.env`) for administrative actions such as running a sync and editing rules.

---

## Documentation

For deep technical insights, system architecture, and operational procedures, please refer to the comprehensive guides located in the `docs/guidelines/` directory:

- **[Variant documentation (docs/variants/README.md)](docs/variants/README.md)**: Diataxis guide (tutorials, how-to guides, reference, and explanation) for the server, VS Code extension, and desktop app.
- **[Specs (docs/spec/)](docs/spec/)**: `TSD_Core_TypeScript.md` (engine, store, sync, rule engine), `TSD_Server_Node.md` (hosted server), `TSD_Hosts.md` (VS Code extension and desktop app), and `TSD_Testing.md`.
- **[Developer Guidelines (docs/guidelines/GUIDE_Developer.md)](docs/guidelines/GUIDE_Developer.md)**: Details the core philosophy, coding standards, and contribution conventions.
- **[Operations Guide (docs/guidelines/GUIDE_Operations.md)](docs/guidelines/GUIDE_Operations.md)**: Explains the data update lifecycle, caching mechanisms, the UI-based Admin Panel, project auto-discovery, and how to automate pipeline runs using cron.

---

## License

MIT
