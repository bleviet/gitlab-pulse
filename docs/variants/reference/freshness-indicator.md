# Freshness indicator

For: anyone who wants to read the freshness pill, the status bar item or the
tray text.

This page lists every state, the thresholds, the fields of the popover and its
actions.

## The pill in the top bar

The pill sits in the top bar of the dashboard in every variant. It shows a
coloured dot, a label, and a small spinning arrow while it syncs or reloads.
Its age text is recalculated every 30 seconds. Click it to open the popover.

The pill picks the first state that applies, from the top of this table:

| Order | State | Label | When |
|---|---|---|---|
| 1 | Syncing | `Syncing…` | A sync is running. |
| 2 | Error | `Sync error · 4h ago` (or `Sync error` with no time) | At least one project has a stored error from its last sync. |
| 3 | Unknown | `Never synced` or `Last sync: <text>` | There is no last-sync time. |
| 4 | Fresh | `Updated 3m ago` | The last sync was less than 15 minutes ago. |
| 5 | Aging | `Updated 6h ago` | The last sync was 15 minutes to 24 hours ago. |
| 6 | Stale | `Stale · 2d ago` | The last sync was more than 24 hours ago. |

The time part reads `just now` (under a minute), `<n>m ago`, `<n>h ago` or
`<n>d ago`. Each unit is rounded down.

The 15-minute and 24-hour limits are fixed. They are not settings.

Demo data from the seeder counts as synced at the time it was created, so it
starts fresh and then ages like real data.

## The popover

The popover is titled **Data Freshness**.

| Field | Meaning |
|---|---|
| Last sync | Age and local date and time of the last sync, or `Never`. |
| Last full check | Age and date of the last full check (Insights compares every issue with GitLab). With several projects, it is the oldest one. `Never` if a project never had one. |
| Scheduler | `Auto-sync off`, `Auto-sync every 5 min`, or `Auto-sync every 5 min · next in 3m`. `Auto-sync status unavailable` if the status cannot be read. |

The table under the facts has one row per project:

| Column | Meaning |
|---|---|
| Project | `#<project id>`, and below it the project's last error, if any. If the dashboard leaves the project out because its rules could not be applied, a second line reads `Not shown: <reason>`. |
| Issues | Number of issues stored for the project. |
| Updated | Age of the project's newest update, or `—`. |

The line `Not shown: ...` is different from a sync error. The sync worked and the
issues are stored, but the rules of the project cannot be applied, so it is
missing from the dashboard. The pill does not change its state for it. A banner
below the top bar lists the same projects and reasons. See [A project is missing
from the dashboard](../how-to/troubleshooting.md#a-project-is-missing-from-the-dashboard).

At the bottom, the version appears as `v<version>`.

## Actions

| Button | What it does | Who sees it |
|---|---|---|
| **Reload data** | Reads the dashboard data again from the server or the local database. It does not contact GitLab. | Everyone. Disabled while a reload runs. |
| **Admin operations** | Opens the Admin Operations dialog with **Run Collector (L1)**, **Run Processor (L2)** and **Clear Cache & Reload**. | Only when you are logged in as admin. A Local profile always counts as admin. |

## VS Code status bar

| Text | When |
|---|---|
| `Insights · Set up` | No profile yet. |
| `Insights · 4m ago` | Local profile, with the age of the last sync. |
| `Insights · Not synced` | Local profile with no sync yet. |
| `Insights · Syncing 2/3` or `Insights · Syncing…` | A sync is running, with the number of finished projects. |
| `Insights · Remote` | A Remote profile is active. |
| `Insights · Sync error · 4h ago` | The last sync failed. |
| `Insights · Unavailable` | The profile could not be opened, for example because `node:sqlite` is missing. The tooltip says why. |

The text is recalculated every 30 seconds.

## Desktop tray

The first, greyed-out line of the tray menu and the tray tooltip show:

| Text | When |
|---|---|
| `Insights · Set up` | No profile. |
| `Insights · Syncing 2/3` or `Insights · Syncing…` | A sync is running. |
| `Insights · Updated 4m ago` | The time since the last sync. |
| `Insights · Not synced` | No sync yet. |

The text is refreshed every minute and after each sync.
