# Technical Specification: Overview View

**Status:** Implemented  
**Scope:** Current behavior of the primary dashboard view in `packages/ui/src/App.tsx`, `packages/ui/src/components/OverviewWorkspace.tsx`, `packages/ui/src/components/ScopeBar.tsx`, and `packages/ui/src/components/IssuePanel.tsx`.

## 1. Purpose

The Overview page is the main workflow health view. It combines issue flow, milestone timing, quality signals, and issue drill-down into a single curated screen.

## 2. Data Model Assumptions

The page renders from the Layer 2 analytics dataset and uses deduplicated issue IDs for headline visualizations where multi-context duplication would otherwise distort counts.

It also accepts:

- `quality_df` for supporting quality signals
- `stage_descriptions` from the loaded rule set
- `timeline_df` so milestone visuals can use pre-milestone-filter data

## 3. Unified Workspace Modes

The Overview uses one `100vh` workspace (`OverviewWorkspace` in `packages/ui/src/components/OverviewWorkspace.tsx`) controlled by a **Charts** toggle in the top-right navigation bar. Active facets and global scope filters persist across toggles and in URL query parameters (`?view=compact` when charts are hidden, plus `g_*` and `f_*`) for shareability and backwards compatibility.

| State | Purpose | Above / Beside the Issue Panel |
|---|---|---|
| Charts ON (default) | Visual flow & review cockpit | Persistent `78 px` Release Rail + `380 px` left analytics rail (`>= 1360px` Table) or 4-card top bento strip (`< 1360px` / Board) |
| Charts OFF (`?view=compact`) | High-density daily triage | Persistent `78 px` Release Rail + `SummaryBar` quick-filter pills (`Flow`, `Open by priority`, `Hints`) inside the panel header |

- Global scope filters (`ScopeBar` in `TopBar`) stay inline across screen sizes, combining a unified tokenized fuzzy scope picker (`Context`, `Milestone`, and `Team` when multiple exist—supporting multi-term queries such as `proj v14` and quick-apply pairs) with inline `30d`/`90d`/`1y`/`All` presets and a custom date popover (wrapping onto a second bar row below `960 px` instead of hiding behind a drawer or Filters button); active global scopes and board facets always appear as named removable chips in the issue panel toolbar.
- An ambient refresh/sync status button in `TopBar` exposes sync health, last sync timestamp, and app version on hover and triggers data reload on click.
- On a narrow window, board lanes keep a minimum width of 15rem and scroll sideways instead of squeezing cards; wide lanes wrap cards into multiple columns.

### 3.1 Release rail

`ReleaseTimeline` (`packages/ui/src/components/charts/ReleaseTimeline.tsx`) with `variant="compact"`: a soft band with a centre rail, round markers coloured by status (complete, incomplete, on track, overdue) that alternate above and below the rail in date order, their names next to them, and a pink line labelled "NOW" for today. The rail shows only milestones with a due date (a milestone counts as dated when any of its issues carries one); hover shows "Due:" with the ISO date. Month ticks sit on UTC month starts and step every k months so they fit the width. By default the date scale covers a one-year window, today − 182 days to today + 183 days. Centring the window keeps the next planned release visible even when it is months away, and a placeholder due date far in the future (for example `2100-01-01`) no longer compresses the scale. Dated milestones outside the window are left off the scale and counted instead: "‹ N earlier" sits at the left end of the tick row and "N later ›" at the right end, each shown only when N is non-zero. Clicking either switches to show-all, which fits the scale to every dated milestone; in that mode "1 year ›" at the right end switches back. The controls are keyboard accessible (`role="button"`, Enter/Space), and tick labels that would collide with a control are hidden. A milestone selected in the milestone filter stays on the rail even when it falls outside the window, and the window widens to include it. Dragging the rail (more than 4 px) or pressing ArrowLeft and ArrowRight (30 days per press) shifts the one-year window into the past or future, and Home returns to today; panning stops once the window would be more than 30 days beyond the earliest or latest dated milestone, and it is off in show-all mode. While the window is shifted, the control on the side where today lies becomes "‹ Today" or "Today ›" ("Return to today") and replaces that side's earlier or later control, the NOW line shows only while today is inside the window, and a selected milestone outside the window is no longer pinned. The show-all choice and the pan offset are local component state; they are not persisted and reset on reload. Milestones without a due date are not placed on the date scale. When any exist, a tray at the right end of the rail, outside the date scale, shows "{N} unscheduled" and "{M} open issues" (`120 px`; below `520 px` chart width a compact `56 px` tray shows only the ring and N). The tray is a button whenever unscheduled milestones exist, with Charts on or off. In the wide split it scrolls the Unscheduled Milestones panel (3.4) into view and briefly highlights it. In the top strip and with Charts off it toggles a popover under the rail with the same panel content; the popover closes on Escape (focus returns to the tray), on a click outside it, or with its close button, and row clicks keep it open. The tray border turns solid while the popover is open or an unscheduled milestone is the active milestone filter. If no milestone has a due date, the rail shows "No milestones with a due date." next to the tray. Clicking a milestone sets the milestone filter (4.2).

### 3.2 Summary pills

`SummaryBar` (`packages/ui/src/components/SummaryBar.tsx`), rendered in the left part of the board's toolbar row using counts computed by `buildSummaryGroups` (`packages/ui/src/lib/summary.ts`) from issues after global scope filters, independent of the board's facets.

| Group | Pill | Count | Board filter |
|---|---|---|---|
| Flow | Open | open issues | open issues |
| | New 7d | issues created in the last 7 days | created in the last 7 days, any state |
| | Closed 7d | issues closed in the last 7 days | closed in the last 7 days |
| Open by priority | P1, P2, ... Unset | open issues per priority, ordered by `priority_rank`, "Unset" last, each with a coloured dot | open issues of that priority |
| Hints | No milestone, Unassigned, Mixed | open issues with that quality signal | that quality signal |
| | Missing label, Missing field, Orphan task, No context | open issues with `MISSING_LABEL`, `MISSING_FIELD`, `ORPHAN_TASK` or `MISSING_CONTEXT`; the pill exists only while the count is above 0 | open issues with that signal |
| | Over cycle time | closed issues with `EXCEEDS_CYCLE_TIME`; the pill exists only while the count is above 0 | closed issues with that signal |

The first three Hints pills are always shown. The rule findings come from the validator (`quality_signals` and `quality_hints` of the issue, see the Layer 3 spec) and use the `FINDING_ITEMS` list in `summary.ts`; they are added after the first three, in the order above, with an alert icon.

There is no pill for all closed issues; the issue state switch in the toolbar (4.1) shows closed or all issues, with the charts hidden too. In the Charts layout, clicking a closed stage (such as `Done`) or segment in `Workflow State` selects closed issues as well.

Picking a pill replaces the board's filter (the search text is kept) and shows the pill as pressed; picking it again resets the board to all open issues.

### 3.3 Lane headers

Each lane header (`packages/ui/src/components/IssueBoard.tsx`) renders directly above its lane:

- the stage name and the number of cards in the lane,
- a thin stacked bar of the lane's issues by priority,
- one compact pill per priority: a coloured dot and the count. The dot colours follow `priority_rank` (`buildPriorityColorMap`) and match the summary's priority pills.

The header counts ignore the stage and priority filters, so every lane keeps its full priority mix. Picking a lane pill refines the current filter with that stage and priority (and open issues, unless a state is set); picking it again removes the refinement.

### 3.4 Responsive Hybrid Charts Layout

When **Charts** is ON, `OverviewWorkspace` (`packages/ui/src/components/OverviewWorkspace.tsx`) renders a single-viewport (`100vh`) responsive hybrid cockpit:

- **Top strip (full width):** `ReleaseTimeline` in compact rail style (`78 px` height, always visible whether Charts is ON or OFF).
- **Wide desktop (`>= 1360px` in Table view):** two-column split with a `380 px` left analytics rail (`Open Mix` with side-by-side Open Priority and Open Type donuts plus clickable color legends, horizontal stacked `Workflow State` bars across open stages and closed terminal stages with inline priority counts, `Daily New vs. Closed`, and `Issue Quality Signals`, and the `Unscheduled Milestones` panel) beside the full-height `IssuePanel`.
- **Narrower viewports (`< 1360px`) or Kanban Board view:** collapses to a single 4-cell bento strip above `IssuePanel` so the board or table uses full horizontal width.
- **Unscheduled Milestones panel:** `UnscheduledMilestonesChart` lists milestones that have no due date and at least one open issue, sorted by open issue count and then by natural title order. Each row shows the open count and a bar scaled to the largest row. A `Total` / `Priority` / `Type` toggle switches the bar between one segment and open issues stacked by priority or issue type (colours match `Open Mix`; a legend appears in the stacked modes). At most 6 rows are shown, followed by "+k more without a due date"; a selected milestone beyond the cap replaces the last visible row. A footnote counts milestones without a due date whose issues are all closed, which are hidden. Hover shows the open/total counts, the age of the oldest open issue, and the breakdown. Clicking a row sets the global milestone filter, like a timeline marker (4.2). The panel is only rendered when at least one such milestone exists. It sits in the left rail under `Issue Quality Signals` in the wide split only; in the top strip and with Charts off the same content opens as a popover from the release rail tray (3.1), so the strip keeps its four cards.
- **Unified toolbar:** `IssuePanel` displays the issue count, the issue state switch (4.1), and named removable filter chips (`Clear all` when filtered) on the left, with search (`Ctrl/Cmd+K`), Table/Board switch, and `Fit`/10/20/30 paging on the right. `Fit` computes row counts from the panel body height so the table fills the remaining viewport without page scrolling.
- Clicking any chart segment (`PriorityDonut` slice, legend item, or center, `WorkflowStateRow` stage label / priority segment, `DailyVelocityChart` point, or `QualitySignalsChart` bar; `UnscheduledMilestonesChart` rows set the milestone filter instead of `facets`) updates `facets` and sets `activeChart`, dimming sibling elements cleanly. Clicking the active target again or removing its named chip clears the filter while preserving search text.

### 3.5 Count / percent switch

A segmented control next to the Charts toggle in `TopBar` (`#` and `%`, group label "Show numbers as") sets `valueMode` (`"count"` or `"percent"`). It is always visible, because the board lanes use it with Charts off. The choice is kept in `localStorage` (`pulse_value_mode`, default `count`) and is not a URL parameter, so it is not part of the shared-link contract. Percentages are whole numbers from `formatShare` (`packages/ui/src/lib/analytics.ts`): `<1%` for a nonzero share under 0.5%, `0%` for an empty total.

| Chart | Percent mode shows |
|---|---|
| `Open Mix` donuts | slice labels and legend items as a share of the donut total; the center stays the absolute count |
| `Workflow State` | segment labels as a share of the stage; the right-hand number as the stage's share of the issues in all rows above the divider (closed-only rows below it: of all closed-only rows); bar geometry is unchanged |
| `Issue Quality Signals` | the right-hand number as a share of open issues. The chart is driven by `quality_signals` of open issues, so it has a bar for every signal that flags an open issue, rule findings included (`Missing Label`, `Missing Field`, `Orphan Task`, `Missing Context`); `EXCEEDS_CYCLE_TIME` applies to closed issues and has no bar |
| `Unscheduled Milestones` | the right-hand number as a share of all open issues in unscheduled milestones; legend items as the same share |
| Board lane priority pills | the priority's share of the lane's issues; the lane title keeps the count |
| `DailyVelocityChart` | unchanged |

Tooltips show both the count and the share in either mode (the release rail tooltip always shows "Issues: closed/total closed (share)").

## 4. Interactions

### 4.1 Board filter

The board is always visible and shows all open issues until something filters it. Its filter is a set of facets (`stage`, `state`, `priority`, `issue_type`, `signal`, `recent`, `day` with `day_kind`, `query`) in `packages/ui/src/lib/facets.ts`:

- a summary pill sets the base facets (3.2),
- a lane pill adds `stage` and `priority` (3.3),
- a chart click in the Analytics layout sets the facets the segment stands for: an `Open Mix` slice or legend item sets open `state` with its `priority` or `issue_type` (and the donut center selects all open issues), a workflow-state bar sets its stage, bucket state (`opened`, `closed`, or `all`), and priority, a velocity point sets the day and `created` (`state: "all"`) or `closed` (`state: "closed"`), and a quality bar sets the signal on open issues (3.4),
- the search field in the board's toolbar sets `query` (4.5).

Open issues are the default: a missing `state` means `opened`. There is no state chip; the issue state switch shows the state.

The issue state switch is a segmented control (`Open`, `Closed`, `All`, group label "Issue state") in the `IssuePanel` toolbar after the issue count. Its pressed button follows `state ?? "opened"`, so a chart click moves it. `Closed` and `All` set `state` (and `f_state` in the URL); `Open` removes it, so the view equals the unfiltered default.

When the state is open, a search is active and no open issue matches, Pulse searches the closed issues alone (with the same filters and description hits, and its own exact-then-fuzzy matching, so closed issues never change what the open search shows). The closed search runs once typing pauses (250 ms), not on every keystroke, so the hint appears after that pause. If at least one matches, the table or board is replaced by "No open issues match. N closed issue(s) match:" with a "Show closed issues" button that sets `state` to `closed`. The buttons of the switch show no counts, so no extra search runs while the open search finds issues.

While the board is filtered, a row under the toolbar shows one removable chip per facet (except `state`) and per active global scope filter (team, context, milestone, time range), "Clear all" and the issue count.

### 4.1.1 URL state

The facets, the picked summary pill, and active global scope filters are mirrored into query parameters (`summary`, `f_stage`, `f_state`, `f_priority`, `f_issue_type`, `f_signal`, `f_recent`, `f_day`, `f_day_kind`, `f_query`, `f_desc`, `f_assignee`, `f_label`, `g_team`, `g_context`, `g_milestone`, `g_preset`, `g_start`, `g_end`; the layout uses `view`), so a refresh or a shared link restores the same workspace view. Malformed values are ignored.

The open issue drawer (4.3) adds `issue=<issue id>`. It follows the same rule: a value that is not a positive integer is ignored. Opening a drawer pushes a history entry; changes to the other parameters replace the current entry. Filter changes made while the drawer is open therefore share the drawer's history entry, so Back closes the drawer and restores the filters from before it was opened.

### 4.2 Milestone synchronization

The release timeline and milestone scope filter are synchronized bidirectionally through session and URL state. Selecting a milestone from the timeline updates the milestone token in `ScopeBar` (`g_milestone`), and clearing it via the token/toolbar chip resets timeline selection state.

### 4.3 Issue board and table

The issue panel (`packages/ui/src/components/IssuePanel.tsx`) opens as the Table; users switch between Table and Board directly in the toolbar.

**Paging.** The page bar on the right of the chips row sets how much is shown, with previous/next buttons when there is more than one page. The table's sizes are `Fit` (default), `10`, `20`, and `30`; the board shows `10` (default), `20`, or `30` cards per lane.

Fit measures the available viewport height below the panel head via a `ResizeObserver` and window resize listener (clamped to 5–100 rows), avoiding polling timers.

- **Table** (`IssueTable.tsx`, `@tanstack/react-table`): sticky column headers with client-side sorting and hierarchical parent-before-child ordering by default.
- **Board** (`IssueBoard.tsx`): lanes aligned to workflow stages with horizontal scroll syncing between lane headers and lanes.

**Opening an issue.** A plain left click on a row title or a card title opens the issue in the issue drawer (`IssueDrawer.tsx`) instead of leaving Pulse. Ctrl/Cmd/Shift/Alt+click and middle-click keep the link behavior and open the issue in GitLab in a new tab; the link keeps its GitLab `href`, so "copy link" still copies the GitLab URL. Either way the click still marks the issue as the current one for the standup walk-through. The drawer shows the live GitLab details with a compact Pulse strip above them (stage and days in stage, age, stale marker, quality hints, parent and children as links to other issues). While the details load, when GitLab is unavailable, and in the demo, the strip is replaced by the full Pulse fact list (stage, age, priority, assignee, milestone, team, labels, hints, parent and children). Images attached in GitLab are shown through an authenticated proxy (GitLab 17.4 or later; otherwise they fall back to the direct GitLab URL). A plain click on an image in a description or comment opens a modal preview (`role="dialog"`, focus on its close button, "Open original in GitLab" when the image is linked); the close button, a click on the backdrop, or `Escape` closes only the preview and returns focus to the image's link. Modified and middle clicks keep opening the link in GitLab, and an upload image that has not loaded yet does nothing when clicked. The drawer also lets a connected user comment and edit labels. Clicking another title while the drawer is open swaps the issue; `Escape` or the close button closes it; `Escape` is ignored while focus is in a text field or while another popover, dialog or menu is open, so it never discards a comment draft. See `TSD_Layer3_PresentationLayer.md` for the endpoints.

### 4.5 Search field (Ctrl/Cmd+K)

`IssueSearchInput` (`packages/ui/src/components/IssueSearchInput.tsx`) renders directly in the toolbar DOM, widens on focus or non-empty text, focuses on `Ctrl/Cmd+K`, and filters client-side via `filterIssuesBySearch` (`packages/ui/src/lib/search.ts`) with exact multi-token matching and typo-tolerant fuzzy fallback.

A term that contains `::` or starts with `~` (one `~` is stripped) is a label term: it matches only when a whole name in `labels` or `contexts` equals it, ignoring case, with no substring or fuzzy matching, also in the fuzzy fallback of the other terms.

**Facets added to the search.** `IssueFacets` has three more keys, all new URL parameters (the existing `view`, `summary` and `f_*` keys are unchanged): `desc` (`f_desc=1`) lists description-only hits, `assignee` (`f_assignee`) and `label` (`f_label`) filter by an exact name, ignoring case. `assignee` is compared with the assignee as shown (`assigneeName`: an empty assignee is `Unassigned`); `label` matches a whole name in `labels` or `contexts`. `applyFacets` applies both in its filter loop, so they combine with every other facet. `cleanFacets` keeps `desc` only together with `query`, so removing the query (the clear button, an empty box, or the `Search` chip) also removes `desc`. Chips: `Including descriptions`, `Assignee: X`, `Label: Y`, each removable. A chart or summary pill click keeps `query`, `desc`, `assignee` and `label` (`keepSearchFacets`) and replaces the other facets; the summary pills ignore these four keys when deciding which pill is active.

**Suggestions.** `IssueSearchInput` is an ARIA combobox (`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, a `listbox` of `option`s that never takes focus; the mouse-down is cancelled so the input keeps it). The pure logic is in `lib/searchSuggestions.ts`. `IssuePanel` builds the distinct assignees, labels (`labels` and `contexts`) and milestones of its `issues` once per dataset (`buildSuggestionSource`), so typing only filters short lists. For the last whitespace-separated token the list shows `Search text "<text>"` first, then assignees, labels and milestones whose name contains the token (ignoring case; at most 5 per kind and 12 in total), each with its kind. A leading `@`, `~` or `%` on the token limits the list to assignees, labels or milestones and highlights the first of them; otherwise `Search text` is highlighted. ArrowUp/ArrowDown move (wrapping), Enter picks, Escape closes the list (a second Escape blurs), Tab closes it, a click picks. Picking a field removes the token from the text, and the words directly before it that are words of the picked value (typing `ux deb` and picking the label `UX debt` leaves no `ux`), so a multi-word name does not leave a stray search word; the rest stays the query and sets the `assignee` facet, the `label` facet, or the global milestone filter (`onSetMilestone`, which `App` implements with the same `setGlobalFilters` the scope bar uses). Picking `Search text` keeps free text. A last token that starts with `@` or `%` is an unfinished shortcut and is not searched as text while it is last (`activeSearchQuery` in `lib/search.ts`, used by `applyFacets` and the description search), so typing `@em` does not empty the list; once a space follows, it is an ordinary word. IME composition keys (`isComposing`) are ignored by the box. a typed `~x` is still an exact label term as before.

**Filtering from the list.** In the table the assignee and milestone cells (not an empty milestone) and the context labels are buttons (`cell-filter-btn`, title "Filter by this assignee" and so on) that set the `assignee` facet, the global milestone, or the `label` facet; the assignee on a board card does the same for the assignee. The click does not bubble, so it does not open the issue.

**Description hits are opt-in.** The search also covers descriptions, which are not in the payload. When the query has a term that is not a label term and has at least 3 characters (`hasDescriptionTerm`), `IssuePanel` calls `searchIssueTextIds` through `useIssueTextHits` (`lib/useIssueTextHits.ts`) 250 ms after typing stops; at most one request is in flight (a query that is due meanwhile waits, only the newest is kept and sent when the pending request settles), an answer for an older query is dropped, a failed request is ignored, and the demo has no database and finds nothing. The hits (issue ids, best match first) go to `applyFacets` and `filterIssuesBySearch(issues, query, textHits)` only when `desc` is set and the view is the table (`IssuePanel` passes no hits otherwise): the issues matched by the fields come first, then the other hits in hit order, and label terms must hold for these too, so the list and every count derived from it (issue count, covered count, lane and stage counts) agree. We made them opt-in because a name typed to narrow the list by assignee would otherwise pull in every issue whose description mentions that person. Without `desc`, the panel computes the description-only hits that pass the other facets and the covered filter and, if there are any, shows a one-line status above the list: "Also found in N descriptions" with a **Show** button (sets `desc`), or, in the board, the hint "Switch to the table to see them". With `desc` in the table, `IssueTable` receives the ids of the description-only hits (`descriptionIds`), sorts the field matches and the hits as two groups, keeps them apart when a column sort is applied, and puts a full-width group row "Found in descriptions (N)" with a **Hide** button before the first hit on the page. Each such row shows the excerpt under its title (`IssueSnippet`), preceded by an "in description" marker. The Fit page size reserves a row for the notice and one for the group row. The panel computes the description-only set only when there are hits and reuses the list it already built for one of the two sets. Snippets are expensive, so `IssueTable` reports the issue ids of its page (`onPageIssueIds`) and `useIssueTextSnippets` (`lib/useIssueTextSnippets.ts`) calls `fetchIssueTextSnippets` for the description-only hits on that page, with the query the hits answer (`useIssueTextHits` returns it with the ids), so snippet requests follow the debounced hit answers and not every keystroke; the previous snippets stay while only the page changes, and against an older server without the snippets route the table shows no snippets. The core marks hits with U+0002 and U+0003 and the component renders them as `<mark>` elements, so description text is never interpreted as HTML. We chose a trigram full-text index in the local SQLite over shipping descriptions in the payload because the payload is loaded once and kept in memory, and descriptions would multiply its size; see `TSD_Core_TypeScript.md`, section 2.

### 4.6 Reactive Execution Model

The endpoint `/api/dashboard` returns the collapsed issue dataset once (cached in `PulseEngine`). All filtering, sorting, paging, summary counts, and SVG chart rendering run synchronously in React `useMemo` hooks without server round-trips.

### 4.7 Keyboard navigation

The dashboard has Vim-style keys for the list, the drawer and the views. The user-facing table is in the README ("Keyboard shortcuts"); this section describes the design.

**Modules.** `lib/keymap.ts` is pure: the `BINDINGS` table (command id, key sequences, context, cheat sheet group and label), `eventToken` (a `KeyboardEvent` to a token such as `j`, `G`, `Ctrl-d`, `Shift-Space`), and `createKeymap`, a parser with a numeric count prefix, multi-key sequences and a one second sequence timeout (the clock is passed in, so it is testable without timers). `lib/vimKeys.ts` holds the one window `keydown` listener (`useVimKeys`, mounted by `App`) and a small command bus: components register `useCommandHandler` and return `true` when they acted, and only then is the key's default prevented. `lib/listCursor.ts` is the pure cursor movement over lanes (the table is one lane, the board one per column). Components own what their command does: `IssuePanel` the cursor, paging, filters and copy; `IssueSearchInput` the search focus and prefixes; `IssueDrawer` the editor keys; `ScopeBar` `gs`; `App` the views, charts, New issue and the cheat sheet.

**Contexts.** The keymap has two contexts, `list` and `drawer` (an issue is open). `j`/`k` exist in both; `gg`, `G`, paging, `h`/`l` as columns, `Enter` and the arrow keys are `list` only; `a l m d e r` are `drawer` only, which is how `l` can mean "next column" in the list and "edit labels" in the drawer.

**Guards.** The listener ignores an event that is already `defaultPrevented`, an IME composition (`isComposing`, `keyCode` 229), a target that left the page during the same event (a dialog that just closed), a target in a text entry (`input`, `textarea`, `select`, `contenteditable`, `[data-markdown-editor]`), and any open `dialog`, `alertdialog`, `menu` or visible `listbox`; a hidden listbox does not count (the issue search keeps one in the page). Enter and Space are left to a focused button, link or checkbox. Meta is never taken. Alt is not taken with a letter or digit (so `Alt+ArrowLeft` in the drawer is unaffected), but passes with a symbol, because AltGr and Option layouts type `@` and `~` that way. Ctrl is not taken except `Ctrl+d` and `Ctrl+u`, so `Ctrl+F` (the find widget of VS Code) and every other browser shortcut keep working. The window listener runs in the bubble phase, after component handlers, so a menu or combobox that handles an arrow key itself wins.

**Why a preference.** Single-character shortcuts that cannot be turned off fail WCAG 2.1.4 (Character Key Shortcuts) for speech input and for users who press keys by accident. The preference **Keyboard shortcuts (vim-style)** (`localStorage` key `pulse_keyboard_shortcuts`, `on` by default) is in the Appearance picker and in the cheat sheet; when off, no single-key binding fires and the cursor is hidden. `Ctrl/Cmd+K` (`IssueSearchInput`) and the `Escape` and `Alt+ArrowLeft` handlers of the drawer are separate listeners and do not depend on it.

**Why `Space` too.** VS Code can reserve `Ctrl+d` in a webview, and a browser binds it to bookmarking, so `Space` and `Shift+Space` also page half a page. They and the arrow keys move the cursor only when it is already shown, otherwise they keep scrolling the page. `Escape` hides the cursor (list context) or, with a sequence pending, cancels it.

**The cursor.** `IssueTable` and `IssueBoard` report the issue ids they show, in order, after TanStack sorting and paging (`onPageIssueIds`, `onLaneIds`), so the cursor never repeats the sort logic. `IssuePanel` keeps `cursorId` (null until a key moves it), marks the row or card with `aria-current="true"` and a token-based outline, scrolls it into view, and announces `Issue #<iid> <title>` in a polite live region. When the list changes, the cursor stays on its issue as long as the issue is in the filtered, sorted list; if it is only off the page (the Fit page size shrinks when the drawer narrows the table, a sort, a new page size), the page follows it, using the full row order that `IssueTable` reports (`onOrderIds`) or, on the board, the default card order of its column. This applies to the issue open in the drawer first, then to the cursor, and only when the page size or the list changes, so a page the user turns is not undone. The cursor goes to the first row only when its issue is gone from the list. `]` and `[` put it on the first row of the new page. With the drawer open, `j`/`k` move along the list and open the neighbour (`onShowIssue`, the same call as a click). At the edge of the page they change the page and open its first (`j`) or last (`k`) issue: the panel records where to land and the cursor effect that already follows the reported lanes completes the move. On the board the same column is used, and only when that column has issues on the next page (its count exceeds `(page + 1) * pageSize`); otherwise the drawer stays where it is, as it does at the first and last page. The page is scrolled only when a key moved the cursor, never when the data reloads. After the drawer closes with `Escape` the cursor stays on the issue that was open: the drawer calls `preventDefault` on the Escape it consumes, because a browser renders React's update between two listeners of one event, and the keymap would otherwise take the same Escape as "hide the cursor" in the list context.

**Editors.** The drawer's editor keys click the Edit button (`data-edit="assignees|labels|milestone|dueDate|description"`) or focus the comment box, so an editor that the Edit button does not offer (no token, no edit endpoint on the server, already open) is not opened, and nothing is written by a key.

**Other commands.** `g` shows a which-key hint (`WhichKey`, `role="status"`) with the keys that can follow. `@ ~ %` fill the issue search with the prefix, after a space when there is text, and open its suggestions. `x` and `X` call the same code as a chip and **Clear all**. `yy` and `yu` copy `<project path>#<iid>` (the path is read from the issue link, as in the project inventory; `#<iid>` when it cannot be) and the link, and report through a short status message (`role="status"`); a clipboard failure reports an error. The target is the issue of the drawer, else the one under the cursor. `gx` clicks a temporary `<a target="_blank" rel="noopener noreferrer">` (`openInNewTab`), not `window.open`, because the desktop app (WebKitGTK) and the VS Code webview open links only through the click handlers they install; `navigator.clipboard` is missing outside a secure context (the server over plain http), so copying is wrapped in try/catch and reports an error, and `dispatchCommand` isolates a throwing handler. The cheat sheet (`ShortcutsDialog`) is a modal `role="dialog"` with a focus trap that closes on `Escape` or `?` and returns focus to where it was. The URL parameters (`view`, `summary`, `f_*`, `issue`) are unchanged; the keys only call the code that clicks do.

## 5. Notes on Scope

- The unified Overview workspace (with toggleable Charts and persistent Release Rail) is the sole presentation view; the legacy Custom View layout builder has been removed.
