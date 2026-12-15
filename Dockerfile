# FOOTING container image.
#
# Two targets:
#   build   - full source + dev dependencies; used for seeding and tests
#   runtime - production dependencies only; serves the HTTP app
#
# node:24 is required for the built-in node:sqlite (DatabaseSync).
# The app never needs a host port: Caddy reaches it over web_gateway.

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    FOOTING_DB_PATH=/var/lib/footing/footing.sqlite
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY config ./config
# The SQLite directory is a bind mount at run time; create it owned by the
# unprivileged node user (uid 1000, same as the host operator) so the
# watcher can write WAL files and the operator can back the file up.
RUN mkdir -p /var/lib/footing && chown node:node /var/lib/footing
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
