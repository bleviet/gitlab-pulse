# Variants at a glance

For: anyone comparing the variants.

This page lists what each variant has and where it stores things. For advice on
choosing, see [Which variant should I use?](../README.md).

## Feature matrix

"Yes" means the code provides it. "Not tested" means the code exists, but nobody
has run it on that system yet.

| | Web server (Docker) | VS Code extension | Desktop app |
|---|---|---|---|
| Runs as | Node 22 server, browser UI | Webview in VS Code | Tauri v2 program (Windows, macOS, Linux) |
| Local profile (own token, data on your computer) | No. The server is the instance. | Yes | Yes |
| Remote profile (window onto a server) | Not needed. The browser talks to the server. | Yes | Yes |
| Several profiles | No | Yes | Yes |
| Start with stored data when GitLab or the network is down | The server needs to be reachable | Yes, with a Local profile | Yes, with a Local profile |
| Sidebar issue list | No | Yes: Assigned to Me, Priority 1 / Urgent, Stale Issues | No |
| Status bar item | No | Yes: `Insights · 4m ago` | No |
| Tray icon, and close-to-tray | No | No | In the code, not tested on any system |
| Create branch from an issue | No | Yes | No |
| Copy `#iid` button | No | Yes | Yes |
| Issue panel: comment and change labels | Yes | Yes | Yes |
| Issue panel: scoped labels (`type::bug`) shown in two parts; labels are sent as chosen and GitLab paid plans keep one per scope | Yes | Yes | Yes |
| Issue panel: edit assignees, milestone, due date, weight, state, linked items, child items and description, with a Markdown preview | Yes | Yes with a Local profile. With a Remote profile only if the server supports it. | Same as the VS Code extension |
| Create an issue (**New issue** in the top bar) | Yes, with a user token (`api` scope) | Yes with a Local profile and a write token. With a Remote profile only if the server supports it. | Same as the VS Code extension |
| Search descriptions, assignee and label filters from the search box | Yes | Yes | Yes |
| Keyboard shortcuts (vim-style), panes and the standup "covered today" marks | Yes | Yes. `Ctrl+H` and `Ctrl+L` can be taken by VS Code in some setups | Yes |
| Personal issue reminders (stored on the device, per browser or app) | Yes | Yes | Yes |
| Read-only MCP server for AI assistants | Yes (`/mcp`) | Yes (VS Code 1.101 or later) | No |
| Install as an app (PWA) | Yes, on `https://` or `localhost` | No | Not applicable |
| Automatic updates | You rebuild the image | Through the editor, once published | Only in builds with the updater; the published releases have none. Not tested. |
| Rule export | Browser download | Save dialog | Save dialog |
| Admin login for rules and jobs | Yes (`ADMIN_PASSWORD`) | Local: none. Remote: server password. | Local: none. Remote: server password. |
| Who syncs | The server, with `GITLAB_TOKEN` | Your Local profile, with your own token | Your Local profile, with your own token |
| Where GitLab tokens live | `GITLAB_TOKEN` in the server's environment. A user's drawer token is in the browser's `localStorage`. | VS Code secret storage | The operating system keychain |
| Where data lives | `data/insights.db` and `data/rules/` | Extension global storage, per profile | App data folder, per profile |
| How you get it | Build the Docker image | Install a `.vsix` file. Not on the Marketplace. | Installers in the GitHub releases (latest `v2026.03`) |

## Requirements

| | Needs |
|---|---|
| Web server | Docker, or Node.js 22 to run from source |
| VS Code extension | VS Code 1.101 or later. Local profiles also need Node.js 22.13 or later in the editor, which VS Code 1.101 has. |
| Desktop app | Windows (MSI or NSIS), macOS (DMG, Apple silicon M1 or later only) or Linux (AppImage or DEB). Linux needs a Secret Service for the token. |

## How much was tested

- Server: contract tests against a mock GitLab, and a run on a test server with
  a real GitLab.
- VS Code extension: unit tests against a mock of VS Code, and an automated run
  inside a real VS Code. Not published.
- Desktop app: unit tests, and an end-to-end test that runs a debug build on
  Linux without a tray host. Not tested on any system: the tray, close-to-tray,
  and background sync while the window is hidden. The released installers are
  untested. Also not tested on real Windows or macOS machines: keychain, links
  in the system browser, Windows and macOS builds, updater.

More pages: [Data locations](data-locations.md),
[Configuration](configuration.md),
[How the variants fit together](../explanation/how-the-variants-fit.md).
