FROM python:3.13-alpine
ARG MODE=ok
ARG VERSION=v1
ENV MODE=$MODE VERSION=$VERSION PYTHONUNBUFFERED=1
LABEL org.opencontainers.image.revision=$VERSION
COPY app.py /app.py
ENTRYPOINT ["python", "/app.py"]
