# How to deploy, update and roll back the server

For: admins who run the Insights server for a team.

This solves: starting the server safely, moving to a new version, moving from
a data folder from the older Python deployment, and going back to an earlier
version if something goes wrong.

## Deploy

1. Follow [Connect the server to GitLab](connect-server-to-gitlab.md) to
   create `.env`.
2. Set `ADMIN_PASSWORD` to a secret value. The image listens on `0.0.0.0`, so
   the server refuses to start if the password is `admin`, empty or unset.
   The error looks like this:

   ```text
   Refusing to listen on 0.0.0.0 with the default admin password. Set ADMIN_PASSWORD to a secret value, or set INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1 for a local evaluation.
   ```

   `INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1` switches the check off. Use it only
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
   docker build -t insights-for-gitlab:node .
   docker run -d --name insights-for-gitlab -p 8501:8501 --env-file .env \
     -v "$PWD/data:/app/data" insights-for-gitlab:node
   ```

5. Put an HTTPS reverse proxy in front if people reach the server over a
   network. Tokens that users type into the drawer travel in a request header,
   and browsers only allow installing the page as an app over HTTPS.
6. Check that it runs: open `http://<host>:8501/api/health`. You should see
   `status`, `version` and `api_version`. The image also checks this address
   itself every 30 seconds.

The `./data` folder must be writable by user ID 1000. It holds `insights.db` and
the `rules` folder. Keep it on a persistent disk.

## Update

1. Keep the image you run now, and back up the data folder:

   ```bash
   docker tag insights-for-gitlab:node insights-for-gitlab:previous
   cp -a data data.backup
   ```

   (With compose, the image is `insights-for-gitlab:local`.)
2. Get the new code (`git pull`).
3. Rebuild and restart:

   ```bash
   docker compose up --build -d
   ```

   Without compose, run `docker build -t insights-for-gitlab:node .` and start the
   container again with the same `docker run` command.
4. Open the dashboard and look at the version in the freshness popover (shown
   as `v<version>` at the bottom).

Your data stays in `./data`. The server keeps its database and rules there.

Stopping takes time on purpose. On a stop signal, the server waits up to 10
seconds for requests in flight and up to 30 seconds for a running sync. Docker
kills a container after 10 seconds by default. If you want a running sync to
finish, use `docker stop -t 40 <name>` (or set `stop_grace_period` in compose).

## Use a data folder from the older Python deployment

Use this when you already ran the older FastAPI image (a release before the
TypeScript server) on the same `./data`.

- Your rules are reused as they are. The server reads `data/rules/*.yaml`.
- The server creates `data/insights.db` on first start. It is empty. The old
  Parquet files and `data/state/sync_state.json` stay on disk and are ignored.
- The first start does not sync by itself. Either set
  `SYNC_INTERVAL_MINUTES` (the first sync then runs at once), or open the
  dashboard, click **Admin**, authenticate, and click **Run Collector (L1)**.
- Keep `SEED_LOCAL_DATA` unset.
- Set `ADMIN_PASSWORD` if you did not. The older Python image accepted
  `admin`; this image does not.

The first sync downloads every issue again, because the new database starts
empty.

## Roll back to an earlier version

1. Stop the container.
2. Start the image you kept before the update, on a copy of the data folder
   from before the update:

   ```bash
   docker stop insights-for-gitlab && docker rm insights-for-gitlab
   rm -rf data && cp -a data.backup data
   docker run -d --name insights-for-gitlab -p 8501:8501 --env-file .env \
     -v "$PWD/data:/app/data" insights-for-gitlab:previous
   ```

   With compose, set `image:` in `docker-compose.yml` to `insights-for-gitlab:previous`
   and remove the `build:` block, then run `docker compose up -d`.

   If you did not keep an image, check out the earlier release tag, run
   `docker build -t insights-for-gitlab:previous .` there, and start that image.

Restoring `data.backup` matters because a newer version can change the layout
of `insights.db`. Issues synced after the backup are synced again by the earlier
version. Rules in `data/rules` are plain files, so they carry over.
