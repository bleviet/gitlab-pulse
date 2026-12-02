# @insights-for-gitlab/desktop

The Insights for GitLab desktop app: a Tauri v2 shell around the shared dashboard UI
(`packages/ui`) with `InsightsEngine` (`packages/core`) running inside the
WebView. See `docs/plan/unified-multi-variant.md` for where this fits.

The app supports the same two kinds of profile as the VS Code extension. A
**Local** profile syncs directly from GitLab with the user's own token into a
SQLite database of its own. A **Remote** profile is a window onto a hosted
Insights for GitLab server. Profiles share nothing (Instance Model in the plan).

## How it works

```text
WebView                                         Rust (src-tauri/src)
-------                                         --------------------
packages/ui  (App, charts, drawer)
   | VsCodeBridgeTransport + createBridgeHost   (in-memory loopback, src/loopback.ts)
src/boot.ts: ProfileStore, SessionManager, RPC dispatch
   | Local profile                  | Remote profile
InsightsEngine                         createRemoteHandlers (api_version check)
   |-- TauriSqlDriver  ----------->  sql_*      rusqlite, one connection per database
   |-- TauriRuleFileStore -------->  rules_*    confined to profiles/<id>/rules
   |-- template rules ------------>  template_* bundled resource, read-only
   |-- token from TauriSecretStore > secret_*   OS keychain (keyring)
   |-- fetch (plugin-http) ------->  tauri-plugin-http (no CORS, cookie jar)
src/externalLinks.ts: http(s) link clicks ->   tauri-plugin-opener, navigation.rs (window guards)
```

There is no UI code in this package. The desktop build runs the UI package's
own `index.html` and components and replaces one thing, the script the page
loads: `vite.config.ts` resolves `/src/main.tsx` to `src/main.tsx` here, which
calls `bootDesktop()` (installs the loopback transport and the desktop
`InsightsHost` with `setTransport`/`setHost`) and renders `App`. `packages/ui` is
not changed for this. Consequences:

- The service worker is never registered: the desktop entry does not import
  `registerSw`, and the UI's own guard also refuses `mode=desktop`, any Tauri
  window, and any non-`http:` scheme on `localhost` (so `tauri://localhost`).
- `tests/entry.test.ts` fails if the desktop entry stops loading the
  stylesheets the UI entry loads, or starts registering a worker.
- The hosted web, demo, and VS Code builds are built from `packages/ui` with
  their own configs and are unaffected.
- `createBranch` does not exist on desktop, so the UI offers no branch action.
  `saveTextFile` (rule export) asks the Rust `save_text_file` command, which
  opens the save dialog itself; the WebView never supplies a path.

## Commands

```bash
npm install                                     # from the repository root
npm run build -w @insights-for-gitlab/desktop          # typecheck + UI build into apps/desktop/dist
npm test -w @insights-for-gitlab/desktop               # Vitest
cd apps/desktop && npm run tauri dev            # needs Rust and the OS webview libraries
cd apps/desktop && npm run tauri build          # installers for the current OS
```

`dev` and `build` first copy `packages/core/templates/rules/` to
`src-tauri/resources/rules/` (git-ignored), the template rules the app bundles.
Linux needs `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev
librsvg2-dev libssl-dev libdbus-1-dev pkg-config`; macOS needs the Xcode
command line tools; Windows needs the MSVC build tools and WebView2.
Installers are built by `.github/workflows/release.yml` on tags `vYYYY.NN`
(Windows `.msi` and NSIS `.exe`, macOS `.dmg` for Apple silicon only (M1 or
later, no Intel build), Linux `.AppImage` and `.deb`); the same workflow releases the VS Code extension. The app version is
`YYYY.N.0` (`2026.1.0` for `v2026.01`). The Windows MSI format limits its major
version to 255, so `bundle.windows.wix.version` in `tauri.conf.json` holds the
MSI version `YY.N.0` (`26.1.0`). `node scripts/version.mjs set 2026.01` keeps
both in sync.

Rust unit tests and a compile check without installing the toolchain:

```bash
docker run --rm -v "$PWD/apps/desktop:/w" -w /w/src-tauri rust:1-bookworm bash -c \
  "apt-get update && apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
   libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev pkg-config \
   && cargo test"
```

(`dist/` and `src-tauri/resources/rules/` must exist; run the npm build first.)

## End-to-end test

`e2e/` launches the real Linux build of the app and drives it through
`tauri-driver` and `WebKitWebDriver` (the official Tauri WebDriver route) on an
Xvfb display, inside Docker:

```bash
apps/desktop/e2e/run-in-docker.sh      # builds the image, the app, and runs the test
```

The image (`e2e/Dockerfile`: `rust:1-bookworm`, `libwebkit2gtk-4.1-dev`,
`webkit2gtk-driver`, Xvfb, `gnome-keyring`, Node 22, `tauri-driver` 2.2.0) is
built from this repository's pinned inputs. The repository is mounted read-only
and copied inside the container; `cargo`, the build output, and the npm cache
are named volumes (`insights-e2e-*`), so the first run compiles Tauri (several
minutes) and later runs rebuild only what changed. Screenshots of a failing step
and the driver and server logs go to `e2e/artifacts/` (git-ignored).
`.github/workflows/desktop-e2e.yml` runs the same script on pull requests that
touch `apps/desktop`, `packages/core`, or `packages/ui`.

What the test (`e2e/specs/desktop.e2e.ts`, run with Vitest and a small W3C
WebDriver client in `e2e/webdriver.ts`, so no extra dependencies) checks:

- The window loads the UI, shows the brand title and the onboarding dialog
  (there are no profiles), and no service worker is registered.
- Onboarding a Local profile through the UI against the mock GitLab of
  `packages/contract` (validate token, search projects, select, save), then the
  dashboard shows the mock's issues and the freshness pill is fresh.
- `profiles/<id>/insights.db` exists in the app data directory, `profiles.json`
  does not contain the token, and the token is in the Secret Service
  (`secret-tool lookup service insights-for-gitlab username token.<id>`).
- Reloading the WebView during a collector run and then syncing again works
  (the reloaded page finds the database unlocked).
- Adding a Remote profile for a running `apps/server` (temporary `DATA_DIR`,
  `SEED_LOCAL_DATA=true`) and seeing its dashboard.
- Clicking "Open in GitLab" in the issue drawer opens the link in the system
  browser and leaves the window on the app; a script navigation
  (`location.assign`) and `window.open` to a web page are redirected to the
  browser too.
- The Add-profile dialog lies fully inside the window. It is portalled to
  `document.body`: inside the top bar, its `backdrop-filter` would make the bar
  the containing block of the dialog's `position: fixed` backdrop.

Test-only setup, none of it in the app: `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, and
`XDG_CACHE_HOME` point at temporary directories, so Tauri's path APIs and WebKit
use them; `dbus-run-session` plus `gnome-keyring-daemon --unlock` give the app a
real Secret Service; `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1` is set because
WebKit's bubblewrap sandbox needs user namespaces that a default Docker container
does not allow. The opener plugin runs `xdg-open`; the test puts a stub of that name
first on `PATH` (`INSIGHTS_E2E_OPENED` names the file it appends the URL to), so the
real plugin, capability, and Rust code run and only the browser is replaced. The mock GitLab does not implement the project list that
onboarding searches, so `e2e/gitlabFront.ts` answers that one request from the
mock's dataset and forwards all others.

## Data on disk

Under the app data directory (`%APPDATA%\io.github.bleviet.insights-for-gitlab`,
`~/Library/Application Support/io.github.bleviet.insights-for-gitlab`,
`~/.local/share/io.github.bleviet.insights-for-gitlab`):

| Path | Content |
|---|---|
| `profiles.json` | Profile list and the active profile id. No tokens. |
| `profiles/<id>/insights.db` | The Local profile's SQLite database (WAL). |
| `profiles/<id>/rules/` | The profile's rule files; `.history/` holds snapshots. |

Tokens are in the OS keychain: service `insights-for-gitlab`, key `token.<profileId>` (read
token) and `writeToken.<profileId>` (optional write token).
Deleting a profile removes its directory and keychain entries; changing a Local
profile's GitLab URL does the same for its data, because stored issues belong to
the old instance.

## Decisions

### SQLite: custom Rust commands over `rusqlite`, not `tauri-plugin-sql`

`tauri-plugin-sql` uses a sqlx pool, so the `BEGIN` and `COMMIT` of a
JavaScript transaction can run on different connections and the per-page commit
(page and cursor in one transaction) would not be atomic. `src-tauri/src/sql.rs`
keeps one `rusqlite` connection (feature `bundled`, so no system SQLite) per
open database behind a `Mutex`: `sql_open`, `sql_exec`, `sql_run`, `sql_query`,
`sql_close`. WAL and `busy_timeout = 5000` are set on open.

`src/tauriSqlDriver.ts` serializes every call and every transaction through one
FIFO (the semantics of core's `NodeSqliteDriver`) and sends
`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` as ordinary commands on that
connection. It passes core's `runSqlDriverConformance` suite in
`tests/tauriSqlDriver.test.ts`, with `invoke` replaced by a stand-in backed by
`node:sqlite`. Differences from `NodeSqliteDriver`:

- Using the outer driver (or calling `transaction()` on it) inside a transaction
  callback is not detected, because a WebView has no async-context tracking; the
  call would wait behind the transaction forever. Core uses the `tx` handle. The
  `tx` handle rejects nested transactions and use after the transaction ended.
- `sql_open` takes a profile id, not a path, so the WebView can only open
  `profiles/<id>/insights.db` (ids are `[A-Za-z0-9_-]{1,64}`). `ATTACH` (and so
  `VACUUM INTO`) is denied by an authorizer and an attached-database limit of 0.
- Opening a path that is already open (the WebView reloaded without closing it,
  maybe mid-transaction) rolls the old connection back and replaces it, so the
  reloaded page does not find the database locked. The page also closes its
  database on `pagehide`, best effort.

Wire format of parameters and results (JSON): `null`, strings, and numbers as
themselves; a whole number binds as INTEGER, any other as REAL; non-finite
numbers are rejected. `Uint8Array` is `{"$blob": "<base64>"}` in both
directions. A `bigint` is sent as `{"$int": "<decimal>"}`, and an INTEGER
column outside +-(2^53 - 1) comes back as `{"$int": ...}` and is decoded to a
`bigint`, so no value is rounded by JSON. Smaller integers come back as numbers.

### Files, secrets, profiles

Rule files are not accessed through `tauri-plugin-fs` (its scopes are static
paths and the profile directories are created at run time). `rules.rs`
implements `RuleFileStore` for one root: names are `file.yaml` or
`.history/file.yaml` only, and anything else (`..`, absolute paths, `\`, `:`,
deeper nesting, control characters) is rejected before the filesystem is
touched. Writes go to a temp file in the same directory and are renamed over
the target; `list` returns `*.yaml` files including symlinks to files;
`history` returns `.history/<stem>-<stamp>.yaml`, newest first. The template
rules are read through the same code from the bundled resource directory.

`secret_get`/`secret_set`/`secret_delete` accept only `token.<profileId>` and
`writeToken.<profileId>` keys.
Symlinks: `list` and `read` follow a symlink to a regular file, so a rule file
may be linked into a profile's `rules/` directory from elsewhere. A save then
replaces the link itself with a regular file (the rename does not write through
it), so the linked original is not modified.

A failing keychain (for example no Secret Service on a headless Linux session)
is reported to the UI as an error; tokens are never written to disk.

### HTTP and the Remote admin cookie

All GitLab and Remote-server traffic goes through `@tauri-apps/plugin-http`, so
there is no CORS, and the plugin's `cookies` feature keeps the Remote profile's
admin session cookie in the Rust client. The capability allows
`https://*:*` and `http://*:*`: the GitLab and server URLs are chosen by the
user at run time, so no narrower static scope can work. The trade-off is that a
script running in the WebView could request any URL. The WebView only loads the
bundled UI, the CSP in `tauri.conf.json` allows only `'self'` scripts, and the
UI sanitizes GitLab HTML; this should be treated as the main attack surface of
the app. (The `*:*` form is needed: `https://*` matches only the default port,
which would block GitLab on `:8443`. This was checked against the
`urlpattern` crate the plugin uses.)

The plugin's cookie jar is saved to a `.cookies` file in the app cache
directory, so a Remote admin session survives a restart for as long as the
server's cookie lives. The plugin also drops a `Cookie` request header set by
JavaScript (it is a forbidden header; it logs a warning), so the jar is the
only way the cookie reaches the server.

Core's remote handlers read `Set-Cookie` with `Headers.getSetCookie()`. A
WebView `Response` may hide that header; the plugin re-exposes it when it can.
`createRemoteHandlers` now tolerates a missing `getSetCookie`, falls back to
`get("set-cookie")`, and when nothing is visible it sends no `Cookie` header
and relies on the host cookie store (tests: `packages/core/tests/host/remote.test.ts`).

### External links

The WebView has no browser chrome, so links need explicit handling:
`target="_blank"` does nothing on WebKitGTK, and a plain `href` would navigate
the app's only window to the linked page, with no way back and with the app's
IPC reachable from a foreign page. "Open in GitLab", the image "Open original",
and links inside the sanitized GitLab issue HTML all hit this.

- `src/externalLinks.ts` (installed by `bootDesktop`, desktop only; `packages/ui`
  is unchanged) listens for `click` (primary button) and `auxclick` (middle
  button) on `document`, in the bubble phase, so a handler in the UI that calls
  `preventDefault` (the drawer's in-app issue links) wins. For an `<a href>`
  that resolves to an http(s) URL outside the app's own origin it calls
  `preventDefault` and opens the URL with `@tauri-apps/plugin-opener`. Relative,
  hash, same-origin, and every other scheme (`javascript:`, `file:`, `mailto:`,
  ...) are left alone.
- `src-tauri/src/navigation.rs` backs this in Rust, so nothing can navigate the
  WebView away even without a click (a script, a redirect, an anchor added after
  the listener ran). The main window is created in `setup` from the config
  entry (`create: false` in `tauri.conf.json`), with `on_navigation` and
  `on_new_window`. Only the app's origin (`tauri://localhost`,
  `http(s)://tauri.localhost`, and the dev server when running `tauri dev`) may
  load; an http(s) target is denied and opened in the system browser, anything
  else is denied. A new window (`window.open`) is always denied and handled the
  same way. The decision is a pure function with unit tests.
- The capability grants only `opener:allow-open-url` for `https://*` and
  `http://*`, not `opener:default`, so the WebView cannot open files, paths, or
  other schemes (`mailto:`, `tel:`). The allow-list is as broad as the plugin-http
  one because the GitLab host is chosen by the user, and links in issue
  descriptions point anywhere.

### Window, tray, wake sync

The window position and size are remembered (`tauri-plugin-window-state`). With
the default `tray` cargo feature there is a tray icon with a status line
(`Insights · Updated 4m ago`, refreshed every minute and after each sync), Show,
Sync Now, and Quit. Closing the window hides it, so the engine keeps syncing;
Quit exits. A second launch focuses the running instance
(`tauri-plugin-single-instance`), because two processes would share one
database per profile. Build with `--no-default-features` for a version without a
tray, where closing the window quits.

A Local profile runs the engine's scheduler at the profile's interval (default
5 minutes, 0 turns it off). On start it syncs at once when the data is older
than 2 minutes, otherwise one interval after the last sync. Window focus or
visibility triggers a sync when the last one is older than 10 minutes. There is
no cross-window lock because there is one window.

Disposing a Local session (profile switch or delete) lets a running sync stop
after its current page and waits up to 10 s for it before closing the database.
A run started by the engine's own scheduler cannot be aborted (core has no
handle for it), so it is waited for, not stopped.

### Updater

`tauri-plugin-updater` is compiled in but registered only in builds with the
`updater` cargo feature, because the plugin needs `plugins.updater` (public key
and endpoints) in the Tauri config and refuses to start without it. CI enables
it only when the secrets `TAURI_SIGNING_PRIVATE_KEY` and
`INSIGHTS_UPDATER_PUBKEY` exist: it merges the updater config at build time
(`createUpdaterArtifacts`, the key, and the endpoint from the repository
variable `INSIGHTS_UPDATER_ENDPOINT`) and builds with `--features updater`;
`tauri-action` then uploads the signatures and `latest.json`. The release fails
when the secrets exist but the variable does not: there is no default, because
GitHub's `latest` release is the newest release, so a later release without
`latest.json` (for example one built without the signing secrets) would hide it.
Use a URL that stays stable for this app, for example a fixed release tag that
the workflow keeps updated. At run time the app asks `app_info.updater` and, only if true,
checks once per start and asks before installing and restarting.

### Content security policy

`script-src 'self'` (Tauri adds hashes for the inline theme script; no
`'wasm-unsafe-eval'`),
`style-src 'self' 'unsafe-inline'` (the UI sets `style` attributes), images from
`self`, `data:`, `blob:`, and any http(s) host, and no `connect-src` beyond IPC:
network access is through the Rust HTTP client, not the WebView.

## Not verified

Verified by unit tests: TypeScript typecheck, 83 Vitest tests (driver
conformance, rule store, profiles, host handlers, boot wiring with a stand-in
Rust side), `cargo check` (default features, `--no-default-features`,
`--features updater`), `cargo test` (33 tests), `cargo clippy --all-targets
-D warnings` (all three feature sets), and `cargo tauri build --debug
--bundles deb` (the template rules land in `resources/rules/` next to the
binary, the path `template_*` reads) in a `rust:1-bookworm` container.

Verified by the end-to-end test (Linux, WebKitGTK 2.50, tauri-driver 2.2.0):
the real IPC argument naming, onboarding and sync through the UI, plugin-http
against a real HTTP server, the Secret Service keychain, the reload recovery,
and a Remote profile.

Not verified: keychain, tray and close-to-tray, plugin-http, and the external-link
opener and navigation guard on Windows and
macOS (WebView2 and WKWebView), mermaid under the CSP, `tauri build` for
Windows and macOS, the updater flow, and whether a hidden window keeps timers
running on every OS. The Linux test runs with WebKit's sandbox disabled and
without a tray host (Xvfb has none), so the tray code only has to start without
one.
