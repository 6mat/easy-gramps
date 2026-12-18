FROM python:3.15-slim
# Debian's security fixes now, not when the python image is next rebuilt (it lags by weeks).
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
# pip goes once the packages are in: the app never uses it, and it carries its own old copies (scanners flag them).
RUN pip install --no-cache-dir -r requirements.txt && pip uninstall -y pip
COPY . .
ENV DATA_DIR=/data
# The release's version (release.yml passes VERSION), shown at the bottom of the Menu; "dev" in your own builds.
ARG VERSION=dev
ENV APP_VERSION=$VERSION
# The app's own data (each person's settings): writable by the app's user, and a new volume mounted
# here starts with this owner too.
RUN mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
