# **Operations Guide: GitLab Pulse**

Version: 1.0  
Scope: Routine maintenance, data updates, and configuration management.

## **1. Data Update Lifecycle**

The system follows a linear pipeline (Medallion Architecture). Steps must be executed in order for changes to propagate.

### **1.1. Pipeline Overview**

| Stage | Component | Action | Command | Frequency |
| :--- | :--- | :--- | :--- | :--- |
| **L1** | **Collector** | Fetches new data from GitLab API | `uv run python app/collector/orchestrator.py` | Daily / Hourly |
| **L2** | **Processor** | Applies rules & validation Logic | `uv run python app/processor/main.py` | After L1 |
| **L3** | **Dashboard** | Serves API & React SPA over processed data | `uv run python -m app.dashboard` | Continuous |

---

## **2. FAQ: Common Operational Tasks**

### **Q: How and when will the data be updated?**
**A:** Data is updated **manually**, by the **built-in scheduler**, or via an **external scheduler** (e.g., cron, CI/CD pipeline). By default the system does not self-update in the background; the built-in scheduler is off until you set `SYNC_INTERVAL_MINUTES` (see section 6).
- **Standard Schedule:** For a hosted instance, enable the built-in scheduler. Otherwise run the L1 Collector and L2 Processor nightly.
- **Incremental Sync:** The collector automatically uses `updated_after` to fetch only new changes since the last run.

### **Q: When will the processor be executed?**
**A:** The processor should be executed **immediately after the collector finishes**.
- It transforms the raw JSON/Parquet (L1) into enriched Analytics Parquet (L2).
- If you run the Collector but skip the Processor, the Dashboard will continue showing old data.

### **Q: When does the dashboard reflect newly processed data?**
**A:** On the very next request after Parquet or YAML files change on disk.
- **Automatic Mtime Check:** `DashboardService` tracks modification timestamps (`st_mtime_ns`) on `issues_valid.parquet`, `labels_*.parquet`, `sync_state.json`, and the active rule files (`data/rules/*.yaml`, or `app/config/rules/*.yaml` while `data/rules/` has no rule files), rebuilding its in-memory payload automatically when files change.
- **Manual Refresh:** Click the ambient refresh button (status dot + arrows icon) in the top-right navigation bar to reload `/api/dashboard` immediately without reloading the browser page.

### **Q: How do I change the rules without editing a file?**
**A:** Click **Edit** (`Lock`) in the top-right navigation bar, enter the admin password to unlock direct edit mode, click **Edit** on any rule-backed panel (**Open Mix**, **Workflow State**, **Issue Quality Signals**, **ScopeBar**) or pick a chip in the edit bar (**Impact**, **Contexts**, **Projects**), and click **Save & apply**. Live before/after issue counts appear right on each row before you save. The dashboard validates the rules, writes them to `data/rules/`, runs the Processor, and reloads the data. Nothing else needs to be run.

### **Q: How do I give one team its own rules?**
**A:** Unlock editing via **Edit** in the top bar, open **More -> New team rule set**, enter the team name, and tick the team's projects. The new rule set starts as a copy of the active rule set. Projects that are not ticked in any rule set use the default rule set. A project can belong to only one rule set; move it under **Projects**.

### **Q: I saved a mistake. How do I go back?**
**A:** While unlocked, open **More -> Earlier versions**, pick the version that was in use before the mistake, and click **Load into editor**. Nothing changes yet: the version appears as unsaved changes, row counts show what it would change, and **Save & apply** makes it current. The list also offers the version shipped with GitLab Pulse. Team name and project assignment are not taken from the old version; everything else, including colours, is.

### **Q: A project is missing from the dashboard, or a rule file does nothing. Why?**
**A:** If the processor cannot apply a project's rules, it leaves that project out and records it in `data/analytics/processing_errors.json`. The dashboard shows a banner below the top bar with the team and the reason, and the freshness popover shows `Not shown: <reason>` on the project row. A common cause is `required_labels` or `required_fields` in a rule set that has no `classification.type`. A rule file that cannot be read, or that has no effect (a project claimed by an earlier file, or a second file for all other projects), is listed in the edit bar with the reason. **Edit YAML** next to an unreadable file opens it for repair.

### **Q: How do I change the visual theme or rule colours?**
**A:** For your own visual theme (no admin required), click the **Appearance** palette button in the top bar to switch between **Dark / Light** and personal themes (*Bahonavi Pulse*, *Catppuccin*, *Dracula*, *GitHub*, *Nord*, *Tokyo Night*, *Gruvbox*) — saved locally in your browser only. For shared default rule colours (visible under the default *Bahonavi Pulse* theme), unlock editing and click the inline colour dot on any Type, Priority, or Impact row, or open **More -> Rule colours**.

### **Q: We already use labels like `type::bug` and `workflow::review`. Do I have to enter them one by one?**
**A:** No. In the **Open Mix** (Priority / Types), **Impact**, and **Workflow Stages** popovers, click **Suggest**. It lists scoped labels found on your issues (including both `impact::` and `severity::` for Impact), proposes a row for each, and adds the ones you leave ticked to your unsaved changes.

### **Q: I want to view or edit the YAML file directly.**
**A:** While unlocked, click **YAML** in the edit bar (or **More -> Edit YAML**) to view, copy, or edit the stored YAML directly. Saving from the YAML editor validates syntax and rule constraints, archives the previous version, preserves your comments and formatting, and recalculates the dashboard.

### **Q: Where are the rule files?**
**A:** `app/config/rules/` holds the template shipped with the application. It is used as long as `data/rules/` contains no `*.yaml` file. The first save from the dashboard rule editor copies every template file to `data/rules/`; from then on only `data/rules/` is read. Each save keeps the replaced file in `data/rules/.history/` (the newest 20 per rule file). To go back to the shipped template, stop editing and delete the `*.yaml` files in `data/rules/`.

### **Q: I edited a rule file by hand. How do I see the changes?**
**A:** Color overrides under `colors.light` / `colors.dark` are resolved at read time via `DashboardService` mtime detection. Changes to classification rules, workflow stages, or quality rules take effect during **Layer 2 Processing**:
1. **Edit:** Modify the file in `data/rules/` (or in `app/config/rules/` if `data/rules/` has no rule files yet).
2. **Apply:** Run the Processor:
   ```bash
   uv run python app/processor/main.py
   ```
3. **View:** Click the top-right refresh button (or open **Ops** -> **Clear Cache & Reload**).

---

## **3. Admin Interface (UI-based Operations)**

For operators who prefer a graphical interface, the Dashboard includes a password-protected **Admin Operations** modal.

### **3.1. Accessing the Admin Panel**
1. Click **Ops** (or **Admin**) in the top-right navigation bar.
2. Enter the password (default: `admin`, or set via `ADMIN_PASSWORD` env var).

### **3.2. Available Actions**
| Action | Description |
| :--- | :--- |
| **Run Collector (L1)** | Trigger data fetch from GitLab directly from UI |
| **Run Processor (L2)** | Trigger data processing directly from UI |
| **Clear Cache** | Force immediate refresh of dashboard data |

---

## **4. Project Auto-Discovery**

After the initial setup, the Collector can automatically determine which projects to sync.

### **4.1. First-Time Setup**
You must specify `PROJECT_IDS` for the first sync. Copy the environment template and fill in your values:
```bash
cp .env.example .env
# Edit .env: set GITLAB_URL, GITLAB_TOKEN, and PROJECT_IDS
uv run python app/collector/orchestrator.py
```

### **4.2. Subsequent Syncs**
Once projects are in `sync_state.json`, you can remove `PROJECT_IDS` from `.env`. The Collector will:
1. Read `data/state/sync_state.json`.
2. Re-sync all previously tracked projects.

This means the Admin "Run Collector" button works without any manual configuration.

---

## **5. Milestones**

The Collector also fetches **milestones** independently from issues.

- **Storage:** `data/processed/milestones_{project_id}.parquet`
- **Sync Behavior:** Always full refresh (lightweight, no incremental needed)
- **Dashboard:** Milestone data remains available for downstream analytics and future dashboard extensions.

---

## **6. Automation**

### **6.1. Built-in Scheduler (preferred)**

The dashboard process can fetch and process data on its own. Set these variables in `.env` (or the process environment) and restart the dashboard:

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `SYNC_INTERVAL_MINUTES` | unset (scheduler disabled) | Minutes to wait between the end of one run and the start of the next. Unset, empty, or `<= 0` disables the scheduler. |
| `FULL_SYNC_INTERVAL_HOURS` | `24` | Hours between full syncs. `<= 0` disables periodic full syncs. |

Each run executes the Collector, then the Processor only if the Collector succeeded. The first run after startup is a full sync (`--full-sync`) only if `last_full_sync_at` in `data/state/sync_state.json` is missing or older than `FULL_SYNC_INTERVAL_HOURS`; otherwise it is incremental, so a restart does not force a full sync. Later runs are incremental until that interval has passed since the last full sync. The delay is measured after a run finishes, so runs never pile up. Scheduled runs share the lock used by the admin buttons and the per-project sync, so they never overlap with them. Failed steps are logged with the tail of their stderr and retried on the next interval.

`GET /api/sync/status` reports the scheduler state (`enabled`, `running`, `last_started_at`, `last_finished_at`, `last_success`, `last_full_sync_at`, `next_run_at`). It is read-only and unauthenticated.

Run a single dashboard process per data directory. With several worker processes each would start its own scheduler, and the lock does not span processes.

### **6.2. External Scheduler (Cron)**

As an alternative, to automate this daily at 2 AM:

```bash
0 2 * * * cd /path/to/repo && uv run python app/collector/orchestrator.py --full-sync >> logs/cron.log 2>&1
30 2 * * * cd /path/to/repo && uv run python app/processor/main.py >> logs/cron.log 2>&1
```

## **7. Docker Deployment**

Two images are built from this repository. The default `Dockerfile` runs the Node server (`apps/server` on `node:22-alpine`, about 176 MB); `Dockerfile.python` is the previous FastAPI image (about 497 MB), kept for rollback until the cutover checklist in `docs/plan/unified-multi-variant.md` is complete.

### **7.1. Node image (default)**

```bash
docker build -t gitlab-pulse:node .
docker run -d --name gitlab-pulse -p 8501:8501 --env-file .env -v "$PWD/data:/app/data" gitlab-pulse:node
```

The image sets these variables; override them with `-e` or `.env` only when you need to:

| Variable | Image default | Meaning |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address inside the container |
| `PORT` | `8501` | Listen port (also used by the `HEALTHCHECK` on `/api/health`) |
| `DATA_DIR` | `/app/data` | Volume with `pulse.db` and `rules/`; mount a persistent volume here |
| `PULSE_UI_DIST` | `/app/packages/ui/dist` | Built SPA |
| `PULSE_RULES_TEMPLATE` | `/app/app/config/rules` | Template rules used until `DATA_DIR/rules` holds a `*.yaml` |

All other variables (`GITLAB_URL`, `GITLAB_TOKEN`, `PROJECT_IDS`, `ADMIN_PASSWORD`, `SYNC_INTERVAL_MINUTES`, `FULL_SYNC_INTERVAL_HOURS`, `GITLAB_DEFAULT_USER_TOKEN`, `SEED_LOCAL_DATA`) behave as described in `apps/server/README.md`.

Because `HOST` is `0.0.0.0`, the server refuses to start with the default `ADMIN_PASSWORD` (`admin`, empty, or unset). Set a secret value. `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1` bypasses the check for a local evaluation only.

The container runs as the non-root `node` user (uid 1000). A bind-mounted data directory must be writable by it (`chown 1000:1000 data`).

**Migrating an existing data directory.** `data/rules/*.yaml` is used as is. `data/pulse.db` is created on first start. The Python server's Parquet files and `data/state/sync_state.json` are ignored and left on disk. The first start does not sync by itself: it syncs from GitLab when `SYNC_INTERVAL_MINUTES` is set (the scheduler runs immediately) or when an admin runs the collector. For a cutover from the Python server, keep `SEED_LOCAL_DATA` unset in `.env`: the existing `data/` has Parquet but no `pulse.db`, and seeding is skipped there when `data/processed/issues_*.parquet` exists or `GITLAB_TOKEN`/`PROJECT_IDS` is set, but an unset flag is the safe default. Rule files are not rewritten by the migration.

**PWA.** The UI registers a service worker (`/sw.js`) only in the hosted build, over HTTPS or on `localhost`. It precaches the app shell (`index.html`, the entry script and stylesheet, icons, the main font) and serves `index.html` network-first, so a new deployment is picked up on the next load. Requests to `/api/*` are never cached. Put the container behind an HTTPS reverse proxy to make the instance installable.

### **7.2. Python image (rollback)**

```bash
docker build -f Dockerfile.python -t gitlab-pulse:python .
docker run -d --name gitlab-pulse -p 8501:8501 --env-file .env -v "$PWD/data:/app/data" gitlab-pulse:python
```

It uses `scripts/docker-entrypoint.sh`, reads and writes the Parquet layout (`data/processed`, `data/analytics`, `data/state`) and `data/rules/`, and ignores `pulse.db`. To roll back, stop the Node container and start this one on the same `./data`; the Parquet data is still there. Data synced only by the Node server is not visible to the Python image until its next sync.

With `docker compose`, set `dockerfile: Dockerfile.python` in `docker-compose.yml` (a commented line is there).
