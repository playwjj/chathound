# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/widget/package.json apps/widget/
RUN pnpm install --no-frozen-lockfile
COPY . .
RUN pnpm --filter @chathound/api build \
 && pnpm --filter @chathound/web build \
 && pnpm --filter @chathound/widget build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/api/package.json ./
COPY --from=build /app/apps/web/dist ./public
COPY --from=build /app/apps/widget/dist ./public/widget
EXPOSE 3000
CMD ["node", "dist/main.js"]
