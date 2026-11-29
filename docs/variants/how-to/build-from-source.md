# How to build from source

For: developers and admins who want to build Pulse themselves, for example to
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
docker build -t gitlab-pulse:node .
```

This is the default `Dockerfile`: a multi-stage build on `node:22-alpine`. The
older Python image is built with `docker build -f Dockerfile.python -t
gitlab-pulse:python .`.

## VS Code extension

```bash
npm ci
npm run build -w @gitlab-pulse/vscode      # core, web page, bundle, assets
npm run package -w @gitlab-pulse/vscode    # writes apps/vscode/gitlab-pulse-<version>.vsix
code --install-extension apps/vscode/gitlab-pulse-0.1.0.vsix
```

The version in the file name comes from `apps/vscode/package.json`. Replace
`0.1.0` if it differs.

To test the extension in a real VS Code, run `npm run test:integration -w
@gitlab-pulse/vscode`. It downloads VS Code, installs the `.vsix` into a
temporary profile, and runs the tests. On a machine without a screen, start it
with `xvfb-run -a`, as the CI job does.

Releases: pushing a tag `vscode-v<version>` (matching the version in
`apps/vscode/package.json`) makes CI build the `.vsix`, attach it to the GitHub
release, and publish it to the Marketplace and Open VSX if the publishing
secrets exist.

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
npm run build -w @gitlab-pulse/desktop     # type check and build the web part
cd apps/desktop
npm run tauri dev                          # run the app in development mode
npm run tauri build                        # build installers for this system
```

`dev` and `build` first copy the template rules from `app/config/rules/` into
`apps/desktop/src-tauri/resources/rules/`.

`tauri build` builds installers for the system you run it on only. The
release pipeline `.github/workflows/release-desktop.yml` builds all three
systems. It starts when you push a tag `desktop-v<version>` that matches the
version in `apps/desktop/package.json` and `tauri.conf.json`. It creates a draft
release with these files:

- Windows: an NSIS `.exe` and an `.msi`.
- macOS: a universal `.dmg`.
- Linux: an `.AppImage` and a `.deb`.

In-app updates are built only when the signing secrets and the repository
variable `PULSE_UPDATER_ENDPOINT` exist. Without them, the installers contain
no updater.

To run the desktop end-to-end test on Linux in Docker:

```bash
apps/desktop/e2e/run-in-docker.sh
```

## Tests for the contract between server and clients

```bash
uv sync
npm run test:contract
```

This builds core and the server and runs one test suite against both the
Python server and the Node server. It needs `uv` and the Python environment. It
is not part of `npm test`. It is for people who change the server API.
