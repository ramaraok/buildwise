# BuildWise web app. Multi-stage build producing a small Next.js standalone image.
# Used by docker-compose.yml; also deployable on its own (set the env vars from .env.example).

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- deps: install all packages (dev deps are needed to build) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts

# ---- builder: generate the Prisma client and build Next.js ----
FROM ${NODE_IMAGE} AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# Placeholder so modules that read DATABASE_URL load during the build; nothing connects.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

# ---- migrate-tools: the Prisma CLI with its schema engine, migrations and config ----
# Install scripts run here (at build time) to download the schema engine binary,
# so the running container needs no internet access.
FROM ${NODE_IMAGE} AS migrate-tools
WORKDIR /opt/migrate
RUN echo '{"name":"buildwise-migrate","private":true}' > package.json \
 && npm install --no-audit --no-fund --omit=dev prisma@7.6.0 dotenv@17.3.1 \
 && npm cache clean --force
COPY prisma ./prisma
COPY prisma.config.ts ./

# ---- app: production image. Runs pending database migrations on start, then the server. ----
FROM ${NODE_IMAGE} AS app
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MIGRATE_ON_START=true
RUN groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nextjs
COPY --from=migrate-tools --chown=nextjs:nodejs /opt/migrate /opt/migrate
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/auth/providers').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["server"]

# ---- migrate: same image, only applies migrations (for a Kubernetes Job or init container) ----
FROM app AS migrate
CMD ["migrate"]

# ---- runner: the default target (what `docker build .` and most CI/CD platforms build) ----
FROM app AS runner
