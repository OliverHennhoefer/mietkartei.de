# Self-hosting image: the app with one SQLite file as database.
# Build from the repository root, because the app uses the shared brand assets, security.txt and
# the documentation the chat assistant answers from:
#   docker build -f app/Dockerfile -t mietkartei .

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /src/app
COPY app/package.json app/package-lock.json ./
# better-sqlite3 ships prebuilt binaries, but some npm versions still try to compile it with
# node-gyp, which the slim image cannot. No other install script is needed for the node build.
RUN npm ci --ignore-scripts
COPY assets/brand /src/assets/brand
# Served at /.well-known/security.txt.
COPY website/.well-known/security.txt /src/website/.well-known/security.txt
# What the chat assistant answers from (src/lib/server/assistant/knowledge.ts) and the changelog
# shown under Einstellungen → Updates (src/lib/server/updates.ts).
COPY CHANGELOG.md /src/CHANGELOG.md
COPY docs/index.md docs/selbst-hosten.md /src/docs/
COPY docs/anleitungen /src/docs/anleitungen
COPY website/ratgeber /src/website/ratgeber
COPY app ./
ARG APP_REVISION
RUN DEPLOY_TARGET=node npm run build && npm prune --omit=dev

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ENV NODE_ENV=production \
	PORT=3000 \
	DATABASE_PATH=/data/mietkartei.db \
	DATA_DIR=/data/documents
WORKDIR /app
COPY --from=build /src/app/package.json /src/app/server.js ./
COPY --from=build /src/app/node_modules ./node_modules
COPY --from=build /src/app/build ./build
COPY --from=build /src/app/drizzle ./drizzle
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
	CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
