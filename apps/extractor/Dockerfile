FROM mirror.gcr.io/library/node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    ca-certificates \
    fonts-liberation \
    dumb-init \
    python3 \
    python3-venv \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/ocr-venv \
    && /opt/ocr-venv/bin/pip install --no-cache-dir rapidocr-onnxruntime==1.4.4 pillow==11.1.0 numpy==2.2.3

ENV NODE_ENV=production \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    OCR_PYTHON_PATH=/opt/ocr-venv/bin/python

WORKDIR /app

COPY dist/apps/extractor/package.json dist/apps/extractor/package-lock.json ./
RUN npm ci --omit=dev

COPY dist/apps/extractor/ ./
COPY apps/extractor/src/assets/ ./assets/

USER node

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "main.js"]
