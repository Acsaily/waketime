# Build from the repository root: docker build -f receiver/Dockerfile .
FROM node:22-bookworm-slim
WORKDIR /app/receiver
COPY receiver/package.json receiver/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
# Root package.json declares ESM for shared TypeScript; no root dependencies are installed.
COPY package.json /app/package.json
# Shared schema-4 validation/export stays in the same source tree.
COPY src/application /app/src/application
COPY src/modules /app/src/modules
COPY receiver/server.ts receiver/repository.ts receiver/main.ts ./
COPY receiver/public ./public
RUN mkdir /data && chown node:node /data
USER node
ENV WAKETIME_HOST=0.0.0.0 WAKETIME_PORT=8443 WAKETIME_DB=/data/receiver.sqlite
EXPOSE 8443
CMD ["npm", "start"]
