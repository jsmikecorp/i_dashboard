FROM python:3.12-slim

ENV TZ=Asia/Seoul \
    PYTHONUNBUFFERED=1 \
    PORT=8080

RUN apt-get update && apt-get install -y --no-install-recommends tzdata openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY config.json sync_data.py server.py ./
COPY data ./data
COPY docs ./docs

EXPOSE 8080
CMD ["python3", "server.py"]
