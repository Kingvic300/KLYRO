# Build from the repo root: docker build -f frontend/Dockerfile --build-arg VITE_KLYRO_API=... .
FROM node:24-bookworm-slim AS build
ARG VITE_KLYRO_API
ENV VITE_KLYRO_API=$VITE_KLYRO_API
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdk/package.json sdk/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY admin/package.json admin/
RUN npm ci --workspace sdk --workspace frontend --include-workspace-root --no-audit --no-fund
COPY sdk sdk
COPY frontend frontend
RUN npm run build -w sdk && npm run build -w frontend

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY --from=build /app/frontend/dist /usr/share/nginx/html
# The image fills KLYRO_API_ORIGIN into this when it starts (nginx's own template step).
ENV KLYRO_API_ORIGIN=https://api.klyro.usestakesync.xyz
COPY frontend/nginx.conf /etc/nginx/templates/default.conf.template
EXPOSE 8080
