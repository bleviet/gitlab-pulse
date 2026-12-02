# How to sync and run a full check

For: anyone who wants fresher data, and admins who run a server.

This solves: knowing when each variant syncs by itself, how to start a sync
yourself, and how to run a full check.

A **sync** fetches the issues that changed since the last sync. A **full check**
is slower. Insights compares every issue with GitLab, fetches issues that are
missing or changed, and removes issues that were deleted in GitLab.
[How sync works](../explanation/how-sync-works.md) explains both.

## When syncs run by themselves

| Variant | Automatic sync |
|---|---|
| Server | Only if you set `SYNC_INTERVAL_MINUTES`. |
| VS Code, Local profile | When the extension starts, on a timer, and when the window gets focus. |
| Desktop, Local profile | The same as VS Code. |
| VS Code or desktop, Remote profile | Nothing to sync. The server does it. The app only re-reads the server from time to time. |

A full check also runs by itself for each project, once the time limit has passed
since its last one. The limits and all other timings are in
[Configuration](../reference/configuration.md#sync-timings).

A Local profile needs its token to sync. Without one it shows stored data but
never syncs.

If you use VS Code in several windows, only one window runs the automatic
sync. The others read the same database.

## Start a sync now

**VS Code.** Open the Command Palette and run **Insights for GitLab: Sync Now**. You can
also click the sync button at the top of the **Issues** view. A notification
tells you the result, for example `Updated 12 issues in 2 projects`.

**Desktop.** Right-click the tray icon (or open its menu) and choose
**Sync Now**.

**Any variant.** Click **Admin** (or **Ops**) in the top bar, authenticate if the
dashboard asks for the admin password, and click **Run Collector (L1)**. This
runs a sync. A Local profile needs no password. The result is listed in the
dialog.

**Server, as admin.**
- **Run Collector (L1)** syncs all tracked projects and also runs a
  full check for projects that are due.
- **Run Processor (L2)** does not contact GitLab. It recalculates the
  dashboard from the stored issues and the current rules.
- **Clear Cache & Reload** drops the cached dashboard and reloads it.

## Run a full check

**VS Code.** Run **Insights for GitLab: Full Check** in the Command Palette. It
checks every issue of your projects against GitLab, so it takes longer than
a normal sync.

**Desktop and server.** There is no button that forces a full check. Run
**Run Collector (L1)** or **Sync Now**. The full check starts by itself for each
project that is due: it never had one, or its last full check is older than the
limit. On the server the limit is `FULL_SYNC_INTERVAL_HOURS`. If you set it to 0,
only a project that never had a full check gets one. On the desktop the limit is
fixed. See [Configuration](../reference/configuration.md#sync-timings).

## Check the result

Look at the freshness pill in the top bar (in VS Code also the status bar item
`Insights · 4m ago`). Click the pill to see each project and any error. See
[Freshness indicator](../reference/freshness-indicator.md).

If a sync fails for one project, the others still finish. The failed project
shows its error in the popover. See [Troubleshooting](troubleshooting.md) if data
looks old.
