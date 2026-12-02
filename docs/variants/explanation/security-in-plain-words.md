# Security in plain words

For: users and admins who want to know where their GitLab token goes, who can
change what, and what each variant can and cannot do on your machine.

This page explains. It gives no steps. For settings, see
[Configuration](../reference/configuration.md).

## Two kinds of token

A personal access token (PAT) is a password-like text that lets a program act as
you in GitLab. It has a scope, which limits what it can do:

- `read_api` lets a program read. It cannot change anything.
- `api` lets a program read and write, for example post a comment.

Insights uses the two for different jobs:

- **Syncing** needs only `read_api`. The server's `GITLAB_TOKEN`, and the read
  token of a Local profile, are only used to read when they sync. Insights' sync
  code never writes to GitLab.
- **Comments and changes to labels, assignees, milestone and description** from
  the issue drawer need `api`.
  - On the server, and in a Remote profile, each person connects their own token
    in the drawer, so GitLab shows the change as made by that person.
  - A Local profile can hold two tokens: a read token and an optional write
    token. The drawer uses the token you typed into the drawer. If you did not,
    changes use the profile's write token, and reads use its read token. Without
    a write token, the read token is used for changes too, and GitLab refuses
    them when it only has `read_api`.
  - The recommended setup for a Local profile is a `read_api` read token and a
    separate `api` write token. Then syncing and reading never run with a token
    that can change GitLab. Insights reads each token's scopes when you enter it,
    warns when the read token has `api`, and refuses a write token without `api`.
    Some GitLab versions and token types do not report their scopes. Insights then
    says so and accepts the token.

## Where tokens are kept

| Variant | Where the sync token lives |
|---|---|
| Server | In the server's environment (`GITLAB_TOKEN`). Whoever can read that environment or the `.env` file can read the token. |
| VS Code | In VS Code's secret storage, the read token and the optional write token under separate keys. Not in the profile list, not in the database, not in logs. |
| Desktop | In the operating system keychain (one entry per token): Windows Credential Manager, macOS Keychain, or the Linux Secret Service. If the keychain does not work, the app shows an error. It does not write the token to a file instead. |

The drawer token (the one with `api` scope) is kept in the browser or webview,
in `localStorage` under the key `insights_gitlab_token`. It stays on that machine.
**Disconnect** in the drawer removes it. The server uses such a token for one
request and does not store or log it.

A server setting, `GITLAB_DEFAULT_USER_TOKEN`, supplies a drawer token for
everyone who has not connected their own. Then every comment on that server is
written as that one user. Use it only on a private, single-user server.

## What is sent where

- A Local profile talks to the GitLab address you gave it, with your token. It
  does not talk to anyone else.
- A Remote profile talks to the Insights server you gave it. The server talks to
  GitLab.
- The browser talks to the Insights server. A token typed into the drawer travels
  in a request header, so use HTTPS or a trusted network. Without HTTPS, anyone
  on the network path could read it.
- The code we checked does not call other services. The fonts are included in
  the app. We have not audited the third-party packages that Insights uses.

## The admin password

On the server, rule changes and sync jobs need the admin password
(`ADMIN_PASSWORD`). Reading the dashboard needs no password. After a correct
password, the server sets a session cookie.

Because the Docker image listens on all addresses, the server refuses to start
with the password `admin`, empty or unset. This stops a shared server from going
live with a well-known password. The check can be switched off with
`INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD=1`, which is meant for local tests only.

The password travels over the network when you log in, so serve the dashboard
over HTTPS if it is reachable beyond your own machine.

A Local profile has no admin login. Only you use that profile on your own
computer, so it always counts as authenticated.

## What the extension and the app can do on your computer

**VS Code extension.** It runs inside VS Code with the rights of VS Code. It
creates files in its own storage folder and reads GitLab over the network.
The dashboard is a webview with a strict content policy: scripts run only from
the extension itself. The webview cannot reach the database or the saved sync token
directly. It sends requests to the extension, which checks every argument before
use. The extension can also create and check out a Git branch through VS Code's
Git extension, only when you click **Create branch**.

**Desktop app.** The window shows the dashboard, and a small Rust part does the
work a web page cannot. The web page can call only the commands the app defines.
Each command limits what it can reach. For example, the database command takes a
profile ID, not a path, so the page can open only that profile's database. The
rule-file command works only inside one profile's `rules` folder. The save dialog
for rule export is opened by the Rust side, so the page cannot choose where a file
goes. Links to web pages open in your normal browser, not in the app window.

One trade-off: all network requests go through the app's Rust HTTP client, and
the allow-list there is broad (any `http://` or `https://` address). It has to
be, because you choose the GitLab and server addresses at run time. The page
itself loads only the app's own scripts, and GitLab HTML is cleaned before it is
shown. Even so, the project's own documentation names this as the main attack
surface of the desktop app.

Neither the extension nor the app has been through an independent security
review.

## Remote admin sessions

When you log in as admin on a Remote profile, the session cookie is kept by the
extension or the app, not by the web page. In VS Code it is held in memory only,
so it is gone when the profile closes. On desktop the cookie jar is saved to a
file in the app's cache folder, so a session can survive a restart for as long as
the server allows.

## Related pages

- [Data locations](../reference/data-locations.md)
- [Instances and data](instances-and-data.md)
- The technical description: section 5 of [TSD_Hosts](../../spec/TSD_Hosts.md#5-security-model).
