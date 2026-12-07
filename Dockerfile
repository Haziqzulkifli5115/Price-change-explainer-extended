# syntax=docker/dockerfile:1
# Production image: build with `nuxt build`, run the self-contained Nitro server as a non-root user.
# Node.js 24 (LTS), the version the app is built and tested with (package.json "engines").

ARG NODE_VERSION=24

# ---- 1. dependencies (cached while package*.json are unchanged) ----
FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Scripts are skipped here because `nuxt prepare` needs the source; the build stage runs it.
RUN npm ci --ignore-scripts

# ---- 2. build ----
FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /app
ENV NUXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx nuxt prepare && npm run build

# ---- 3. runtime: only the build output, the SQL migrations and the prompt files ----
FROM node:${NODE_VERSION}-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NUXT_TELEMETRY_DISABLED=1 \
    HOST=0.0.0.0 \
    PORT=3000
# .output is self-contained: Nitro bundles the server code and copies the
# node_modules it needs (pg, drizzle-orm), so no npm install is needed here.
COPY --from=build --chown=node:node /app/.output ./.output
COPY --from=build --chown=node:node /app/server/db/migrations ./server/db/migrations
# The versioned AI prompt files (read at run time; the version is logged with every AI call), and
# the folder for the AI run log (logs/ai-calls.jsonl; docker-compose.yml mounts it from the host).
COPY --from=build --chown=node:node /app/prompts ./prompts
RUN mkdir -p /app/logs && chown node:node /app/logs
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Exec form so node receives SIGTERM directly; Nitro then shuts down gracefully.
CMD ["node", ".output/server/index.mjs"]
