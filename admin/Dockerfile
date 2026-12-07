# Build from the repo root: docker build -f admin/Dockerfile --build-arg VITE_KLYRO_API=... .
FROM node:24-bookworm-slim AS build
ARG VITE_KLYRO_API
ENV VITE_KLYRO_API=$VITE_KLYRO_API
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY admin/package.json admin/
RUN npm ci --workspace sdk --workspace admin --include-workspace-root --no-audit --no-fund
COPY sdk sdk
COPY admin admin
RUN npm run build -w admin

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY --from=build /app/admin/dist /usr/share/nginx/html
COPY admin/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
