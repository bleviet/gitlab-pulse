# How to connect to a remote server

For: people who use the VS Code extension or the desktop app and want to see a
team's Insights server.

This solves: adding a Remote profile, which shows the server's data without
storing anything on your computer.

You need the server address, for example `https://insights.example.com`. Ask the
person who runs the server.

## Steps

1. Open the dashboard in VS Code (**Insights for GitLab: Open Dashboard**) or start the
   desktop app.
2. In the top bar, click the profile badge. It reads `Local · <name>`,
   `Remote · <host>`, or `No profile` if you have none. If you have no profile
   yet, the **Connect Insights for GitLab** dialog opens by itself, and you can skip to
   step 4.
3. In the **Profiles** panel, click **Add profile**.
4. Click **Connect to an Insights server**.
5. **Profile name**: type a name. If you leave it empty, Insights uses the server's
   host name.
6. **Server URL**: type the address, for example `https://insights.example.com`.
7. Click **Save**.

The profile becomes the active one, and the dashboard shows the server's data.
The badge now reads `Remote · <host>`.

## What you can do with a Remote profile

- Read everything the dashboard shows. Reading is open to everyone.
- Nothing is synced on your side. The server does the syncing. The freshness
  pill shows the server's last sync, and the sync commands in VS Code answer
  that a Remote profile is synced by its server.
- Change rules, run jobs and import rules only after you click **Edit** and
  enter the server's admin password. The login lasts until you close the
  profile (VS Code) or for as long as the server's session lasts (desktop).
- Use the drawer to comment or change labels with your own token, as in a
  browser. See **Connect GitLab account** in the drawer.

## The server must report an API version

Before the first request, the app reads `GET /api/health` on the server and
checks that the field `api_version` is `"1"`. Servers from before the
TypeScript server do not report one. If the check fails, you see an error message. See
[Troubleshooting](troubleshooting.md#remote-profile-does-not-report-an-api-version)
for the messages and what to do.

## Notes

- The requests go through the extension or the app, not through a web page, so
  the server needs no special setup for cross-origin requests (CORS, the
  browser rule that limits which sites may call a server).
- A `http://` address is accepted. Use `https://` for anything beyond your own
  machine.
- The app refreshes the sidebar and the dashboard from a remote server about
  every 5 minutes, and when the window gets focus after at least a minute.
