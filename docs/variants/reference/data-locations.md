# Data locations

For: admins and developers who need to find, back up or delete Insights data.

This page lists where each variant keeps its database, rules, history, tokens
and logs.

A word on terms: the **database** (`insights.db`) holds the synced issues. The
**rules** are YAML files that say how issues are sorted and checked. The
**history** is a `.history` folder next to the rules, with the earlier version
of each file (the newest 20 per rule set).

## Web server

| What | Where |
|---|---|
| Database | `<DATA_DIR>/insights.db`. In the Docker image: `/app/data/insights.db`. With compose or the `docker run` examples: `./data/insights.db` on the host. |
| Rules | `<DATA_DIR>/rules/*.yaml`. Until this folder has a `*.yaml` file, the server uses the template in `packages/core/templates/rules/` (`INSIGHTS_RULES_TEMPLATE`). The first save from the dashboard writes the files to `<DATA_DIR>/rules/`. |
| History | `<DATA_DIR>/rules/.history/` |
| GitLab token | The server's environment: `GITLAB_TOKEN`, and optionally `GITLAB_DEFAULT_USER_TOKEN`. |
| Users' drawer tokens | In each person's browser, in `localStorage` under the key `insights_gitlab_token`. Never on the server. |
| Logs | Standard output of the process. With Docker: `docker logs <container>`. |
| Data of the earlier Python server | `data/processed/`, `data/analytics/`, `data/state/`. The Node server ignores them. |

The demo tutorial keeps the data in the Docker volume `insights-demo-data`.

## VS Code extension

Each Local profile has its own folder under the extension's global storage
folder:

```text
<globalStorage>/profiles/<profile id>/insights.db
<globalStorage>/profiles/<profile id>/rules/
<globalStorage>/profiles/<profile id>/rules/.history/
<globalStorage>/profiles/<profile id>/scheduler.lock
```

`scheduler.lock` says which VS Code window runs the automatic sync.

The extension id is `bahonavi.insights-for-gitlab`. The global storage folder is the
usual VS Code location for that id. We did not check these paths on each
system, so treat them as the expected ones:

| System | Expected `<globalStorage>` |
|---|---|
| Linux | `~/.config/Code/User/globalStorage/bahonavi.insights-for-gitlab` |
| macOS | `~/Library/Application Support/Code/User/globalStorage/bahonavi.insights-for-gitlab` |
| Windows | `%APPDATA%\Code\User\globalStorage\bahonavi.insights-for-gitlab` |

Other editors use their own folder name instead of `Code`. In an SSH, WSL or
dev container window, the extension runs on the remote machine, so the folder is
on that machine.

| What | Where |
|---|---|
| Profile list and active profile | VS Code's `globalState`, keys `insightsForGitLab.profiles` and `insightsForGitLab.activeProfile`. No tokens. |
| GitLab read token | VS Code secret storage, key `insightsForGitLab.token.<profile id>` |
| GitLab write token (optional) | VS Code secret storage, key `insightsForGitLab.writeToken.<profile id>` |
| Logs | The **Insights for GitLab** channel in the **Output** panel |

A Remote profile stores no issues and no rules. Deleting a profile deletes its
folder and its secret.

## Desktop app

The app data folder is named after the app identifier,
`io.github.bleviet.insights-for-gitlab`:

| System | Folder |
|---|---|
| Windows | `%APPDATA%\io.github.bleviet.insights-for-gitlab` |
| macOS | `~/Library/Application Support/io.github.bleviet.insights-for-gitlab` |
| Linux | `~/.local/share/io.github.bleviet.insights-for-gitlab` |

| Path inside it | Content |
|---|---|
| `profiles.json` | The profile list and the active profile. No tokens. |
| `profiles/<id>/insights.db` | The Local profile's database. |
| `profiles/<id>/rules/` | The profile's rules. `.history/` holds earlier versions. |

| What | Where |
|---|---|
| GitLab read token | The system keychain: service `insights-for-gitlab`, key `token.<profile id>` (Windows Credential Manager, macOS Keychain, or the Linux Secret Service) |
| GitLab write token (optional) | The same keychain, key `writeToken.<profile id>` |
| Remote admin session | A cookie file `.cookies` in the app's cache folder. It can survive a restart while the server's session is valid. |
| Window size and position | Remembered by the app. We did not check where the file is. |
| Logs | The console only. There is no log file. |

Deleting a profile removes its folder and its keychain entry.

## Browser data (all variants that show the web page)

- Theme, the `#` or `%` choice and similar view settings: the browser's
  `localStorage`.
- The columns of the issue table (which are shown and in what order), under
  the key `insights_table_columns`: the browser's `localStorage`, per device.
  Clearing cookies and site data removes it; **Columns > Save to file** writes
  it to a file and **Restore from file** brings it back.
- The installed web app (PWA) caches only the page files, never `/api/*` data.
