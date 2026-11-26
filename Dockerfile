# syntax=docker/dockerfile:1
# EDDVA ERP backend (NestJS 11 + Prisma 6). Built in CI, never on the server (WP7).
#
#   docker build -t eddva/erp:local .                              the API image (last stage)
#   docker build --target migrate -t eddva/erp-migrate:local .     the migration image: runs "prisma migrate deploy"
#
# Debian (glibc), not Alpine: Puppeteer needs Chromium, and bcrypt ships glibc prebuilds.

# ── dependencies for production only ──────────────────────────────────────────
FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# --ignore-scripts: no husky/prepare, no Chromium download (the runtime image installs Chromium from apt).
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ── build: all dependencies, Prisma client, TypeScript ────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
# The repository commits tsconfig*.tsbuildinfo and tsconfig.json has "incremental": true. With a stale tsbuildinfo, tsc
# believes the output is up to date and emits only PART of dist. None of them is copied into this image, and this
# removes any that arrive anyway, so the build is always complete.
RUN rm -f tsconfig*.tsbuildinfo && npm run build && test -f dist/main.js

# ── migrate: has the Prisma CLI. Run as a separate deploy step; never at boot ─
FROM build AS migrate
CMD ["npx", "prisma", "migrate", "deploy"]

# ── runtime: small, non-root ──────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
# Chromium for Puppeteer (PDF generation), fonts so PDFs render Indic scripts, tini as PID 1.
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium openssl ca-certificates fonts-noto-core fonts-noto-unhinted fonts-liberation tini \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3000 \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY prisma ./prisma
# Uploads: several modules still write to local disk. Mount a volume on /app/uploads to keep them across container
# replacements (a known gap against the "no local disk" rule; see deploy/README.md).
RUN mkdir -p uploads && chown -R node:node /app
USER node
EXPOSE 3000
# The ERP has no /health route yet (backlog item in eddva-contracts docs/development-plan.md). GET / is unguarded and cheap.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
