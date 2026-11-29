# Commands

For: users of the VS Code extension, and developers and admins who run commands
in a terminal.

This page lists the VS Code commands, the npm scripts of the repository, and
the data tools of the server with their flags.

## VS Code commands

Open the Command Palette with `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) and type
the title.

| Title in the palette | Command id | What it does |
|---|---|---|
| **GitLab Pulse: Open Dashboard** | `gitlabPulse.openDashboard` | Opens the dashboard in a tab. With no profile, it shows the **Connect GitLab Pulse** dialog. |
| **GitLab Pulse: Sync Now** | `gitlabPulse.syncNow` | Syncs the active profile now. Shows a notification with the result. A Remote profile answers that its server does the syncing. |
| **GitLab Pulse: Full Check** | `gitlabPulse.fullReconcile` | Syncs, and also runs a full check on every project: Pulse compares every issue with GitLab, fetches issues that are missing or changed, and removes issues deleted in GitLab. |
| **GitLab Pulse: Switch Profile** | `gitlabPulse.switchProfile` | Shows a list of profiles and an **Add connection…** entry. |
| **GitLab Pulse: Configure Connection** | `gitlabPulse.configureConnection` | Opens the dashboard so you can add or edit a profile. It opens the same view as **Open Dashboard**. |

The extension also adds:

- An Activity Bar icon **GitLab Pulse** with a view called **Issues**. The view
  has two buttons: sync and open the dashboard. With no profile, it shows
  `No GitLab Pulse connection yet.` and a **Configure Connection** link.
- A status bar item on the left. Its text is one of `Pulse · Set up`,
  `Pulse · 4m ago`, `Pulse · Not synced`, `Pulse · Syncing 2/3`,
  `Pulse · Syncing…`, `Pulse · Remote`, `Pulse · Sync error · 4h ago` and
  `Pulse · Unavailable`. Clicking it opens the dashboard.

VS Code also has its own command **Extensions: Install from VSIX...** to install
the `.vsix` file.

## npm scripts in the repository root

Run these from the repository root. They need Node.js 22 and `npm ci` first.

| Script | What it does |
|---|---|
| `npm test` | Runs the tests of every workspace that has them. |
| `npm run build` | Builds every workspace that has a build script. |
| `npm run typecheck` | Type-checks every workspace. |
| `npm run start:server` | Builds core and the server, then starts the server. |
| `npm run dev:server` | The same, with rebuild and restart on changes. |
| `npm run dev:ui` | Starts the web page dev server on port 5173, passing `/api` to port 8501. |
| `npm run build:ui` | Builds the web page into `packages/ui/dist`. |
| `npm run test:contract` | Builds core and the server, then runs the contract tests against both servers. Needs `uv`. |
| `npm run seed -- <flags>` | Creates synthetic issues in `pulse.db`. |
| `npm run data -- <flags>` | Manages synthetic data. Without flags it opens an interactive menu. |
| `npm run export-demo -- <flags>` | Writes the static demo data file. Run `npm run build:demo -w @gitlab-pulse/ui` first. |

### Workspace scripts

| Command | What it does |
|---|---|
| `npm run build -w @gitlab-pulse/vscode` | Builds the extension. |
| `npm run package -w @gitlab-pulse/vscode` | Writes `apps/vscode/gitlab-pulse-<version>.vsix`. |
| `npm run test:integration -w @gitlab-pulse/vscode` | Runs the tests inside a real VS Code. |
| `npm run build -w @gitlab-pulse/desktop` | Type-checks and builds the desktop web part. |
| `cd apps/desktop && npm run tauri dev` | Runs the desktop app in development mode. |
| `cd apps/desktop && npm run tauri build` | Builds installers for the current system. |
| `npm run test:e2e -w @gitlab-pulse/desktop` | The desktop end-to-end test. The documented way to run it is `apps/desktop/e2e/run-in-docker.sh`. |

## Server data tools

These work on `<DATA_DIR>/pulse.db` (the folder `DATA_DIR`, default `data`).
Run them from the repository root with Node.js 22. Each command builds core and
the server first. The package also declares the binaries `pulse-seed`,
`pulse-data` and `pulse-export-demo`.

```bash
npm run seed -- --count 1000 --inject-errors --seed 42
npm run data
npm run data -- --action list
npm run data -- --action seed --project-ids 101,102 --count 500 --seed 7
npm run data -- --action delete --project-ids 101 --clear-state
npm run data -- --action process
npm run data -- --action reset --project-ids 101,102 --count 500
npm run data -- --action delete-all --include-synced
npm run data -- --action seed --project-ids 7 --force
```

### `npm run seed` flags

| Flag | Meaning |
|---|---|
| `--count <n>` | Number of issues. Default 1000. |
| `--projects <ids>` | Comma-separated project IDs. Default `101,102,103`. |
| `--inject-errors` | Adds quality problems on purpose. |
| `--output <dir>` | The data folder that holds `pulse.db`. Default `DATA_DIR` or `data`. |
| `--seed <n>` | Random seed, for repeatable output. |
| `--assignment-rate <r>` | Share of issues with an assignee, 0.0 to 1.0. Default 0.95. |
| `--max-team-members <n>` | Most distinct assignees. Default 12. |
| `--dashboard-url-base <u>` | Base address of the issue links. Default `http://localhost:8501`. |
| `--force` | Replace projects whose data was synced from GitLab. |

### `npm run data` flags

| Flag | Meaning |
|---|---|
| `--action <name>` | `menu` (default), `list`, `seed`, `delete`, `delete-all`, `process`, `reset`. |
| `--project-ids <ids>` | Project IDs for `seed`, `delete` and `reset`. |
| `--count`, `--inject-errors`, `--seed`, `--assignment-rate`, `--max-team-members`, `--dashboard-url-base` | As for `seed`. |
| `--data-path <dir>` | Data folder. Default `DATA_DIR` or `data`. |
| `--rules-path <dir>` | Rules folder. Default `<data folder>/rules`, then `app/config/rules`. |
| `--clear-analytics` | Accepted only for compatibility. It prints a note. |
| `--clear-state` | Also resets the sync cursors of the remaining projects, so the next sync starts over. |
| `--include-synced` | `delete-all` also deletes projects synced from GitLab. |
| `--force` | Lets `seed` and `reset` replace projects synced from GitLab. |

The command line actions do not ask for confirmation. Only the interactive menu
does. Projects synced from GitLab are protected: `seed` and `reset` refuse to
touch them without `--force`.

### `npm run export-demo` flags

| Flag | Meaning |
|---|---|
| `--output <path>` | Output file. Default `packages/ui/dist-demo/demo-data/dashboard.json`. |
| `--count <n>` | Number of issues. Default 1000. |
| `--projects <ids>` | Project IDs. Default `101,102,103`. |
| `--seed <n>` | Random seed. Default 42. |
| `--dashboard-url-base <u>` | Base address of the issue links. |

## Docker commands

| Command | What it does |
|---|---|
| `docker build -t gitlab-pulse:node .` | Builds the server image. |
| `docker build -f Dockerfile.python -t gitlab-pulse:python .` | Builds the older Python image (rollback). |
| `docker compose up --build -d` | Builds and starts the server in the background. Needs `.env`. |
