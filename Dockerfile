FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BREATHE_DB_PATH=/data/breathe.db

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY wsgi.py .

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8000

# 单 worker + 多线程：SQLite 文件库在单进程下配合超时即可串行化写入，
# 避免多 worker 各自持有连接带来的锁竞争。
CMD ["sh", "-c", "gunicorn --bind 0.0.0.0:8000 --workers 1 --threads 8 --timeout 60 wsgi:app"]
