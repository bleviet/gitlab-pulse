# How to build from source

For: developers and admins who want to build Insights themselves, for example to
get the VS Code `.vsix` file, to test the desktop app, or to build the Docker
image.

This solves: building each variant from this repository.

## Common setup

You need Node.js 22 (the repository file `.nvmrc` says `22`; the packages need
at least 22.5) and npm. From the repository root:

```bash
npm ci
```

Useful checks for the whole workspace:

```bash
npm run typecheck
npm test
npm run build
```

`npm run build` builds every package that has a build script. For the desktop
app it builds only the web part. It does not need Rust.

## Web server

Run it from source, without Docker:

```bash
npm run start:server     # builds core and the server, then starts apps/server
npm run dev:server       # the same, with automatic rebuild and restart
```

The server needs the built web page. Build it once with `npm run build:ui`.
It listens on `127.0.0.1:8501` unless you set `HOST` and `PORT`. Settings come
from the environment or a `.env` file in the current folder. See
[Configuration](../reference/configuration.md).

To work on the web page with hot reload, start the server and then run:

```bash
npm run dev:ui
```

The dev server opens on port 5173 and passes `/api` requests to
`http://127.0.0.1:8501`.

## Docker image

```bash
docker build -t insights-for-gitlab:node .
```

This is the `Dockerfile`: a multi-stage build on `node:22-alpine`.

## VS Code extension

```bash
npm ci
npm run build -w @insights-for-gitlab/vscode      # core, web page, bundle, assets
npm run package -w @insights-for-gitlab/vscode    # writes apps/vscode/insights-for-gitlab-<version>.vsix
code --install-extension apps/vscode/insights-for-gitlab-2026.1.0.vsix
```

The version in the file name comes from `apps/vscode/package.json`. Replace
`2026.1.0` if it differs.

To test the extension in a real VS Code, run `npm run test:integration -w
@insights-for-gitlab/vscode`. It downloads VS Code, installs the `.vsix` into a
temporary profile, and runs the tests. On a machine without a screen, start it
with `xvfb-run -a`, as the CI job does.

Releases are described in [Releases](#releases) below: one tag releases the
`.vsix` and the desktop installers together.

## Desktop app

The desktop app is built with Tauri v2. You need Rust (install it with
`rustup`) and the web view libraries of your system.

**Linux** (Debian or Ubuntu package names):

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev patchelf
```

This is the list the release pipeline installs. The desktop README also lists
`pkg-config`. Install it too if the build cannot find a library.

**macOS:** the Xcode command line tools.

**Windows:** the Microsoft C++ build tools (MSVC) and WebView2.

Then, from the repository root:

```bash
npm ci
npm run build -w @insights-for-gitlab/desktop     # type check and build the web part
cd apps/desktop
npm run tauri dev                          # run the app in development mode
npm run tauri build                        # build installers for this system
```

`dev` and `build` first copy the template rules from `packages/core/templates/rules/` into
`apps/desktop/src-tauri/resources/rules/`.

`tauri build` builds installers for the system you run it on only. The
release pipeline builds all three systems (see [Releases](#releases)).

To run the desktop end-to-end test on Linux in Docker:

```bash
apps/desktop/e2e/run-in-docker.sh
```

## Releases

All variants share one version. A release tag has the form `vYYYY.NN`, for
example `v2026.01`; `NN` has two digits and starts at `01` each year. The
version in the package files is `YYYY.N.0`, so `v2026.01` is `2026.1.0` and
`v2026.12` is `2026.12.0`. We use a year-based scheme because the variants
(server, VS Code extension, desktop app) are released together and the date
tells users how old an installation is. The Windows MSI format limits its major
version to 255, so the MSI gets `YY.N.0` instead (`26.1.0` for `v2026.01`,
set in `bundle.windows.wix.version` in `tauri.conf.json`). The MSI file name and
every other file keep the full version.

To prepare a release:

```bash
node scripts/version.mjs set 2026.02     # updates every package.json, the lock files,
                                         # tauri.conf.json, Cargo.toml, ...
$EDITOR docs/releases/v2026.02.md        # release notes: New, Faster, Fixed
git add docs/releases/v2026.02.md
git commit -am "chore: release v2026.02"
git tag v2026.02
git push origin v2026.02
```

`node scripts/version.mjs check v2026.02` verifies that the tag and all files
agree; CI runs it first and fails on a mismatch.

Pushing the tag starts `.github/workflows/release.yml`. It checks the version,
runs the type check and the tests, creates one draft GitHub release named after
the tag with `docs/releases/<tag>.md` as its notes (the run fails when that
file is missing), and attaches:

- Windows: an NSIS `.exe` and an `.msi`.
- macOS: a `.dmg` for Apple silicon (M1 or later). There is no Intel build.
- Linux: an `.AppImage` and a `.deb`.
- The `.vsix` of the VS Code extension.

The server has no release asset; build the Docker image from the tag. The
extension is published to the Visual Studio Marketplace and Open VSX only when
the `VSCE_PAT` and `OVSX_PAT` secrets exist. In-app updates are built only when
the signing secrets and the repository variable `INSIGHTS_UPDATER_ENDPOINT` exist;
without them the installers contain no updater.

To try the pipeline without releasing, run the workflow manually from the
Actions tab (or `gh workflow run release.yml -f tag=v2026.01 -f dry_run=true`).
A dry run builds everything and keeps the files as workflow artifacts. It
creates no release and publishes nothing.

## Tests for the contract between server and clients

```bash
npm run test:contract
```

This builds core and the server and runs the contract test suite against the
Node server and a mock GitLab. It is not part of `npm test`. It is for people who change the server API.
