# JARVIS v11 FastAPI Backend & ARQ Worker Image
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Install PostgreSQL 17 client tools (pg_dump / pg_restore) & zstd for B2 backups
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    libatomic1 \
    zstd \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && . /etc/os-release \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml ./
COPY requirements-composio.txt ./
ARG INSTALL_COMPOSIO=false
ARG INSTALL_PLAYWRIGHT=false
RUN pip install --upgrade pip && pip install . \
    && if [ "$INSTALL_COMPOSIO" = "true" ]; then pip install -r requirements-composio.txt && pip check; fi \
    && if [ "$INSTALL_PLAYWRIGHT" = "true" ]; then \
         pip install ".[browser]" && playwright install --with-deps chromium && \
         if [ "$(dpkg --print-architecture)" = "amd64" ]; then playwright install chrome; fi && \
         apt-get update && apt-get install -y --no-install-recommends ffmpeg pulseaudio pulseaudio-utils libasound2-plugins && \
         rm -rf /var/lib/apt/lists/*; \
       fi

COPY alembic.ini ./
COPY alembic ./alembic
COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "127.0.0.1,10.0.0.0/8,172.16.0.0/12"]
