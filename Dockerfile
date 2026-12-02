# Server image: apps/server + the built UI (packages/ui).
# Build: docker build -t insights-for-gitlab:node .

# Stage 1: install every workspace's dependencies. Only manifests are copied
# here so the layer is reused until a dependency changes.
FROM node:22-alpine AS deps

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contract/package.json packages/contract/
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY apps/server/package.json apps/server/
COPY apps/vscode/package.json apps/vscode/
RUN npm ci \
    --workspace @insights-for-gitlab/core \
    --workspace @insights-for-gitlab/ui \
    --workspace @insights-for-gitlab/server

# Stage 2: build core, the UI and the server
FROM deps AS build

COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/ui packages/ui
COPY apps/server apps/server
RUN npm run build -w @insights-for-gitlab/core \
    && npm run build -w @insights-for-gitlab/ui \
    && npm run build -w @insights-for-gitlab/server

# Stage 3: production dependencies of the server only
FROM node:22-alpine AS prod-deps

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contract/package.json packages/contract/
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY apps/server/package.json apps/server/
COPY apps/vscode/package.json apps/vscode/
RUN npm ci --omit=dev --workspace @insights-for-gitlab/server

# Stage 4: runtime
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8501 \
    DATA_DIR=/app/data \
    INSIGHTS_UI_DIST=/app/packages/ui/dist \
    INSIGHTS_RULES_TEMPLATE=/app/packages/core/templates/rules

WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/packages/core/package.json packages/core/package.json
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/server/package.json apps/server/package.json
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/packages/ui/dist packages/ui/dist
COPY packages/core/templates/rules packages/core/templates/rules

RUN mkdir -p /app/data && chown node:node /app/data
USER node

EXPOSE 8501

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "--disable-warning=ExperimentalWarning", "apps/server/dist/index.js"]
