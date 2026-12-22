# syntax=docker/dockerfile:1
FROM node:24-alpine

ENV NODE_ENV=production \
    MIGRATIONS_DIR=/app/database/migrations

WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend/src ./src
COPY database/migrations ./database/migrations

# Run as the unprivileged "node" user that ships with the official image.
USER node

EXPOSE 4000

# Liveness only: a database or broker outage must not trigger restart loops.
# Use /api/health/ready for load-balancer readiness checks.
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-4000}/api/health/live >/dev/null || exit 1

# exec form: node is PID 1 and receives SIGTERM for graceful shutdown.
CMD ["node", "src/index.js"]
