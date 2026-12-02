# **Operations Guide: Insights for GitLab**

Version: 2.0  
Scope: Routine maintenance, data updates, and configuration management.

## **1. Data Update Lifecycle**

The server keeps one SQLite file (`data/insights.db`). A sync writes GitLab changes into it; the dashboard is derived from the stored issues and the rules on read. There is no separate processing step to run.

### **1.1. Overview**

| Stage | Component | Action | How | Frequency |
| :--- | :--- | :--- | :--- | :--- |
| **L1** | **Sync** | Fetches new data from the GitLab API into `insights.db` | Admin button **Run Collector (L1)**, the built-in scheduler, or `POST /api/admin/run/collector` | Daily / Hourly |
| **L2** | **Rule engine** | Applies rules and validation when the dashboard is built | Automatic; **Run Processor (L2)** re-derives it on demand | On read |
| **L3** | **Dashboard** | Serves the API and the React SPA | `npm run start:server` or the Docker image | Continuous |

---

## **2. FAQ: Common Operational Tasks**

### **Q: How and when will the data be updated?**
**A:** Data is updated **manually**, by the **built-in scheduler**, or via an **external scheduler** (e.g., cron calling the admin API). By default the system does not self-update in the background; the built-in scheduler is off until you set `SYNC_INTERVAL_MINUTES` (see section 6).
- **Standard Schedule:** For a hosted instance, enable the built-in scheduler.
- **Incremental Sync:** The sync automatically uses `updated_after` to fetch only changes since the last run, and skips projects that have no newer issue.

### **Q: Do I have to run anything after a sync?**
**A:** No. The dashboard is derived from the stored issues and the active rules when it is requested.
- **Run Processor (L2)** only drops the cached payload and rebuilds it from the stored data.

### **Q: When does the dashboard reflect new data?**
**A:** On the very next request after the database or the rule files change.
- **Automatic change check:** `InsightsEngine` compares the active rule files (`data/rules/*.yaml`, or `packages/core/templates/rules/*.yaml` while `data/rules/` has no rule files) and SQLite's `data_version` with its cached payload, and rebuilds the payload when either changed.
- **Manual Refresh:** Click the ambient refresh button (status dot + arrows icon) in the top-right navigation bar to reload `/api/dashboard` immediately without reloading the browser page.

### **Q: How do I change the rules without editing a file?**
**A:** Click **Edit** (`Lock`) in the top-right navigation bar, enter the admin password to unlock direct edit mode, click **Edit** on any rule-backed panel (**Open Mix**, **Workflow State**, **Issue Quality Signals**, **ScopeBar**) or pick a chip in the edit bar (**Impact**, **Contexts**, **Projects**), and click **Save & apply**. Live before/after issue counts appear right on each row before you save. The dashboard validates the rules, writes them to `data/rules/`, and reloads the data. Nothing else needs to be run.

### **Q: How do I give one team its own rules?**
**A:** Unlock editing via **Edit** in the top bar, open **More -> New team rule set**, enter the team name, and tick the team's projects. The new rule set starts as a copy of the active rule set. Projects that are not ticked in any rule set use the default rule set. A project can belong to only one rule set; move it under **Projects**.

### **Q: I saved a mistake. How do I go back?**
**A:** While unlocked, open **More -> Earlier versions**, pick the version that was in use before the mistake, and click **Load into editor**. Nothing changes yet: the version appears as unsaved changes, row counts show what it would change, and **Save & apply** makes it current. The list also offers the version shipped with Insights for GitLab. Team name and project assignment are not taken from the old version; everything else, including colours, is.

### **Q: A project is missing from the dashboard, or a rule file does nothing. Why?**
**A:** If the rule engine cannot apply a project's rules, it leaves that project out and reports it in `processing_errors`. The dashboard shows a banner below the top bar with the team and the reason, and the freshness popover shows `Not shown: <reason>` on the project row. A common cause is `required_labels` or `required_fields` in a rule set that has no `classification.type`. A rule file that cannot be read, or that has no effect (a project claimed by an earlier file, or a second file for all other projects), is listed in the edit bar with the reason. **Edit YAML** next to an unreadable file opens it for repair.

### **Q: How do I change the visual theme or rule colours?**
**A:** For your own visual theme (no admin required), click the **Appearance** palette button in the top bar to switch between **Dark / Light** and personal themes (*Bahonavi Insights*, *Catppuccin*, *Dracula*, *GitHub*, *Nord*, *Tokyo Night*, *Gruvbox*) — saved locally in your browser only. For shared default rule colours (visible under the default *Bahonavi Insights* theme), unlock editing and click the inline colour dot on any Type, Priority, or Impact row, or open **More -> Rule colours**.

### **Q: We already use labels like `type::bug` and `workflow::review`. Do I have to enter them one by one?**
**A:** No. In the **Open Mix** (Priority / Types), **Impact**, and **Workflow Stages** popovers, click **Suggest**. It lists scoped labels found on your issues (including both `impact::` and `severity::` for Impact), proposes a row for each, and adds the ones you leave ticked to your unsaved changes.

### **Q: I want to view or edit the YAML file directly.**
**A:** While unlocked, click **YAML** in the edit bar (or **More -> Edit YAML**) to view, copy, or edit the stored YAML directly. Saving from the YAML editor validates syntax and rule constraints, archives the previous version, preserves your comments and formatting, and recalculates the dashboard.

### **Q: Where are the rule files?**
**A:** `packages/core/templates/rules/` holds the template shipped with the application. It is used as long as `data/rules/` contains no `*.yaml` file. The first save from the dashboard rule editor copies every template file to `data/rules/`; from then on only `data/rules/` is read. Each save keeps the replaced file in `data/rules/.history/` (the newest 20 per rule file). To go back to the shipped template, stop editing and delete the `*.yaml` files in `data/rules/`.

### **Q: I edited a rule file by hand. How do I see the changes?**
**A:** The change is picked up on the next dashboard request, because the engine compares the rule file contents with its cached build.
1. **Edit:** Modify the file in `data/rules/` (or in `packages/core/templates/rules/` if `data/rules/` has no rule files yet).
2. **View:** Click the top-right refresh button (or open **Ops** -> **Clear Cache & Reload**).

---

## **3. Admin Interface (UI-based Operations)**

For operators who prefer a graphical interface, the Dashboard includes a password-protected **Admin Operations** modal.

### **3.1. Accessing the Admin Panel**
1. Click **Ops** (or **Admin**) in the top-right navigation bar.
2. Enter the password (default: `admin`, or set via `ADMIN_PASSWORD` env var).

### **3.2. Available Actions**
| Action | Description |
| :--- | :--- |
| **Run Collector (L1)** | Trigger a sync from GitLab directly from UI |
| **Run Processor (L2)** | Re-derive the dashboard from the stored data |
| **Clear Cache** | Force immediate refresh of dashboard data |

---

## **4. Project Auto-Discovery**

After the initial setup, the sync can automatically determine which projects to sync.

### **4.1. First-Time Setup**
You must specify `PROJECT_IDS` for the first sync. Copy the environment template and fill in your values:
```bash
cp .env.example .env
# Edit .env: set GITLAB_URL, GITLAB_TOKEN, and PROJECT_IDS
npm run start:server
```

Then unlock Edit as admin and run a sync from the Admin Operations dialog.

### **4.2. Subsequent Syncs**
Once projects have synced into `insights.db`, you can remove `PROJECT_IDS` from `.env`. The sync will:
1. Read the `projects` table of `data/insights.db`.
2. Re-sync all projects whose last sync succeeded.

This means the Admin "Run Collector" button works without any manual configuration.

---

## **5. Milestones**

The sync also fetches **milestones** independently from issues.

- **Storage:** the `milestones` table of `data/insights.db`
- **Sync Behavior:** Refreshed with `If-None-Match`, so unchanged lists cost one request (lightweight, no incremental needed)
- **Dashboard:** Milestone data remains available for downstream analytics and future dashboard extensions.

---

## **6. Automation**

### **6.1. Built-in Scheduler (preferred)**

The dashboard process can sync on its own. Set these variables in `.env` (or the process environment) and restart the dashboard:

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `SYNC_INTERVAL_MINUTES` | unset (scheduler disabled) | Minutes to wait between the end of one run and the start of the next. Unset, empty, or `<= 0` disables the scheduler. |
| `FULL_SYNC_INTERVAL_HOURS` | `24` | Hours between full checks (repair sweeps) of each project. `<= 0` runs a full check only for a project that never had one, or when forced. |

Each run syncs the tracked projects. A project gets a full check (the repair sweep that also finds deleted issues) only if it was never checked or its last check is older than `FULL_SYNC_INTERVAL_HOURS`; otherwise the run is incremental, so a restart does not force a full check. The delay is measured after a run finishes, so runs never pile up. Scheduled runs share the lock used by the admin buttons and the per-project sync, so they never overlap with them. A failing project records its error and is retried on the next interval; the others continue.

`GET /api/sync/status` reports the scheduler state (`enabled`, `running`, `last_started_at`, `last_finished_at`, `last_success`, `last_full_sync_at`, `next_run_at`). It is read-only and unauthenticated.

Run a single dashboard process per data directory. With several worker processes each would start its own scheduler, and the lock does not span processes.

### **6.2. External Scheduler (Cron)**

As an alternative, to sync daily at 2 AM from outside the process, log in with the admin password and call the admin endpoint (the cookie jar keeps the session):

```bash
0 2 * * * curl -s -c /tmp/insights.cookies -H 'Content-Type: application/json' -d '{"password":"<ADMIN_PASSWORD>"}' http://127.0.0.1:8501/api/admin/login >/dev/null && curl -s -b /tmp/insights.cookies -X POST http://127.0.0.1:8501/api/admin/run/collector >> logs/cron.log 2>&1
```

## **7. Docker Deployment**

The `Dockerfile` builds the Node server image (`apps/server` on `node:22-alpine`, about 176 MB).

### **7.1. Image**

```bash
docker build -t insights-for-gitlab:node .
docker run -d --name insights-for-gitlab -p 8501:8501 --env-file .env -v "$PWD/data:/app/data" insights-for-gitlab:node
```

The image sets these variables; override them with `-e` or `.env` only when you need to:

| Variable | Image default | Meaning |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address inside the container |
| `PORT` | `8501` | Listen port (also used by the `HEALTHCHECK` on `/api/health`) |
| `DATA_DIR` | `/app/data` | Volume with `insights.db` and `rules/`; mount a persistent volume here |
| `INSIGHTS_UI_DIST` | `/app/packages/ui/dist` | Built SPA |
| `INSIGHTS_RULES_TEMPLATE` | `/app/packages/core/templates/rules` | Template rules used until `DATA_DIR/rules` holds a `*.yaml` |

All other variables (`GITLAB_URL`, `GITLAB_TOKEN`, `PROJECT_IDS`, `ADMIN_PASSWORD`, `SYNC_INTERVAL_MINUTES`, `FULL_SYNC_INTERVAL_HOURS`, `GITLAB_DEFAULT_USER_TOKEN`, `SEED_LOCAL_DATA`, `INSIGHTS_MCP_ALLOWED_ORIGINS`) behave as described in `apps/server/README.md`.

Because `HOST` is `0.0.0.0`, the server refuses to start with the default `ADMIN_PASSWORD` (`admin`, empty, or unset). Set a secret value. `INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1` bypasses the check for a local evaluation only.

The container runs as the non-root `node` user (uid 1000). A bind-mounted data directory must be writable by it (`chown 1000:1000 data`).

**Migrating a data directory from the earlier Python server.** `data/rules/*.yaml` is used as is. `data/insights.db` is created on first start. The Python server's Parquet files and `data/state/sync_state.json` are ignored and left on disk. The first start does not sync by itself: it syncs from GitLab when `SYNC_INTERVAL_MINUTES` is set (the scheduler runs immediately) or when an admin runs the collector. When switching from the Python server, keep `SEED_LOCAL_DATA` unset in `.env`: the existing `data/` has Parquet but no `insights.db`, and seeding is skipped there when `data/processed/issues_*.parquet` exists or `GITLAB_TOKEN`/`PROJECT_IDS` is set, but an unset flag is the safe default. Rule files are not rewritten by the migration.

**PWA.** The UI registers a service worker (`/sw.js`) only in the hosted build, over HTTPS or on `localhost`. It precaches the app shell (`index.html`, the entry script and stylesheet, icons, the main font) and serves `index.html` network-first, so a new deployment is picked up on the next load. Requests to `/api/*` are never cached. Put the container behind an HTTPS reverse proxy to make the instance installable.

### **7.2. Rollback**

Before an update, tag the running image and copy `data/` (see [Deploy, update and roll back](../variants/how-to/deploy-update-rollback.md)). To go back, start the earlier image on the copied data folder.
