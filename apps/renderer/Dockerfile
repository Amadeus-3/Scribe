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
RUN pnpm --filter @scribe/renderer exec playwright install chromium

COPY packages/core packages/core
COPY packages/templates packages/templates
COPY apps/renderer apps/renderer

RUN pnpm --filter @scribe/core db:generate

RUN groupadd --system --gid 1001 scribe && useradd --system --uid 1001 --gid scribe scribe
RUN mkdir -p /cache/fonts /tmp/scribe-render && chown -R scribe:scribe /cache /tmp/scribe-render
USER scribe

ENV NODE_ENV=production
ENV RENDERER_PORT=3200
ENV SCRIBE_FONT_CACHE_DIR=/cache/fonts

EXPOSE 3200
CMD ["pnpm", "--filter", "@scribe/renderer", "start"]
