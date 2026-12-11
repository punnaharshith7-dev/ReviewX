FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-pip golang-go rustc cargo default-jdk-headless maven ruby ruby-bundler rake php-cli composer \
    && ln -s /usr/bin/python3 /usr/local/bin/python \
    && python -m pip install --break-system-packages --no-cache-dir pytest==8.4.2 ruff mypy \
    && python -m pip install --break-system-packages --no-cache-dir fastapi==0.115.12 httpx==0.28.1 sqlalchemy==2.0.40 pydantic==2.11.3 cryptography==45.0.3 python-dotenv==1.1.0 python-multipart==0.0.20 'psycopg[binary]==3.2.6' \
    && npm install --global eslint prettier typescript \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends wget \
    && wget -q https://packages.microsoft.com/config/debian/12/packages-microsoft-prod.deb -O /tmp/microsoft-prod.deb \
    && dpkg -i /tmp/microsoft-prod.deb && rm /tmp/microsoft-prod.deb \
    && apt-get update && apt-get install -y --no-install-recommends dotnet-sdk-8.0 dotnet-sdk-10.0 \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
ENV PYTHONDONTWRITEBYTECODE=1 HOME=/tmp PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_CLI_HOME=/tmp
COPY runner/inside.py runner/checks.py /opt/reviewx/
USER 65534:65534
ENTRYPOINT ["python", "-I", "/opt/reviewx/inside.py"]
