# How sync works

For: anyone who wants to know what Insights does between GitLab and the screen,
and why it behaves the way it does.

This page explains the design in plain words. For steps, see [Sync and run a
full check](../how-to/sync-and-full-check.md).

## Why reopening is instant

Insights keeps every issue it has downloaded in a SQLite database on the machine
that runs the core (the server, or your computer for a Local profile). When you
open the dashboard, it draws from that database first. It does not wait for
GitLab. A sync then starts in the background, and the screen updates when it
finishes.

This has three effects. The dashboard opens fast, even on a slow network. A
Local profile still shows its data when GitLab or the VPN is down. And the
freshness pill tells you how old the data is, so you know how far to trust it.

A Remote profile works differently. It asks the server each time, so it needs
the server to be reachable. The server itself draws from its own database.

## Delta sync: only what changed

A full download of every issue would be slow and would load GitLab. So Insights
remembers, for each project, the time of the newest issue update it has seen.
This is the cursor. A normal sync asks GitLab only for issues updated since the
cursor, and stores them by their ID, so a re-fetched issue replaces the old copy.

The cursor includes its own second, so an issue updated in the same second as
the cursor is fetched again, not lost. Fetching an issue twice does no harm.

A normal sync has these parts:

- **A cheap question first.** For a group of projects, Insights asks GitLab in one
  request when each project last changed. Projects with nothing new cost
  nothing more. GitLab gives this time to the second, so an update inside the
  cursor's own second may wait for the next change or the next full check.
- **Pages with their cursor.** Changed issues arrive in pages of 100. Insights saves
  each page together with the new cursor in one step. If the sync stops half way,
  for example when you close your laptop, the next sync continues from the last
  saved page.
- **Labels and milestones only when they changed.** GitLab can answer "nothing
  new" for these, which is cheap.
- **Parent and child links** are fetched only for the issues that changed.
- **Stage history for open issues.** To show how long an issue has been in its
  workflow stage, Insights reads the issue's label and reopen events from GitLab
  (two extra requests per issue, all pages). Only open issues whose history is
  missing, or was read before the issue last changed, are fetched, newest first,
  and at most 500 issues per sync. A new database or an update therefore shows
  the correct days in stage for the most recently changed issues first; older
  issues show it after some syncs, and until then they count from the last
  update, which can be too low. If these requests fail, for example because of a
  permission error, Insights logs a warning and the sync still succeeds.

Insights syncs at most three projects at once, and waits when GitLab asks it to
slow down. If one project fails, for example with a permission error, Insights
records the error for that project, shows it in the freshness popover, and
carries on with the others.

A sync error is not the only reason for a project to be missing from the
dashboard. Sync does not know your rules. If the rules of a project cannot be
applied when the dashboard is built, for example because `required_labels` has no
issue type to work with, that project is left out and the issues stay stored. The
dashboard says so with a banner and a line in the same popover. The next
dashboard build after you fix the rules brings the project back, without a new
sync.

## Why a full check exists

Delta sync asks "what changed since the cursor?" It cannot see an issue that was
deleted in GitLab, because a deleted issue does not appear in a list of changes.
It cannot see an issue that was moved to another project either. In rare cases it
can also miss an issue, for example when pages shift while issues change.

So Insights also runs a slower check, called the full check. Insights compares every
issue with GitLab, fetches issues that are missing or changed, and removes issues
deleted in GitLab. It asks GitLab for the ID and update time of every issue in a project, and compares
that list with the database. It then:

- fetches issues that are missing locally or newer in GitLab, and
- removes issues that are gone from GitLab.

It runs for each project about once a day by default, the first time a project is
synced, and when you force it with **Insights for GitLab: Full Check** in VS Code.
The exact limits are in [Configuration](../reference/configuration.md#sync-timings).
The popover field **Last full check** shows when the oldest project had its last
full check.

## The safety guards

Deleting data by mistake would be hard to undo, so the full check is careful
about deletions:

- Insights reads its own list of stored issues before it asks GitLab. An issue that
  someone creates while the check runs is therefore never taken for a deleted
  one.
- It does not delete an issue just because it is missing from the list. It asks
  GitLab about that one issue. It deletes it only if GitLab answers that it does
  not exist, or if GitLab returns it under another project or ID, which means it
  was moved.
- If a project has at least 20 stored issues and more than half seem to be
  missing, Insights deletes nothing and records an error for the project. That
  pattern looks like a bad answer from GitLab, not a real mass delete.
- If any step of the check fails, it changes nothing, and it does not mark the
  project as checked.

## What starts a sync

The timing depends on the variant. A server syncs on a timer if you set one. A
Local profile in VS Code or the desktop app syncs when it starts, on a timer,
and when you return to the window. You can always start a sync by hand. The
numbers are in [Configuration](../reference/configuration.md#sync-timings), and
the steps are in [Sync and run a full check](../how-to/sync-and-full-check.md).

Seeded demo data is not real. It carries no GitLab link, so a sync keeps it if
GitLab does not know the project: a GitLab "not found" for a project that has
stored issues is treated as local demo data and skipped.

## Related pages

- [Freshness indicator](../reference/freshness-indicator.md)
- [Instances and data](instances-and-data.md)
- The technical description: section 8.5 of
  [ARCH_Master](../../architecture/ARCH_Master.md).
