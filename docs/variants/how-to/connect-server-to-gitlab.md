# How to connect the server to GitLab

For: admins who run the Insights server in Docker.

This solves: the server shows demo data or nothing, and you want it to show
the issues of your real GitLab projects.

You need an Insights server image (see [Run Insights in Docker with demo
data](../tutorials/1-server-docker.md)) and a GitLab account that can read the
projects.

## Steps

1. **Create a token in GitLab.** Create a personal access token (PAT) with the
   scope `read_api`. The server uses it for every sync, so it sees what the
   token's user sees. A dedicated user for Insights is a good choice. The server
   never writes to GitLab with this token.

2. **Find the project IDs.** In each GitLab project, open **Settings** and then
   **General**. The numeric project ID is shown there.

3. **Create the settings file.** In the repository folder:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set at least these values:

   ```text
   GITLAB_URL=https://gitlab.example.com
   GITLAB_TOKEN=glpat-your-token
   PROJECT_IDS=12,34
   ADMIN_PASSWORD=choose-a-secret
   SYNC_INTERVAL_MINUTES=60
   ```

   - `GITLAB_URL` defaults to `https://gitlab.com`.
   - `PROJECT_IDS` is a comma-separated list of whole numbers. A value like
     `1,abc` stops the server at startup.
   - `ADMIN_PASSWORD` must not be `admin`, empty or unset. See
     [Configuration](../reference/configuration.md).
   - `SYNC_INTERVAL_MINUTES` turns on the automatic sync. Without it, you start
     syncs by hand.

   Leave `SEED_LOCAL_DATA` out of the file. It is only for demos.

4. **Start the server.**

   ```bash
   docker compose up --build -d
   ```

   Compose reads `.env`, publishes port 8501, and keeps the data in `./data`.
   The `./data` folder must be writable by user ID 1000, the user inside the
   container. If it is not, run `sudo chown 1000:1000 data`.

5. **Run the first sync.**
   - If you set `SYNC_INTERVAL_MINUTES`, the first sync starts when the server
     starts.
   - If not, open the dashboard at <http://localhost:8501>, click **Admin** (or
     **Ops**) in the top bar, enter the admin password, click
     **Authenticate**, and then click **Run Collector (L1)**.

6. **Check the result.** Watch the freshness pill in the top bar. It shows
   `Syncing…` and then `Updated just now`. Click it to see each project with
   its issue count. A failed project shows its error message there. The
   [Freshness indicator](../reference/freshness-indicator.md) page lists the
   states.

## Notes

- The demo seeder stays off for real data. Even if `SEED_LOCAL_DATA=true` is
  set, the server skips seeding when `GITLAB_TOKEN` or `PROJECT_IDS` is set.
- If `PROJECT_IDS` is empty, the server syncs the projects it already knows.
  On a fresh database it then has nothing to sync, and the collector reports an
  error.
- `GITLAB_DEFAULT_USER_TOKEN` lets the issue drawer comment and edit labels,
  assignees, milestone and description without each person connecting their
  own token. Use it only on a private, single-user server. On a shared dashboard everyone would write as that user.
- Each person can connect their own token under **Connect GitLab account** in
  the drawer (scope `api`). Then comments and edits are made as that
  person. See [Edit an issue from Insights](edit-an-issue-from-insights.md).
