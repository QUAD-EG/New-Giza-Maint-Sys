# Production image for the Halaqa Tracker server. Zero npm dependencies, so there is no npm install step.
# Build: docker build -t halaqa-tracker .
# Run:   docker run -p 3000:3000 -e SESSION_SECRET=<32+ chars> -v halaqa-data:/app/data halaqa-tracker
FROM node:22.23.5-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/app.db \
    BACKUP_DIR=/app/backups \
    TZ_NAME=Africa/Cairo

WORKDIR /app

COPY package.json ./
COPY server ./server
COPY scripts ./scripts
COPY public ./public

RUN mkdir -p /app/data /app/backups && chown -R node:node /app/data /app/backups

USER node

EXPOSE 3000
VOLUME ["/app/data", "/app/backups"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# SESSION_SECRET has no default and must be passed at run time (never baked into the image).
CMD ["node", "server/index.js"]
