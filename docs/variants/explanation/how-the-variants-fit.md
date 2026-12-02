# How the variants fit together

For: anyone who wants to understand why Insights comes in three forms and what they
share.

This page explains the design. It does not give steps. For steps, see the
[tutorials](../README.md#tutorials-learn-by-doing).

## One core, three shells

Insights has one piece of code that does the real work. It is called the core
(`packages/core`). The core does these things:

- It talks to GitLab and downloads issues.
- It keeps the issues in a SQLite database. SQLite is a database that lives in a
  single file, so nobody has to run a database server.
- It applies the rules, which sort the issues into stages, types and
  priorities, and which check their quality.
- It builds the data the dashboard shows.

Insights also has one web page, the dashboard (`packages/ui`). It draws the charts,
the board and the table.

A shell is a thin layer that puts the core and the dashboard into one kind of
place:

- The **server** shell runs them on a machine you control and serves the
  dashboard to browsers.
- The **VS Code** shell runs them inside the editor. The dashboard is shown in a
  webview, which is a web page inside VS Code.
- The **desktop** shell runs them in a small desktop window. A Rust part
  provides what a web page cannot, such as the database file, the system
  keychain and the tray.

Each shell adds only what its place needs: a web server, a sidebar and a status
bar, a tray and an installer.

## Why this shape

We wanted the same numbers everywhere. If each variant had its own code for
sorting and counting, two people could see different results for the same
issue. With one core, the rules mean the same thing in the browser, in VS Code
and on the desktop.

We also wanted people without a server to use Insights. The core therefore has to
run on a user's computer, not only on a server. The server, the VS Code
extension host and the desktop web view all run JavaScript, so one code base in
TypeScript fits all three. The earlier Python version would have needed a
Python runtime inside the editor and the desktop installer, or a second copy of
the rule logic.

The dashboard does not know where its data comes from. It asks a transport for
data. In the browser, the transport sends requests to the server. In VS Code
and in the desktop app, the transport passes messages to the core in the same
program. This is why the same dashboard works in all three places.

## Local and Remote

VS Code and the desktop app can get their data in two ways. The choice is made
per profile.

- A **Local profile** runs the core on your computer. You give it a GitLab
  address and your own token. It syncs, stores and calculates by itself, so it
  works without a server and shows stored data when you are offline.
- A **Remote profile** does not run the core. It shows a server's results. The
  server does the syncing and the calculating. Your computer stores nothing.

The server shell is the Remote side. A Remote profile talks to the same address
that a browser would, through the same interface. Because clients and servers
are updated separately, the client first checks that the server reports a
matching API version.

## What differs between the variants

The differences come from the place, not from the core:

- A server has one shared token and an admin password. A Local profile has your
  own token and no admin login, because only you use it.
- VS Code can create a Git branch, because the editor has the Git extension. The
  desktop app and the browser cannot.
- The desktop app can keep running in the tray, so it can sync after you close
  the window.
- Only the server can be installed as a PWA from a browser.

The full table is in [Variants at a glance](../reference/variants-at-a-glance.md).

## The earlier Python version

Insights for GitLab (then called GitLab Pulse) started as a Python pipeline with a FastAPI server. That code has been
removed from the repository; it remains in git history. A data folder from that
deployment can be reused: see [Deploy, update and roll
back](../how-to/deploy-update-rollback.md).

## Where to read more

- [Instances and data](instances-and-data.md) explains why profiles and servers
  share nothing.
- [How sync works](how-sync-works.md) explains the sync steps.
- The technical specs are in [docs/spec](../../spec/), and the architecture
  notes are in section 8 of [ARCH_Master](../../architecture/ARCH_Master.md).
