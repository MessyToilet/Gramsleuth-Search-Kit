FROM python:3.13-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN groupadd --system crawler \
    && useradd --system --gid crawler --home-dir /nonexistent --shell /usr/sbin/nologin crawler

COPY bot/requirments.txt /tmp/requirments.txt
RUN python -m pip install --no-cache-dir -r /tmp/requirments.txt

COPY bot/scraper ./bot/scraper
COPY bot/crawler ./bot/crawler

RUN mkdir -p /var/lib/gramsleuth-crawler \
    && chown -R crawler:crawler /var/lib/gramsleuth-crawler

USER crawler

ENTRYPOINT ["python", "-m", "bot.crawler"]
CMD ["--help"]
