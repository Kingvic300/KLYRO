# Build from the repo root: docker build -f frontend/Dockerfile --build-arg VITE_KLYRO_API=... .
FROM node:24-bookworm-slim AS build
ARG VITE_KLYRO_API
ENV VITE_KLYRO_API=$VITE_KLYRO_API
# Shown in the terms and the privacy policy. Left out of the page when empty.
ARG VITE_COMPANY_ADDRESS=
ARG VITE_CONTACT_EMAIL=
ENV VITE_COMPANY_ADDRESS=$VITE_COMPANY_ADDRESS VITE_CONTACT_EMAIL=$VITE_CONTACT_EMAIL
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
# The servers run this image read-only, so nginx cannot fill a template when it starts: the API origin is written into the
# config here, at build time.
ARG KLYRO_API_ORIGIN=https://api.klyro.usestakesync.xyz
COPY frontend/nginx.conf /tmp/nginx.conf.template
USER root
RUN sed "s|\${KLYRO_API_ORIGIN}|${KLYRO_API_ORIGIN}|g" /tmp/nginx.conf.template > /etc/nginx/conf.d/default.conf && rm /tmp/nginx.conf.template
USER 101
EXPOSE 8080
