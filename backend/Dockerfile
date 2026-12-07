# Build from the repo root: docker build -f backend/Dockerfile .
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY admin/package.json admin/
RUN npm ci --workspace sdk --workspace backend --include-workspace-root --no-audit --no-fund
COPY sdk sdk
COPY backend backend
RUN node backend/scripts/docker-build.mjs

FROM gcr.io/distroless/nodejs24-debian12:nonroot
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
COPY --from=build /app/backend/dist/server.mjs ./server.mjs
EXPOSE 8787
CMD ["server.mjs"]
