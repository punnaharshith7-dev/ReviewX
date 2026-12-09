FROM node:22-alpine AS ui
WORKDIR /ui
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -m studio && mkdir /data && chown studio:studio /data
COPY backend/ backend/
COPY --from=ui /ui/dist frontend/dist
ENV PYTHONDONTWRITEBYTECODE=1 REVIEWX_STATE=/data
USER studio
EXPOSE 8000
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
