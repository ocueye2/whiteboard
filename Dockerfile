# AI Math Board — single-container Flask app, production-ready:
# gunicorn (not the Flask dev server), runs as the non-root `app` user.
# The entrypoint starts as root ONLY to fix ownership of the mounted data
# volume, then drops to `app` before starting gunicorn.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BOARD_DATA_DIR=/app/data \
    ENV=production \
    PORT=8101

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && groupadd -r app && useradd -r -m -d /home/app -g app app \
    && mkdir -p /app/data /home/app && chown -R app:app /app /home/app

COPY app.py parser.py verbaliser.py mcp_core.py entrypoint.py ./
COPY static ./static
COPY templates ./templates
COPY SKILL.md README.md ./
RUN chown -R app:app /app /home/app

VOLUME ["/app/data"]
EXPOSE 8101
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8101/health', timeout=4)"
ENTRYPOINT ["python", "/app/entrypoint.py"]
CMD ["gunicorn", "--bind", "0.0.0.0:8101", "--workers", "2", "--threads", "4", "--timeout", "120", "app:app"]
