FROM python:3.13-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080 \
    DATABASE_PATH=/data/rapport.sqlite

RUN addgroup -g 10001 -S app && adduser -u 10001 -S -G app app

WORKDIR /app

COPY --chown=app:app index.html styles.css app.js manifest.json sw.js server.py ./
COPY --chown=app:app icons ./icons

RUN mkdir -p /data && chown app:app /data

USER app

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=2)"

CMD ["python", "server.py"]
