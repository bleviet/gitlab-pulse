# Tutorial: run Insights in Docker with demo data

For: anyone who wants to see Insights for GitLab working in about ten minutes. You do
not need a GitLab account.

At the end you will have: an Insights server running on your computer with 1000
made-up issues, open in your browser, installed as an app, and then stopped
again.

You need:

- Docker (Docker Desktop, or Docker Engine on Linux).
- A copy of this repository (`git clone` it, then open a terminal in the
  folder).
- Chrome or Edge, if you want to try the install step.

## 1. Build the image

```bash
docker build -t insights-for-gitlab:node .
```

This builds the default `Dockerfile`. It compiles the web page and the server.
The first build takes a few minutes.

## 2. Start the server with demo data

```bash
docker run --rm --name insights-for-gitlab-demo -p 8501:8501 \
  -e ADMIN_PASSWORD=choose-a-secret \
  -e SEED_LOCAL_DATA=true \
  -v insights-demo-data:/app/data \
  insights-for-gitlab:node
```

What each part does:

- `ADMIN_PASSWORD` is the password for admin actions, such as editing rules.
  Pick your own value. The server in this image listens on all network
  addresses, so it refuses to start with the default password `admin`.
- `SEED_LOCAL_DATA=true` tells the server to create 1000 made-up issues when
  it starts, if it has no data yet.
- `-v insights-demo-data:/app/data` keeps the database in a Docker volume, so the
  data survives a restart.
- `-p 8501:8501` makes the server reachable on port 8501.

In the terminal you should see lines like these:

```text
SEED_LOCAL_DATA is enabled. Checking if local data is needed...
No data found. Seeding synthetic test data...
Insights for GitLab 2026.1.0 listening on http://0.0.0.0:8501
```

The version number may differ.

## 3. Open the dashboard

Open <http://localhost:8501> in your browser.

You see the Overview: charts, a release timeline, and a table of issues. The
data is made up, so nothing here is real.

## 4. Look around

- **Freshness pill.** In the top bar, find the small pill that says something
  like `Updated 3m ago`. It tells you how old the data is. Click it. A panel
  opens with the time of the last sync, a table of projects (101, 102 and 103
  in the demo), and a **Reload data** button. The
  [Freshness indicator](../reference/freshness-indicator.md) page explains
  every state.
- **Issue drawer.** Click the title of an issue in the table. A panel slides
  in from the right. It shows the stage, the age and quality hints for the
  issue. The demo issues do not exist in GitLab, so the drawer says that live
  details are unavailable and shows the Insights facts instead.
- **Charts.** Click a slice of a donut chart or a bar in the workflow chart.
  The table filters to match. Click it again to clear the filter.
- **Charts toggle and themes.** The **Charts** button hides or shows the
  charts. The palette button changes the colour theme.

## 5. Install it as an app (optional)

Insights can be installed from the browser as a PWA (progressive web app). It then
opens in its own window, without the browser bars.

1. In Chrome or Edge, look for the install icon at the right end of the
   address bar. It looks like a small screen with a down arrow. You can also
   open the browser menu and look for an install entry for the site.
2. Click it and confirm.
3. Insights opens in its own window.

The browser only allows this on a secure address: `https://`, or `localhost`.
`http://localhost:8501` works. A plain `http://` address on another machine, for
example `http://192.168.1.20:8501`, does not. For a shared server, put it behind
an HTTPS reverse proxy.

The app remembers only its own page files. Issue data is always loaded from the
server, so an installed Insights with the server switched off shows no data.

## 6. Stop the server

Go back to the terminal and press `Ctrl+C`. The server finishes the requests in
progress and stops. Because of `--rm`, Docker also removes the container.

To start it again with the same data, run the command from step 2 again. The
database is in the volume, so the server skips seeding.

To delete the demo data completely:

```bash
docker volume rm insights-demo-data
```

## What next

- Connect the server to your own GitLab: [Connect the server to
  GitLab](../how-to/connect-server-to-gitlab.md).
- Run it for a team: [Deploy, update and roll back](../how-to/deploy-update-rollback.md).
- Compare with the other variants: [Which variant should I use?](../README.md).
- Customize your view, once you use your own GitLab: [Make Insights fit your
  labels](4-make-insights-fit-your-labels.md).
