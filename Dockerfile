FROM node:26-slim

WORKDIR /app
ENV HOST=0.0.0.0 \
    CRUMB_DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
RUN find /app -type f \( -name '*.test.*' -o -name '*.spec.*' \) -delete

COPY src ./src
COPY migrations ./migrations
COPY data ./data
COPY deploy/backup.ts deploy/restore.ts deploy/backup_manifest.ts ./deploy/

RUN install -d -m 0700 -o node -g node /data
USER node

EXPOSE 8484
VOLUME /data

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8484/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# Clear the base image entrypoint so Node receives SIGTERM directly.
ENTRYPOINT []
CMD ["node", "src/server/main.ts"]
