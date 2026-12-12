# syntax=docker/dockerfile:1
# Build once on the build machine's own architecture: the output is plain JavaScript
# (no native modules), so the arm64 image does not rebuild under emulation.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/widget/package.json apps/widget/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @chathound/api build \
 && pnpm --filter @chathound/web build \
 && pnpm --filter @chathound/widget build \
 && pnpm --filter @chathound/api deploy --prod /out

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    WEB_DIR=/app/public \
    WIDGET_DIR=/app/public/widget \
    FILES_DIR=/data/files \
    TRUST_PROXY=loopback,uniquelocal
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/web/dist ./public
COPY --from=build /app/apps/widget/dist ./public/widget
RUN mkdir -p /data/files && chown -R node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:${PORT:-3000}/readyz || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
