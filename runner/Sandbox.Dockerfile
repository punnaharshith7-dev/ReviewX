FROM node:22-bookworm-slim AS node
FROM python:3.13-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN pip install --no-cache-dir pytest==8.4.2
ENV PYTHONDONTWRITEBYTECODE=1 HOME=/tmp PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
COPY runner/inside.py /opt/reviewx/inside.py
USER 65534:65534
ENTRYPOINT ["python", "-I", "/opt/reviewx/inside.py"]
