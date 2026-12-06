FROM python:3.11-slim

WORKDIR /app
ENV TZ=Asia/Shanghai PYTHONUNBUFFERED=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend backend
COPY skills skills
COPY scheduler/run.py scheduler/run.py
RUN mkdir data && chown 65534:65534 data
USER 65534:65534

CMD ["python", "-m", "scheduler.run"]
