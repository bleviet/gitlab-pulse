# Tutorial: use Pulse in VS Code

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
2. Create a new token. Give it a name such as `pulse`.
3. Tick the scope `read_api`. This lets Pulse read issues. It cannot change
   anything.
4. Create the token and copy it. It starts with `glpat-`. GitLab shows it only
   once.

Later, if you want to comment on issues or change labels from the issue drawer,
you need a token with the `api` scope instead. You can start with `read_api` and
replace the token later. See [Manage profiles](../how-to/manage-profiles.md).

## 2. Get the extension file

You need `gitlab-pulse-2026.1.0.vsix`. Build it from this repository (you need
Node.js 22):

```bash
npm ci
npm run build -w @gitlab-pulse/vscode
npm run package -w @gitlab-pulse/vscode
```

The file is created at `apps/vscode/gitlab-pulse-2026.1.0.vsix`. The
[Build from source](../how-to/build-from-source.md) page has more detail.

## 3. Install it

Pick one way.

- From a terminal:

  ```bash
  code --install-extension apps/vscode/gitlab-pulse-2026.1.0.vsix
  ```

- In VS Code: open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on
  macOS), run **Extensions: Install from VSIX...**, and choose the file.

Reload the window if VS Code asks you to.

## 4. Open the dashboard

1. Open the Command Palette.
2. Run **GitLab Pulse: Open Dashboard**.

A tab opens with a dialog called **Connect GitLab Pulse**. This is the
onboarding dialog. It appears because you have no profile yet. You cannot close
it before you save one.

## 5. Add a Local profile

The dialog starts on **Connect directly to GitLab**. That is a Local profile.

1. **Profile name**: type a name, for example `Work`. If you leave it empty,
   Pulse uses the GitLab host name.
2. **GitLab URL**: keep `https://gitlab.com`, or type the address of your own
   GitLab.
3. **Personal access token**: paste your `glpat-` token.
4. Click **Validate**. Pulse checks the address and the token together. When it
   works, you see `Signed in as <your name> (@<username>)`.
5. **Projects**: type part of a project name and click **Search** (or press
   Enter). Pulse lists projects where you are a member. Tick one or two.
6. **Sync every (minutes)**: keep `5`, or change it. It must be a whole number
   of 1 or more.
7. Click **Save**.

Pulse stores the token in VS Code's secret storage, not in a file. See
[Security in plain words](../explanation/security-in-plain-words.md).

## 6. Wait for the first sync

The first sync starts as soon as you save. The status bar at the bottom left
shows `Pulse · Syncing 1/2`, then `Pulse · just now`. A first sync of a big
project can take a while, because Pulse downloads every issue once. Later syncs
only fetch what changed.

When the sync ends, the dashboard shows your issues.

## 7. Look at the sidebar and the status bar

- **Sidebar.** Click the GitLab Pulse icon in the Activity Bar (the bar at the
  far left). The **Issues** view lists open issues in groups:
  - **Assigned to Me**: issues assigned to the GitLab user of your token.
  - **Priority 1 / Urgent**: issues with the top priority of your rules.
  - **Stale Issues**: open issues with no update for longer than the stale
    limit of your rules (30 days unless the rules say otherwise).

  An issue can be in more than one group. Each group shows its count. The two
  buttons at the top of the view start a sync and open the dashboard.
- **Status bar.** The item at the bottom left reads `Pulse · 4m ago`, which is
  the age of your data. Click it to open the dashboard. It also shows
  `Pulse · Syncing 2/3` during a sync, and `Pulse · Sync error` if the last sync
  failed.

## 8. Open an issue

Click an issue in the sidebar. The dashboard opens with that issue in the
drawer on the right.

The drawer shows live details from GitLab: the description, the activity (comments and
changes), labels and milestone. At the top you find **Open in GitLab**, **Copy #iid** and
**Create branch**. The branch button is described in [Create a branch from an
issue](../how-to/create-branch-from-issue.md).

## What next

- Keep several GitLabs apart: [Manage profiles](../how-to/manage-profiles.md).
- Look at your team's server too: [Connect to a remote
  server](../how-to/connect-to-remote-server.md).
- Understand the timing: [How sync works](../explanation/how-sync-works.md).
- Customize your view, so it matches your labels: [Make Pulse fit your
  labels](4-make-pulse-fit-your-labels.md).
