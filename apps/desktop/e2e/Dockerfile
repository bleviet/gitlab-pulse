# Image for the desktop end-to-end test: the Tauri Linux build driven through
# tauri-driver + WebKitWebDriver on a virtual display, with a real Secret Service
# (gnome-keyring) for the OS keychain. See ../README.md ("End-to-end test").
FROM rust:1-bookworm

ARG NODE_VERSION=22.23.5
ARG TAURI_DRIVER_VERSION=2.2.0

RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
      libssl-dev libdbus-1-dev pkg-config \
      webkit2gtk-driver xvfb xauth \
      dbus dbus-x11 gnome-keyring libsecret-tools \
      rsync xz-utils curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1

RUN cargo install tauri-driver --locked --version "${TAURI_DRIVER_VERSION}"

# Screenshots of a failing step (the WebKit driver cannot take them).
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /work
