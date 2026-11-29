# Headless VS Code for the extension integration tests: Node, Xvfb (with ImageMagick and
# xdotool for the optional screenshots), and the shared libraries the Electron build of VS Code links against.
FROM node:22-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        xvfb xauth dbus-x11 ca-certificates unzip imagemagick xdotool \
        libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgbm1 \
        libgtk-3-0 libasound2 libxkbfile1 libxkbcommon0 libsecret-1-0 libx11-xcb1 \
        libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxss1 libxtst6 libpango-1.0-0 \
        libcairo2 libglib2.0-0 libxshmfence1 \
    && rm -rf /var/lib/apt/lists/*

# World-writable so the named cache volume is usable by whatever uid the run uses.
RUN mkdir -p /vscode-cache && chmod 777 /vscode-cache
