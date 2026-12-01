# Tutorial: install the desktop app

For: developers and team leads who want Pulse as its own program on Windows,
macOS or Linux.

At the end you will have: the desktop app installed, a Local profile that syncs
your GitLab projects, a first sync done, and a feel for how the app behaves
when you close the window.

Status: the installers exist only in a draft GitHub release, `v2026.01`,
and the released installers themselves are untested. An automated test runs a
debug build on Linux. The tray, close-to-tray, and background sync while the
window is hidden are not tested on any system. The keychain and the updater are
also untested on real Windows and macOS machines. Treat this as a first test
version.

You need:

- A GitLab account and a personal access token (PAT) with the `read_api`
  scope. Steps to create one are in step 1 of the
  [VS Code tutorial](2-vscode.md#1-create-a-gitlab-token). To edit issues from
  the app you also need a second token with the `api` scope (optional).
- Access to the release. A draft release is visible only to people who can
  write to the repository. If you cannot see it, build the installer yourself
  and use that file in step 1. See [Build from source](../how-to/build-from-source.md#desktop-app).

## 1. Download the installer

Open the releases page of the repository
(<https://github.com/bleviet/gitlab-pulse/releases>) and find
`GitLab Pulse v2026.01`. Download the file for your system (or use the file you built yourself). In the file names below, `2026.1.0` is the version of release `v2026.01`; a later release has a different version:

| System | File |
|---|---|
| Windows (installer) | `GitLab.Pulse_2026.1.0_x64-setup.exe` |
| Windows (MSI package) | `GitLab.Pulse_2026.1.0_x64_en-US.msi` |
| macOS (Apple silicon, M1 or later; no Intel build) | `GitLab.Pulse_2026.1.0_aarch64.dmg` |
| Linux (portable) | `GitLab.Pulse_2026.1.0_amd64.AppImage` |
| Linux (Debian and Ubuntu) | `GitLab.Pulse_2026.1.0_amd64.deb` |

The release does not set up code signing. Your system may warn you that the
program is from an unknown publisher. This is expected for now. Only continue
if the file comes from the repository release or from your own build.

## 2. Install it

- **Windows:** run the `.exe` (or the `.msi`) and follow the dialog.
- **macOS:** open the `.dmg` and drag GitLab Pulse into Applications.
- **Linux, Debian or Ubuntu:**

  ```bash
  sudo apt install ./GitLab.Pulse_2026.1.0_amd64.deb
  ```

- **Linux, AppImage:**

  ```bash
  chmod +x GitLab.Pulse_2026.1.0_amd64.AppImage
  ./GitLab.Pulse_2026.1.0_amd64.AppImage
  ```

Start **GitLab Pulse** from your application menu.

## 3. Add a Local profile

On the first start there is no profile, so the app shows the **Connect GitLab
Pulse** dialog. You cannot close it until you save a profile.

1. Keep **Connect directly to GitLab** selected. This makes a Local profile: the
   app reads issues from GitLab with your own token and stores them on your
   computer.
2. **Profile name**: type a name, for example `Work`.
3. **GitLab URL**: keep `https://gitlab.com` or enter your own GitLab address.
4. **Read token**: paste your `glpat-` token (scope `read_api`).
5. Click **Validate**. You should see `Signed in as <name> (@<username>)` and the
   token's scopes.
6. **Write token (optional)**: paste a token with the `api` scope and click
   **Validate write token**. Leave it empty to use the read token for changes too.
7. **Projects**: type part of a project name, click **Search**, and tick one or
   more projects.
8. **Sync every (minutes)**: the default is `5`. Keep it.
9. Click **Save**.

The app keeps the token in your operating system's keychain (Windows
Credential Manager, macOS Keychain, or the Secret Service on Linux). It does
not write the token to a file.

## 4. Watch the first sync

The first sync starts right after you save. The pill in the top bar changes to
`Syncing…` and then to `Updated just now`. Click the pill to see the projects
and how many issues each one has.

The first sync downloads every issue of the chosen projects, so it can take a
while. Later syncs only fetch what changed.

## 5. Close the window

Click the window's close button. The app does not quit. It hides the window and
keeps running in the system tray (the icon area of your taskbar or menu bar).
This is meant to keep your data fresh in the background. This behaviour is not
tested on any system yet.

Find the Pulse icon in the tray. Left-click it to show the window again. Right-click
or open its menu to see:

- a grey status line such as `Pulse · Updated 4m ago`,
- **Show GitLab Pulse**,
- **Sync Now**,
- **Quit**.

To really close the app, choose **Quit** from the tray menu.

If you start the app a second time, it brings the running window to the front
instead of opening another copy.

If you do not see a tray icon, the window may still be hidden after you close
it. Start the app again to bring it back. On Linux, some desktops need an add-on
to show tray icons.

## What next

- Add more connections: [Manage profiles](../how-to/manage-profiles.md).
- Look at a team server: [Connect to a remote
  server](../how-to/connect-to-remote-server.md).
- Where your data is stored: [Data locations](../reference/data-locations.md).
- Customize your view, so it matches your labels: [Make Pulse fit your
  labels](4-make-pulse-fit-your-labels.md).
