# How to deploy, update and roll back the server

For: admins who run the Pulse server for a team.

This solves: starting the server safely, moving to a new version, moving from
the older Python image to the current Node image, and going back if something
goes wrong.

## Deploy

1. Follow [Connect the server to GitLab](connect-server-to-gitlab.md) to
   create `.env`.
2. Set `ADMIN_PASSWORD` to a secret value. The image listens on `0.0.0.0`, so
   the server refuses to start if the password is `admin`, empty or unset.
   The error looks like this:

   ```text
   Refusing to listen on 0.0.0.0 with the default admin password. Set ADMIN_PASSWORD to a secret value, or set PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1 for a local evaluation.
   ```

   `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1` switches the check off. Use it only
   on your own computer, never on a shared server.
3. Leave `SEED_LOCAL_DATA` unset. It creates made-up issues. The server skips
   it when real data or GitLab settings exist, but an unset value is the safe
   choice.
4. Start it:

   ```bash
   docker compose up --build -d
   ```

   Or without compose:

   ```bash
   docker build -t gitlab-pulse:node .
   docker run -d --name gitlab-pulse -p 8501:8501 --env-file .env \
     -v "$PWD/data:/app/data" gitlab-pulse:node
   ```

5. Put an HTTPS reverse proxy in front if people reach the server over a
   network. Tokens that users type into the drawer travel in a request header,
   and browsers only allow installing the page as an app over HTTPS.
6. Check that it runs: open `http://<host>:8501/api/health`. You should see
   `status`, `version` and `api_version`. The image also checks this address
   itself every 30 seconds.

The `./data` folder must be writable by user ID 1000. It holds `pulse.db` and
the `rules` folder. Keep it on a persistent disk.

## Update

1. Get the new code (`git pull`).
2. Rebuild and restart:

   ```bash
   docker compose up --build -d
   ```

   Without compose, run `docker build -t gitlab-pulse:node .` and start the
   container again with the same `docker run` command.
3. Open the dashboard and look at the version in the freshness popover (shown
   as `v<version>` at the bottom).

Your data stays in `./data`. The server keeps its database and rules there.

Stopping takes time on purpose. On a stop signal, the server waits up to 10
seconds for requests in flight and up to 30 seconds for a running sync. Docker
kills a container after 10 seconds by default. If you want a running sync to
finish, use `docker stop -t 40 <name>` (or set `stop_grace_period` in compose).

## Move from the Python image to the Node image

Use this when you already ran the older FastAPI image on the same `./data`.

- Your rules are reused as they are. The server reads `data/rules/*.yaml`.
- The server creates `data/pulse.db` on first start. It is empty. The old
  Parquet files and `data/state/sync_state.json` stay on disk and are ignored.
- The first start does not sync by itself. Either set
  `SYNC_INTERVAL_MINUTES` (the first sync then runs at once), or open the
  dashboard, click **Admin**, authenticate, and click **Run Collector (L1)**.
- Keep `SEED_LOCAL_DATA` unset.
- Set `ADMIN_PASSWORD` if you did not. The Python image accepted `admin`; the
  Node image does not.

The first sync downloads every issue again, because the new database starts
empty.

## Roll back to the Python image

The Python image is still built from `Dockerfile.python`.

1. Stop the Node container.
2. Build and start the Python image on the same data folder:

   ```bash
   docker build -f Dockerfile.python -t gitlab-pulse:python .
   docker run -d --name gitlab-pulse -p 8501:8501 --env-file .env \
     -v "$PWD/data:/app/data" gitlab-pulse:python
   ```

   With compose, change `dockerfile: Dockerfile` to
   `dockerfile: Dockerfile.python` in `docker-compose.yml`. The file has the
   alternative as a comment.

The Python image reads the old Parquet data and the same `data/rules`. It
ignores `pulse.db`. Issues that only the Node server synced do not show until
the Python image syncs them again.

A Remote profile in VS Code or the desktop app does not work with the Python
image, because it does not report an API version. See
[Connect to a remote server](connect-to-remote-server.md).
