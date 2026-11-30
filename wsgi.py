"""Gunicorn / flask run 的 WSGI 入口（与包定义分离，避免导入即建库）。"""

from app import create_app

app = create_app()
