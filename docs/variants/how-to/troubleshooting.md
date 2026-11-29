# Troubleshooting

For: anyone who uses or runs Pulse and sees an error or odd data.

This solves: the problems we know about, with the message you see and what to
do. Find your message in the list.

Where to look for logs first:

- Server: the container log, for example `docker logs gitlab-pulse`.
- VS Code: open **View**, then **Output**, and pick **GitLab Pulse** in the
  list.
- Desktop: the app writes to its console only. It has no log file. Start it from
  a terminal to see the output.

## Remote profile: "does not report an API version"

You see:

```text
https://pulse.example.com does not report an API version at /api/health. Update the server to a GitLab Pulse release that does, or check the URL.
```

The address does not answer `/api/health` with an `api_version`. Check:

1. Open `<server URL>/api/health` in a browser. You should see `"api_version":"1"`.
2. Is the URL the Pulse server itself, not a login page or another site? If the
   server sits behind a reverse proxy under a sub-path, the URL must include
   that path.
3. Does the server run the older Python image? That image does not report an
   API version. Update the server to the image built from the current
   `Dockerfile`. See [Deploy, update and roll back](deploy-update-rollback.md).

Two other messages come from the same check:

```text
The GitLab Pulse server at <server URL> uses API version <n>, but this client supports version 1. Update the client or the server.
Cannot reach the GitLab Pulse server at <server URL>: <reason>
```

For the first, update the client or the server so both use version 1. For the
second, check the address, your network and any VPN.

## VS Code: Local profiles say node:sqlite is not available

You see an error like this in the dashboard, and the status bar shows
`Pulse · Unavailable`:

```text
Local profiles need node:sqlite, which this editor's Node.js does not provide (Node 22.13 or later is required; VS Code 1.101 or later has it). Remote profiles still work.
```

Your editor runs the extension on a Node.js that is too old. Some editors based
on VS Code ship an older Electron. Options:

- Use VS Code 1.101 or later.
- Use a Remote profile. It does not need `node:sqlite`.
- In an SSH, WSL or dev container window, the Node.js on the remote machine
  must be 22.13 or later.

## Desktop: keychain errors on Linux

You see a message that starts with `Keychain unavailable`, `Cannot write the
keychain` or `Cannot read the keychain`, usually when you save a profile.

On Linux, the app stores the token in the Secret Service of your desktop (for
example GNOME Keyring or KDE Wallet). It must run and be unlocked. A session
without one, such as a bare SSH login or a minimal window manager, has none.
Install and start a Secret Service provider, log in again, and retry. The app
never saves the token to a file as a fallback, so the profile cannot be saved
until the keychain works.

The Windows and macOS keychain paths have not been tested on real machines yet.
If you see an error there, please report it.

## Data looks stale

1. Look at the freshness pill. Click it. See [Freshness indicator](../reference/freshness-indicator.md).
2. If a project shows an error in the popover, read it. A failed sync stores
   the message in the form `GitLab API error <status>: <detail>`:
   - Status `401` or `403`: the token expired, was revoked, or its user cannot
     read the project. Edit the profile and enter a new token, or change
     `GITLAB_TOKEN` on the server and restart it.
   - Status `404`: GitLab does not know the project ID, or the token cannot see
     it. Check the project ID.
   - Status `502`: Pulse could not reach GitLab, or GitLab sent an answer Pulse
     could not read. Check the address, your network and any VPN.

   The messages `GitLab rejected the access token.` and `Cannot reach GitLab
   at ...` are different. They appear in the drawer, or when you click
   **Validate** in the profile dialog.
3. If the pill says `Never synced` on a server, nothing has synced yet. Start a
   sync as described in [Sync and run a full check](sync-and-full-check.md), and set
   `SYNC_INTERVAL_MINUTES` for automatic syncs.
4. A Local profile without a token never syncs. Edit the profile and add one.
5. On a Remote profile, the data is only as fresh as the server's own sync.
   Ask the server admin.
6. Issues that changed in GitLab only a second ago can show up at the next
   change in the project. The check compares times to the second.

## Seeding is skipped

On a server with `SEED_LOCAL_DATA=true`, the log says one of:

```text
Skipping synthetic generation: GITLAB_TOKEN or PROJECT_IDS is configured.
Skipping synthetic generation: the database already has a project.
Skipping synthetic generation: the database already has issues.
```

This is on purpose. The server never mixes demo data into real data.

- For a demo, start without `GITLAB_TOKEN` and `PROJECT_IDS`. Do not copy
  `.env.example` to `.env`; it contains a placeholder token.
- If the database already has data, use a new data folder or volume.
- The log also skips seeding when old Parquet files exist at
  `data/processed/issues_*.parquet`.

## The server refuses to start because of ADMIN_PASSWORD

You see:

```text
Refusing to listen on 0.0.0.0 with the default admin password. Set ADMIN_PASSWORD to a secret value, or set PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1 for a local evaluation.
```

The server listens beyond your own machine, and the password is `admin`, empty
or unset. Set `ADMIN_PASSWORD` to your own value, in `.env` or with
`-e ADMIN_PASSWORD=...`. Use `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1` only for a
local test.

## The server cannot write to the data folder

If you mount `./data` from your computer and the container fails to create the
database, the folder is not writable by the container user (ID 1000). Run
`sudo chown 1000:1000 data`, or use a Docker named volume.

## An error says `PROJECT_IDS must be a comma-separated list of integers`

A value like `1,abc` stops the server at startup. Use only whole numbers
separated by commas.
