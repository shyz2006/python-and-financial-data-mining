FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home prism
COPY app.py market.py ./
COPY data/ data/
COPY static/ static/
USER prism
CMD ["gunicorn","--bind","0.0.0.0:5088","--workers","1","--threads","3","--timeout","60","app:app"]
