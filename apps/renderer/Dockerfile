# Network-isolated headless Chromium + ffmpeg media renderer (Plan §4, §13.2, §15)
FROM node:22-bookworm-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    fonts-liberation \
    fonts-noto-core \
    fonts-noto-color-emoji \
    fonts-noto-cjk \
    fonts-dejavu \
    && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/templates/package.json packages/templates/
COPY apps/renderer/package.json apps/renderer/

RUN pnpm install --frozen-lockfile --filter @scribe/renderer...
# Outside /root, so the unprivileged runtime user can read it.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN pnpm --filter @scribe/renderer exec playwright-core install --with-deps chromium

# Owned by the runtime user: file modes come from the build machine, and a
# source file that is private there would be unreadable here.
RUN groupadd --system --gid 1001 scribe && useradd --system --create-home --uid 1001 --gid scribe scribe
COPY --chown=scribe:scribe packages/core packages/core
COPY --chown=scribe:scribe packages/templates packages/templates
COPY --chown=scribe:scribe apps/renderer apps/renderer

RUN pnpm --filter @scribe/core db:generate

RUN mkdir -p /cache/fonts /media && chown -R scribe:scribe /cache /media
USER scribe

ENV NODE_ENV=production
ENV RENDERER_PORT=3200
ENV SCRIBE_FONT_CACHE_DIR=/cache/fonts

EXPOSE 3200
# Not through pnpm: corepack would try to download it at startup.
WORKDIR /app/apps/renderer
CMD ["node_modules/.bin/tsx", "src/server.ts"]
