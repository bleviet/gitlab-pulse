# Which variant should I use?

For: people who want to start using Insights for GitLab, and admins who run it.
You will have: a choice of variant, and a map of every page in this folder.

Insights for GitLab shows the issues of your GitLab projects as charts, a board and a
table. It comes in three forms. All three show the same dashboard.

## The three variants

**Web server (Docker).** One server runs on a machine you control. It reads
issues from GitLab with one shared access token and keeps them in a database.
Everyone opens the dashboard in a browser. You can also install the page as an
app from Chrome or Edge (a PWA, a progressive web app). An admin sets up the
server, the project list and the rules. Everyone else only needs the address.

**VS Code extension.** The dashboard opens inside VS Code, with a list of
issues in the sidebar and the data age in the status bar. In an issue, you can
create a Git branch with one click. The extension is not on the Marketplace
yet. You install it from a `.vsix` file from the GitHub releases.

**Desktop app.** A normal program for Windows, macOS and Linux. It lives in
the system tray, so it keeps the data fresh after you close the window. The
installers are in the GitHub releases (the latest is `v2026.03`). They are not
tested on real systems yet, so treat the app as a first test version.

## Local and Remote profiles

The VS Code extension and the desktop app both use profiles. A profile is one
saved connection.

- A **Local profile** reads issues straight from GitLab with your own personal
  access token (PAT) and stores them on your computer. No server is needed.
- A **Remote profile** shows an Insights server that someone else runs. It stores
  nothing on your computer.

The web server variant has no profiles. The server is the one data source.

## Quick decision guide

| If you... | Use |
|---|---|
| are an admin and want one dashboard for a team | Web server (Docker) |
| want to try Insights in five minutes without GitLab | Web server, with demo data |
| work in VS Code all day and want issues next to your code | VS Code extension |
| want Insights as its own app, with a tray icon meant to keep data fresh | Desktop app |
| want your own view of GitLab and have no server | A Local profile (VS Code or desktop) |
| want to see what your team sees | A Remote profile (VS Code or desktop) |

You can combine them. A team can run one server, and each person can use a
browser, the extension or the desktop app with a Remote profile. Each person
can also add a Local profile for their own projects.

Each profile and each server is its own instance. Instances share nothing, not
even rules. See [Instances and data](explanation/instances-and-data.md).

## Customize your view

The view follows rules that map your GitLab labels to issue types, priorities and
workflow stages. If you run Insights on your own GitLab and most issues show `Unset`
or `Backlog`, start with the tutorial [Make Insights fit your
labels](tutorials/4-make-insights-fit-your-labels.md). The how-to guides next to it
cover single tasks, such as [Set up rules per team](how-to/set-up-rules-per-team.md).

## Status of each variant

- Web server: the Docker image is the default build of this repository. It has
  run on a test server.
- VS Code extension: tested against a mock of VS Code and in an automated run
  in a real editor. It has not been published. You build the `.vsix` or get it
  from a release.
- Desktop app: the code has unit tests, and an end-to-end test runs a debug
  build on Linux. The tray, close-to-tray, and background sync while the window
  is hidden are not tested on any system. The released installers themselves
  are untested too, and so are the keychain, the updater and links in the
  system browser on Windows and macOS. The releases have no in-app updates.

## Map of the pages

The pages follow the [Diataxis](https://diataxis.fr/) split: tutorials teach,
how-to guides solve one task, reference pages list facts, and explanations give
the background.

### Tutorials (learn by doing)

1. [Run Insights in Docker with demo data](tutorials/1-server-docker.md)
2. [Use Insights in VS Code](tutorials/2-vscode.md)
3. [Install the desktop app](tutorials/3-desktop.md)
4. [Make Insights fit your labels](tutorials/4-make-insights-fit-your-labels.md)

### How-to guides (solve one task)

- [Connect the server to GitLab](how-to/connect-server-to-gitlab.md)
- [Deploy, update and roll back the server](how-to/deploy-update-rollback.md)
- [Connect to a remote server](how-to/connect-to-remote-server.md)
- [Manage profiles](how-to/manage-profiles.md)
- [Share rules between instances](how-to/share-rules.md)
- [Map labels to types, priorities and impact](how-to/map-labels-to-types-priorities-impact.md)
- [Define workflow stages](how-to/define-workflow-stages.md)
- [Set the stale limit and quality checks](how-to/set-quality-checks.md)
- [Group work into contexts](how-to/group-work-into-contexts.md)
- [Set up rules per team](how-to/set-up-rules-per-team.md)
- [Match titles and use regex](how-to/match-titles-and-regex.md)
- [Change colours](how-to/change-colours.md)
- [Edit the rules YAML directly](how-to/edit-the-yaml-directly.md)
- [Sync and run a full check](how-to/sync-and-full-check.md)
- [Find issues with search and filters](how-to/find-issues.md)
- [Work from the keyboard](how-to/work-from-the-keyboard.md)
- [Walk through issues in a standup](how-to/run-a-standup.md)
- [Set a reminder on an issue](how-to/set-a-reminder.md)
- [Edit an issue from Insights](how-to/edit-an-issue-from-insights.md)
- [Create a branch from an issue](how-to/create-branch-from-issue.md)
- [Ask an AI assistant about your issues](how-to/ask-an-ai-assistant.md)
- [Build from source](how-to/build-from-source.md)
- [Troubleshooting](how-to/troubleshooting.md)

### Reference (look something up)

- [Variants at a glance](reference/variants-at-a-glance.md)
- [Configuration](reference/configuration.md)
- [Data locations](reference/data-locations.md)
- [Rules YAML reference](reference/rules-yaml.md)
- [Label suggestions](reference/label-suggestions.md)
- [Commands](reference/commands.md)
- [Freshness indicator](reference/freshness-indicator.md)

### Explanation (understand why)

- [How the variants fit together](explanation/how-the-variants-fit.md)
- [Instances and data](explanation/instances-and-data.md)
- [How rules shape the view](explanation/how-rules-shape-the-view.md)
- [How sync works](explanation/how-sync-works.md)
- [Security in plain words](explanation/security-in-plain-words.md)

## Other documents

- The repository [README](../../README.md) covers the dashboard features and the
  quick start.
- [Operations guide](../guidelines/GUIDE_Operations.md) has more detail on
  running a server.
- Technical specifications for developers are in [docs/spec](../spec/).
