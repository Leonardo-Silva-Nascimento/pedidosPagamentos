FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/simulator/package.json apps/simulator/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY apps apps
RUN npm run build

FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev --workspace @app/api --no-audit --no-fund

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production WEB_DIST_DIR=/app/apps/web/dist
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/
COPY apps/api/migrations apps/api/migrations
COPY apps/simulator/package.json apps/simulator/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/simulator/dist apps/simulator/dist
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
# Sem npm como PID 1: o Node recebe SIGTERM e encerra com calma.
CMD ["node", "apps/api/dist/server.js"]
