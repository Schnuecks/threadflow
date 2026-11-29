# syntax=docker/dockerfile:1

# Web client: bundled with Vite on the build host (static output is platform-independent)
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.json vite.config.ts ./
COPY web web
COPY src src
RUN npm run build

# Target-architecture node binary (kept separate from build so Vite runs natively)
FROM node:26-alpine AS node

# Server: runs the TypeScript sources directly, without dependencies
# Only the node binary is taken over: npm, corepack and yarn stay out (scanners report their bundled packages)
FROM alpine:3.24
RUN apk upgrade --no-cache \
 && apk add --no-cache libstdc++ libatomic \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /sbin/nologin -D node \
 && mkdir -p /data && chown node:node /data
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY package.json ./
COPY src src
COPY --from=build /src/dist/web dist/web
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
