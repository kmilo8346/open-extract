FROM mirror.gcr.io/library/node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    ca-certificates \
    fonts-liberation \
    dumb-init \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

COPY dist/apps/extractor/package.json dist/apps/extractor/package-lock.json ./
RUN npm ci --omit=dev

COPY dist/apps/extractor/ ./

USER node

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "main.js"]
