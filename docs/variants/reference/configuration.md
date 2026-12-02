# Configuration

For: admins who run the server, and anyone who edits a profile.

This page lists every server setting and every profile field, with defaults.

## Server settings (environment variables)

The server reads these from its environment. It also reads a `.env` file in
the folder it starts from. A variable already in the environment wins over the
file. The `.env` file can set `HOST` and `PORT` too. There is no `${VAR}`
substitution in `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `GITLAB_URL` | `https://gitlab.com` | Base address of your GitLab. |
| `GITLAB_TOKEN` | none | Token the server uses to sync, and to read tracked projects. Scope `read_api` is enough. |
| `GITLAB_DEFAULT_USER_TOKEN` | none | A token the issue drawer uses when the user has not connected their own. It can write comments and labels. Use only on a private, single-user server. |
| `PROJECT_IDS` | none | Comma-separated whole numbers. Empty entries are ignored. If empty, the server syncs the projects it already knows. A value such as `1,abc` stops startup. |
| `ADMIN_PASSWORD` | `admin` | Password for admin actions. See the guard below. |
| `HOST` | `127.0.0.1` (the Docker image sets `0.0.0.0`) | Address the server listens on. |
| `PORT` | `8501` | Port the server listens on. A whole number from 0 to 65535. |
| `SYNC_INTERVAL_MINUTES` | unset | Turns on the automatic sync. The first sync runs at start, and the next one this many minutes after each sync ends. Unset, empty or 0 or less turns it off. A value that is not a number stops startup. |
| `FULL_SYNC_INTERVAL_HOURS` | `24` | How often each project gets a full check (the slower check that finds deleted issues). 0 or less: only a project that never had a full check gets one, or a forced run. |
| `DATA_DIR` | `data` (the Docker image sets `/app/data`) | Folder with the database `insights.db` and the `rules` folder. |
| `INSIGHTS_RULES_TEMPLATE` | `packages/core/templates/rules` in the repository (the image sets `/app/packages/core/templates/rules`) | Template rules, used until `<DATA_DIR>/rules` holds a `*.yaml` file. |
| `INSIGHTS_UI_DIST` | `packages/ui/dist` in the repository (the image sets `/app/packages/ui/dist`) | The built web page. |
| `INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD` | unset | `1` allows the default password even when `HOST` is not local. For local tests only. |
| `INSIGHTS_MCP_ALLOWED_ORIGINS` | unset | Comma-separated browser origins allowed to call `POST /mcp`. Requests without an `Origin` header always pass. |
| `SEED_LOCAL_DATA` | unset | `true` (exactly) creates 1000 made-up issues in projects 101, 102 and 103 at start, with some errors on purpose. See the rules below. |

### The admin password guard

If `HOST` is not a local address (`127.x`, `::1` or `localhost`) and
`ADMIN_PASSWORD` is unset, empty or `admin`, the server stops with an error,
unless `INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1`. The Docker image listens on
`0.0.0.0`, so it always needs a real password.

### When seeding is skipped

`SEED_LOCAL_DATA=true` does nothing if any of these is true. The server logs the
reason.

- The database has a project.
- The database has an issue.
- `<DATA_DIR>/processed/issues_*.parquet` exists (left by a deployment from before the TypeScript server).
- `GITLAB_TOKEN` or `PROJECT_IDS` is set.

### Docker image defaults

The image sets `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=8501`,
`DATA_DIR=/app/data`, `INSIGHTS_UI_DIST=/app/packages/ui/dist` and
`INSIGHTS_RULES_TEMPLATE=/app/packages/core/templates/rules`. It runs as the user `node` (ID
1000) and exposes port 8501. A health check calls `/api/health` every 30
seconds.

### Shutdown

On `SIGINT` or `SIGTERM`, the server stops the scheduler, waits up to 10
seconds for requests in flight and up to 30 seconds for a running sync, then
closes the database. A second signal exits at once.

## Profile fields (VS Code and desktop)

A profile never contains a token. Tokens are in the secret storage of the host.

| Field | Used by | Meaning and rules |
|---|---|---|
| `id` | both | Made by the app. Letters, digits, `_` and `-`, 1 to 64 characters. It names the profile's folder. |
| `name` | both | Required. The dialog fills in the host name if you leave it empty. |
| `kind` | both | `local` or `remote`. The dialog does not let you change it after the profile exists. |
| `gitlabUrl` | Local | Address of GitLab. Must be an `http://` or `https://` address without a query, fragment or login. Default in the dialog: `https://gitlab.com`. Changing it deletes the profile's issues and rules. |
| `projectIds` | Local | Positive whole numbers. The dialog needs at least one. |
| `syncIntervalMinutes` | Local | Minutes between syncs. Default 5. The dialog accepts whole numbers of 1 or more. The VS Code extension and the desktop app accept 0, which turns off the timer (the sync at start still runs when the data is older than 2 minutes). |
| `serverUrl` | Remote | Address of an Insights server, for example `https://insights.example.com`. Same rules as `gitlabUrl`. |

## Sync timings

This section is the one place that lists the timings.

A **full check** compares every issue of a project with GitLab. Insights fetches
issues that are missing or changed, and removes issues that were deleted in
GitLab. See [How sync works](../explanation/how-sync-works.md).

### Server

| What | Value |
|---|---|
| Automatic sync | Off unless `SYNC_INTERVAL_MINUTES` is set. The first sync runs at start. The next one runs that many minutes after each sync ends. |
| Full check | For each project, when its last full check is older than `FULL_SYNC_INTERVAL_HOURS` (default 24). With 0 or less, only a project that never had a full check gets one, or a forced run. |

### VS Code and desktop, Local profile

These are built in. The profile's `syncIntervalMinutes` is the only setting.

| What | Value |
|---|---|
| Sync at start | Only if the data is older than 2 minutes |
| Sync on a timer | Every `syncIntervalMinutes` (default 5) |
| Sync when the window gets focus | Only if the data is older than 10 minutes |
| Full check | For each project, every 24 hours |
| VS Code scheduler lock | Heartbeat every 30 seconds. Stale after 2 minutes without one. |
| Desktop tray text | Updated every minute |

### Remote profile

| What | Value |
|---|---|
| Re-read of the server | About every 5 minutes, and on focus after at least 1 minute |

## Rule files

Rule set names use lowercase letters, digits, `-` and `_`, and start with a
letter or digit. Each save keeps the replaced file in a `.history` folder
next to it (the newest 20 per rule set).
