# Tutorial: use Insights in VS Code

For: developers who use VS Code and have a GitLab account.

At the end you will have: the extension installed from a `.vsix` file, a Local
profile that syncs your own GitLab projects, the issue list in the sidebar, the
data age in the status bar, and one issue open in the dashboard.

You need:

- VS Code 1.101 or later. Other editors based on VS Code may work, but some
  ship an older Node.js and cannot run Local profiles. See
  [Troubleshooting](../how-to/troubleshooting.md).
- A GitLab account, and one or two projects you are a member of.
- A personal access token (PAT) for GitLab. A PAT is a password-like text that
  lets a program act as you. You create one in the next step.

The extension is not on the Visual Studio Marketplace. You install it from a
file.

## 1. Create a GitLab token

1. In GitLab, open your user settings and find **Access tokens**.
2. Create a new token. Give it a name such as `insights`.
3. Tick the scope `read_api`. This lets Insights read issues. It cannot change
   anything.
4. Create the token and copy it. It starts with `glpat-`. GitLab shows it only
   once.

This is the read token. Insights uses it to sync and to read issues.

If you also want to comment on issues or change them from the issue drawer, create
a second token with the `api` scope and enter it as the optional write token when
you add the profile. Keeping the two apart means syncing and reading never run with a token
that can change GitLab. You can add the write token later. See
[Manage profiles](../how-to/manage-profiles.md).

## 2. Get the extension file

You need the `.vsix` file, for example `insights-for-gitlab-2026.3.0.vsix`. Download
it from the latest release on the releases page
(<https://github.com/bleviet/insights-for-gitlab/releases>), or build it from this
repository (you need Node.js 22):

```bash
npm ci
npm run build -w @insights-for-gitlab/vscode
npm run package -w @insights-for-gitlab/vscode
```

The file is created at `apps/vscode/insights-for-gitlab-2026.3.0.vsix`. The
[Build from source](../how-to/build-from-source.md) page has more detail.

## 3. Install it

Pick one way.

- From a terminal:

  ```bash
  code --install-extension apps/vscode/insights-for-gitlab-2026.3.0.vsix
  ```

- In VS Code: open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on
  macOS), run **Extensions: Install from VSIX...**, and choose the file.

Reload the window if VS Code asks you to.

## 4. Open the dashboard

1. Open the Command Palette.
2. Run **Insights for GitLab: Open Dashboard**.

A tab opens with a dialog called **Connect Insights for GitLab**. This is the
onboarding dialog. It appears because you have no profile yet. You cannot close
it before you save one.

## 5. Add a Local profile

The dialog starts on **Connect directly to GitLab**. That is a Local profile.

1. **Profile name**: type a name, for example `Work`. If you leave it empty,
   Insights uses the GitLab host name.
2. **GitLab URL**: keep `https://gitlab.com`, or type the address of your own
   GitLab.
3. **Read token**: paste your `glpat-` token (scope `read_api`).
4. Click **Validate**. Insights checks the address and the token together. When it
   works, you see `Signed in as <your name> (@<username>)` and the token's scopes.
   If the token has the `api` scope, Insights warns that it can change GitLab. You can
   still save it.
5. **Write token (optional)**: paste a token with the `api` scope and click
   **Validate write token**. Insights refuses a write token that does not have the
   `api` scope. Leave it empty to use the read token for changes too.
6. **Projects**: type part of a project name and click **Search** (or press
   Enter). Insights lists projects where you are a member. Tick one or two.
7. **Sync every (minutes)**: keep `5`, or change it. It must be a whole number
   of 1 or more.
8. Click **Save**.

Insights stores the tokens in VS Code's secret storage, not in a file. See
[Security in plain words](../explanation/security-in-plain-words.md).

## 6. Wait for the first sync

The first sync starts as soon as you save. The status bar at the bottom left
shows `Insights · Syncing 1/2`, then `Insights · just now`. A first sync of a big
project can take a while, because Insights downloads every issue once. Later syncs
only fetch what changed.

When the sync ends, the dashboard shows your issues.

## 7. Look at the sidebar and the status bar

- **Sidebar.** Click the Insights for GitLab icon in the Activity Bar (the bar at the
  far left). The **Issues** view lists open issues in groups:
  - **Assigned to Me**: issues assigned to the GitLab user of your token.
  - **Priority 1 / Urgent**: issues with the top priority of your rules.
  - **Stale Issues**: open issues with no update for longer than the stale
    limit of your rules (30 days unless the rules say otherwise).

  An issue can be in more than one group. Each group shows its count. The two
  buttons at the top of the view start a sync and open the dashboard.
- **Status bar.** The item at the bottom left reads `Insights · 4m ago`, which is
  the age of your data. Click it to open the dashboard. It also shows
  `Insights · Syncing 2/3` during a sync, and `Insights · Sync error` if the last sync
  failed.

## 8. Open an issue

Click an issue in the sidebar. The dashboard opens with that issue in the
drawer on the right.

The drawer shows live details from GitLab: the description, the activity (comments and
changes), labels and milestone. At the top you find **Open in GitLab**, **Copy #iid** and
**Create branch**. The branch button is described in [Create a branch from an
issue](../how-to/create-branch-from-issue.md).

The dashboard text follows your editor font size (`editor.fontSize`), and
`Ctrl+F` (`Cmd+F` on macOS) finds text in the dashboard as in an editor tab.

## What next

- Keep several GitLabs apart: [Manage profiles](../how-to/manage-profiles.md).
- Look at your team's server too: [Connect to a remote
  server](../how-to/connect-to-remote-server.md).
- Understand the timing: [How sync works](../explanation/how-sync-works.md).
- Customize your view, so it matches your labels: [Make Insights fit your
  labels](4-make-insights-fit-your-labels.md).
