FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
 && npx playwright-core install --with-deps chromium-headless-shell \
 && rm -rf /var/lib/apt/lists/*
COPY server ./server
COPY public ./public
EXPOSE 3000
CMD ["node", "--max-old-space-size=160", "server/index.js"]
