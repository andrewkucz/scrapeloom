# syntax=docker/dockerfile:1
# Production image for Scrape Weaver: the Hono server, the built frontend, and
# headless Chromium for network capture. Build from the repository root, since
# the app uses @scrapeloom/core, definitions, sites and client from packages/:
#   docker build -f apps/scrape-weaver/Dockerfile -t scrape-weaver .

# Keep VP_VERSION in step with `vite-plus` in pnpm-workspace.yaml's catalog.
ARG VP_VERSION=1.7.0
ARG NODE_VERSION=24

# ---- build: install, build core + definitions + the app, then prune ----------
FROM ghcr.io/voidzero-dev/vite-plus:${VP_VERSION} AS build
ENV CI=true
WORKDIR /repo

# Manifests first, so the install layer is reused until dependencies change.
# Every workspace manifest is copied so the frozen lockfile matches.
COPY --chown=vp:vp package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=vp:vp apps/scrape-weaver/package.json apps/scrape-weaver/
COPY --chown=vp:vp apps/website/package.json apps/website/
COPY --chown=vp:vp packages/bridge/package.json packages/bridge/
COPY --chown=vp:vp packages/cli/package.json packages/cli/
COPY --chown=vp:vp packages/client/package.json packages/client/
COPY --chown=vp:vp packages/core/package.json packages/core/
COPY --chown=vp:vp packages/definitions/package.json packages/definitions/
COPY --chown=vp:vp packages/sites/package.json packages/sites/
# Only Scrape Weaver and the workspace packages it depends on.
RUN vp install --frozen-lockfile --ignore-scripts --filter "scrape-weaver..."

COPY --chown=vp:vp . .
# Builds the workspace packages (the server imports their dist/), then type
# checks and bundles the frontend.
RUN vp run scrape-weaver#build
# A self-contained production node_modules, with the built workspace packages
# copied in rather than symlinked into the workspace.
RUN pnpm --filter scrape-weaver deploy --prod --ignore-scripts /tmp/deploy

# ---- runtime -------------------------------------------------------------------
# Debian, not Alpine: Playwright's Chromium needs glibc.
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app

COPY --from=build --chown=node:node /tmp/deploy/node_modules ./node_modules
# Chromium's headless shell plus its system libraries and fonts, pinned to the
# installed Playwright version. tini reaps the browser's child processes.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /tmp/deploy/package.json ./
COPY --from=build --chown=node:node /tmp/deploy/server ./server
COPY --from=build --chown=node:node /tmp/deploy/dist ./dist
# The definition reference, which AI generation gives the model.
COPY --from=build --chown=node:node /repo/docs/definitions.md ./docs/definitions.md

# The SQLite database (accounts, sessions, saved scrapers, check history, and
# sealed site logins, sessions and OAuth tokens). Mount a volume here so it
# survives redeploys.
RUN mkdir -p data && chown node:node data
VOLUME /app/data

USER node
EXPOSE 3000
# Any non-5xx response from the landing page means the server is up.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
# Node runs the TypeScript server directly (type stripping), so the server has
# no build step.
CMD ["node", "server/index.ts"]
