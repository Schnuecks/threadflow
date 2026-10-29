# syntax=docker/dockerfile:1

# Web client: bundled with Vite
FROM node:26-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.json vite.config.ts ./
COPY web web
COPY src src
RUN npm run build

# Server: runs the TypeScript sources directly, without dependencies
FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src src
COPY --from=build /src/dist/web dist/web
# Only node is needed at runtime: npm (and its bundled packages, which scanners report) goes
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn* \
 && mkdir -p /data && chown node:node /data
# History of the mesh (SQLite); without a volume it is lost when the container is replaced
VOLUME /data
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/server/main.ts"]
