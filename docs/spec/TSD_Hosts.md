# Technical Specification: Standalone Hosts (VS Code Extension and Desktop App)

**Status:** Implemented and unit-tested; the desktop app has not been run as an installed product (see section 8)  
**Scope:** `apps/vscode` and `apps/desktop`: profiles, storage layout, locks, and the security model. Per-app detail is in `apps/vscode/README.md` and `apps/desktop/README.md`; rationale is in `docs/architecture/ARCH_Master.md`, sections 8.3, 8.6, 8.7, and 8.9.

## 1. Common model

Both hosts run the shared UI (`packages/ui`) and answer its requests through the bridge (`VsCodeBridgeTransport` over `postMessage` or an in-memory loopback). The handlers are core's `createLocalHandlers` (Local profile) and `createRemoteHandlers` (Remote profile); the hosts add only profile management, the SQLite driver, secret storage, and platform features.

| | VS Code (`apps/vscode`) | Desktop (`apps/desktop`) |
| :---- | :---- | :---- |
| Engine runs in | Extension host (Node) | WebView (TypeScript) |
| SQLite | `NodeSqliteDriver` over `node:sqlite` | `TauriSqlDriver` over Rust `rusqlite` commands |
| Secrets | VS Code `SecretStorage`, keys `insightsForGitLab.token.<profile id>` (read token) and `insightsForGitLab.writeToken.<profile id>` (write token) | OS keychain, service `insights-for-gitlab`, keys `token.<profileId>` and `writeToken.<profileId>` |
| Rule files | `NodeRuleFileStore` | `TauriRuleFileStore` over Rust `rules_*` commands |
| HTTP | Node `fetch` in the extension host | `@tauri-apps/plugin-http` (no CORS, cookie jar) |
| Extras | Activity Bar tree, status bar, `Create branch` (Git API), `Copy #iid`, MCP server definition (below) | Tray, window state, single instance, updater, rule export dialog |

**MCP (VS Code only).** The extension contributes `mcpServerDefinitionProviders` (`insightsForGitLab.mcp`, label "Insights for GitLab") and registers `McpProvider` (`apps/vscode/src/mcp.ts`) with `vscode.lm.registerMcpServerDefinitionProvider`. For a Remote profile it returns `<serverUrl>/mcp` without headers. For a Local profile it starts, on first use, an HTTP server on `127.0.0.1` with a random port and path `/mcp`; every request must carry `Authorization: Bearer <secret>`, a random value created per activation and compared in constant time. Requests go to the active Local session's core MCP handler (`LocalSession.mcp`); with no Local profile active the server answers `503`. The provider fires `onDidChangeMcpServerDefinitions` when the active profile changes, and closes the server on dispose. With no profile, no server is offered. The tools are read-only and never call GitLab. The desktop app has no MCP server.

The UI interface for a host is `InsightsHost` (`packages/ui/src/lib/host.ts`): `listProfiles`, `saveProfile`, `deleteProfile`, `activeProfileId`, `switchProfile`, `validateGitLab`, `discoverProjects`, and optional capabilities (`createBranch`, `saveTextFile`, `openExternal`: opens a checked http(s) URL in the system browser). Desktop offers no `createBranch`, so the UI hides it.

## 2. Profiles

A `Profile` has `id`, `name`, `kind` (`local` or `remote`), and for Local `gitlabUrl`, `projectIds`, `syncIntervalMinutes`; for Remote `serverUrl`. It never contains a token. The profile list and the active profile id are stored by the host (VS Code `globalState`; desktop `profiles.json`). Profile ids match `^[A-Za-z0-9_-]{1,64}$` because they become directory names.

- **Local.** One instance: its own database, its own rules, synced with the user's own PAT. There is no admin login: the profile counts as authenticated and can edit its rules. Drawer calls use the token the dashboard holds, falling back to the profile's tokens. A Local profile has a read token (sync and live reads) and an optional write token (the calls `apps/server` serves through its write client: issue, note, link, label, assignee, milestone, date, weight, title, description, state, reaction and child-task changes, issue creation, and the pickers used while editing). Without a write token the read token serves both. The engine and the sync never see the write token. The host handler `fetchGitLabUser` returns the account with the token's `scopes` (`GET /api/v4/personal_access_tokens/self`; `null` when GitLab does not report them), and `saveProfile(profile, token?, writeToken?)` stores a string, deletes on `null`, and keeps on absence. `listProfiles` marks a Local profile with a saved write token as `hasWriteToken: true`; the flag is not saved with the profile. The handlers for the current user and the to-dos use the profile's own tokens like the rest: `fetchMe` and `fetchTodos` read with the read token and `markTodoDone` writes with the write token (or the read token without one), the webview's token winning over both. The webview keeps no per-profile token in these hosts (the PAT lives in the host), so the UI cannot tell a profile switch from its own state: both hosts push the host event `{type: "profile"}` from the session manager's `onDidChange`, which fires after the new session is current, for a switch, a deleted active profile and a saved active profile (a changed token reopens the session). The UI reloads the dashboard and starts the lists it reads live with the user's own token (the to-dos and the current user) over on it, because what they read belongs to the old profile.
- **Remote.** A window onto a server instance. Nothing is stored locally. Before the first call the host reads `GET /api/health` and requires `api_version` `"1"`. Rules are read-only unless the user logs in as server admin; the admin cookie is held by the host, not the page.
- Changing a Local profile's GitLab URL deletes its issues and rules (they belong to the old instance) after confirmation. Deleting a profile deletes its directory and secrets.
- A new Local profile starts from the shipped `default.yaml` template, or from rules imported with the rule editor.

## 3. Storage layout

VS Code, under the extension's global storage:

```text
<globalStorage>/profiles/<profile id>/insights.db          SQLite (WAL)
<globalStorage>/profiles/<profile id>/rules/            rule files and .history/
<globalStorage>/profiles/<profile id>/scheduler.lock    scheduler owner
```

Desktop, under the app data directory named after the bundle identifier `io.github.bleviet.insights-for-gitlab` (`%APPDATA%`, `~/Library/Application Support`, or `~/.local/share`):

```text
profiles.json                      profile list and active id; no tokens
profiles/<id>/insights.db             SQLite (WAL)
profiles/<id>/rules/               rule files and .history/
```

The desktop template rules are a bundled resource (`resources/rules/`, copied from `packages/core/templates/rules/` by `scripts/prepare.mjs`) read through the same Rust code. The VS Code build copies them to `template-rules/`.

## 4. Sync scheduling and locks

- **Scheduling (both).** A Local profile syncs on start when the data is older than 2 minutes, every `syncIntervalMinutes` (default 5; 0 turns it off), and when the window gains focus after more than 10 minutes. A reconcile (Tier 2) runs about once a day or on `Full Check`.
- **VS Code, several windows.** Each window has its own extension host. The database is opened with WAL and `PRAGMA busy_timeout = 5000`, so windows read while one writes. One window runs the auto-sync scheduler: it holds `scheduler.lock` (owner id and a heartbeat written every 30 s). A lock without a heartbeat for 2 minutes is stale and another window takes it over. Takeover is not atomic; two windows may both start the scheduler until the next heartbeat, when the loser sees it no longer owns the file and stops. Sync is idempotent and SQLite serializes writers, so the overlap is harmless. `Sync Now` works in any window. The lock decides who polls GitLab; it is not needed for database correctness.
- **Desktop.** One window, no cross-window lock. `tauri-plugin-single-instance` focuses the running instance on a second launch, because two processes would share one database per profile. Closing the window hides it (with the `tray` feature) so the engine keeps syncing.
- **Desktop database handles.** `sql_open` on a path that is already open (a reloaded WebView) rolls back the old connection and replaces it, so the reloaded page does not find the database locked.

## 5. Security model

The WebView or webview page is treated as less trusted than the host process: it renders GitLab-supplied HTML (sanitized by the UI with DOMPurify) and holds the user's token in `localStorage`.

**Content security policy.**

- VS Code webview (`apps/vscode/src/html.ts`): `default-src 'none'`; `img-src <cspSource> https: data: blob:`; `font-src <cspSource>`; `style-src <cspSource> 'unsafe-inline'`; `script-src 'nonce-<random>' <cspSource>`. `unsafe-inline` for styles is needed because the UI sets `style` attributes; scripts are nonce-only plus the extension's own files (code-split chunks load through `import()`, which a nonce does not cover). `localResourceRoots` is the extension's web asset directory.
- Desktop (`tauri.conf.json`): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; worker-src 'self' blob:; object-src 'none'; base-uri 'none'`. All network access goes through the Rust HTTP client, not the WebView.

**Parameter validation.** Every argument that arrives from the page is checked on the host side before it reaches the engine, a file path, or an HTTP URL (`packages/core/src/host/checks.ts`): positive safe-integer ids, 32-lowercase-hex upload secrets, one-segment file names (no separators, dot names, or control characters), `http(s)` URLs without query, fragment, or credentials, string lists, and rule bodies parsed field by field. A bad value is a `HostError` with status `422`. Bridge envelopes are validated too (`apps/vscode/src/rpc.ts`: `{kind: "insights-rpc", id: safe integer, method: string, params: array}`); `handleRpcRequest` (`packages/ui/src/lib/bridge.ts`) answers an unknown method with `404`, looking only at own properties of the handler map. Profile ids are matched against the pattern above in the host handlers and again in Rust.

**Token handling.**

- GitLab PATs are stored only in `SecretStorage` or the OS keychain. They are never written to profile files, the database, or logs, and are passed as call arguments. A failing keychain is reported as an error; the token is not written to disk as a fallback.
- The page may hold a token in `localStorage` (`insights_gitlab_token`) for drawer calls, as in the browser build; it is sent with each call as the last argument and takes precedence over the profile's token.
- The Remote admin session cookie is kept by the host: in memory in the VS Code extension host, in the Rust HTTP client's cookie jar on desktop (the plugin persists the jar to a `.cookies` file in the app cache directory, so a session can survive a restart for as long as the server's cookie lives). The page cannot set a `Cookie` header.
- Token values are used for the request only; the server and hosts do not log them.

**Rust command confinement (desktop).** The capability file (`capabilities/default.json`) grants the page only event listen/unlisten, `http:default` scoped to `https://*:*` and `http://*:*`, `opener:allow-open-url` scoped to `https://*` and `http://*` (links open in the system browser; no file or path opening), the update-prompt dialog, updater check/install, and restart. App commands are defined in `src-tauri/src/lib.rs` and each confines its own arguments:

- `sql_open` takes a profile id, not a path, so only `profiles/<id>/insights.db` can be opened (ids as above). Connections deny `ATTACH` (and so `VACUUM INTO`) through an authorizer and an attached-database limit of 0. Each database has one connection behind a `Mutex`.
- `rules_*` operate on one profile's `rules/` directory. Names are `file.yaml` or `.history/file.yaml` only; `..`, absolute paths, `\`, `:`, deeper nesting, and control characters are rejected before the filesystem is touched. Writes are temp file plus rename. Symlinked rule files are readable, but a save replaces the link with a regular file instead of writing through it.
- `secret_*` accept only `token.<profileId>` and `writeToken.<profileId>` keys.
- `profiles_*` and `profile_remove_data` act on `profiles.json` and `profiles/<id>` only.
- `save_text_file` opens the save dialog itself; the page supplies a suggested name and text, never a path.

The HTTP scope is deliberately wide because the GitLab and server URLs are user-defined at run time (`https://*:*` is needed for non-default ports). A script that runs in the WebView could therefore request any URL; the mitigations are that the WebView loads only bundled UI code, the CSP allows only `'self'` scripts, and the UI sanitizes GitLab HTML. The app README names this as the main attack surface.

**Remote servers.** Host-routed requests mean the server needs no CORS configuration for `tauri://` or `vscode-webview://` origins, and the server's CORS stays closed.

## 6. Packaging and release

- VS Code: `npm run build -w @insights-for-gitlab/vscode` (core, UI built for `--mode vscode`, esbuild bundle `dist/extension.cjs` with `vscode` and `node:sqlite` external), then `npm run package -w @insights-for-gitlab/vscode` stages the files and runs `vsce package --no-dependencies` into a universal `.vsix`. `engines.vscode` is `^1.101.0`. `extensionKind` is `["workspace", "ui"]` so the extension runs next to the workspace and the Git extension. Release: the shared tag `vYYYY.NN`, `.github/workflows/release.yml` attaches the `.vsix` to the draft release and publishes to the Visual Studio Marketplace and Open VSX when `VSCE_PAT` and `OVSX_PAT` exist and the run is not a dry run.
- Desktop: `npm run build -w @insights-for-gitlab/desktop` (typecheck and UI build), `cd apps/desktop && npm run tauri build` for installers of the current OS. Release: the shared tag `vYYYY.NN`, `.github/workflows/release.yml` builds `.msi`/`.exe`, `.dmg` for Apple silicon (aarch64) only, `.AppImage`/`.deb` into the same draft release. The package version is `YYYY.N.0`; the MSI version is `YY.N.0` because MSI caps the major version at 255 (`bundle.windows.wix.version`). `node scripts/version.mjs set|check` keeps every file in step. The updater is compiled in only with the `updater` cargo feature, which CI enables when `TAURI_SIGNING_PRIVATE_KEY` and `INSIGHTS_UPDATER_PUBKEY` exist; it also requires the repository variable `INSIGHTS_UPDATER_ENDPOINT`.

## 7. Failure behavior

- VS Code without `node:sqlite` (editors on an older Electron): the extension activates; opening a Local profile shows an error naming `node:sqlite`, the status bar shows `Insights · Unavailable`, and Remote profiles keep working.
- Desktop keychain unavailable (for example no Secret Service on headless Linux): reported to the UI as an error.
- Disposing a Local session lets a running sync stop after its current page and waits up to 10 s before closing the database; a run started by the engine's own scheduler cannot be aborted and is waited for.

## 8. Verification and gaps

Run each suite with the commands in `TSD_Testing.md`. Covered: driver conformance (including `TauriSqlDriver` against a `node:sqlite` stand-in for `invoke`), rule store, profiles, host handlers, boot wiring, lock behavior with simulated windows, RPC envelope checks, Rust unit tests, and `cargo check`/`clippy` in Docker.

The VS Code extension also has an integration test that installs the packaged `.vsix` into a real VS Code (`npm run test:integration -w @insights-for-gitlab/vscode`; it needs a display, for example `xvfb-run`, and is not part of `npm test`).

Not verified in CI: the desktop app as an installed product (IPC argument naming against the real `invoke`, keychain on each OS, plugin-http cookie behavior against a real server, tray and close-to-tray on macOS and Windows, Mermaid under the desktop CSP, installers for Windows and macOS, the updater flow, and timers in a hidden window on every OS).
