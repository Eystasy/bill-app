# syntax=docker/dockerfile:1
# 构建上下文为仓库根目录：docker build -f deploy/Dockerfile .
FROM node:22-slim AS web
WORKDIR /src
RUN npm install -g pnpm@12.23.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

FROM python:3.12-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server/app ./app
COPY --from=web /src/apps/web/dist ./static
# 构建阶段预热 RapidOCR：模型缺失/下载失败在打镜像时就暴露，而不是首次识别时
RUN python -c "from rapidocr import RapidOCR; RapidOCR()"
RUN mkdir -p /app/data
ENV DB_PATH=/app/data/bill.sqlite \
    PYTHONUNBUFFERED=1
EXPOSE 8720
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8720/api/health || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8720", "--proxy-headers", "--forwarded-allow-ips", "*"]
