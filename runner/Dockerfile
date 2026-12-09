FROM docker:cli AS cli
FROM python:3.13-slim
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /service
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY runner/service.py .
CMD ["uvicorn", "service:app", "--host", "0.0.0.0", "--port", "9090"]
