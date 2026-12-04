#!/usr/bin/env bash
# Update the Django API on the EC2 server (Ubuntu + nginx + gunicorn).
#
# Usage on the server:
#   ./ec2-update.sh inspect                 # show what is installed; changes nothing
#   APP_DIR=/path/to/Safe SERVICE=gunicorn ./ec2-update.sh deploy
#   API_HOST=16-179-185-170.sslip.io ./ec2-update.sh cert
set -euo pipefail

MODE="${1:-inspect}"
APP_DIR="${APP_DIR:-}"
SERVICE="${SERVICE:-}"
API_HOST="${API_HOST:-16-179-185-170.sslip.io}"

inspect() {
  echo "== Git checkouts of the project"
  sudo find / -maxdepth 5 -name manage.py -path '*backend*' -not -path '*/node_modules/*' 2>/dev/null || true
  echo "== Running services"
  systemctl list-units --type=service --state=running --no-pager \
    | grep -iE 'gunicorn|django|safe|uvicorn|nginx|docker' || true
  echo "== Docker containers (if any)"
  (command -v docker >/dev/null && sudo docker ps) || echo "docker not installed"
  echo "== nginx sites"
  ls -l /etc/nginx/sites-enabled/ 2>/dev/null || true
  sudo grep -hE 'server_name|proxy_pass|ssl_certificate ' /etc/nginx/sites-enabled/* 2>/dev/null || true
}

deploy() {
  : "${APP_DIR:?Set APP_DIR to the repository root (the folder containing backend/)}"
  : "${SERVICE:?Set SERVICE to the gunicorn systemd service name}"
  cd "$APP_DIR"
  git pull --ff-only origin main

  cd backend
  PY=./venv/bin/python
  [ -x "$PY" ] || PY=../venv/bin/python
  [ -x "$PY" ] || { echo "No virtualenv found in backend/venv or venv"; exit 1; }

  "$PY" -m pip install -r requirements.txt
  "$PY" manage.py check --deploy
  "$PY" manage.py migrate --noinput
  "$PY" manage.py createcachetable
  "$PY" manage.py collectstatic --noinput

  sudo systemctl restart "$SERVICE"
  sleep 3
  systemctl is-active "$SERVICE"
  curl -fsS -H "Host: $API_HOST" http://127.0.0.1/health/ || true
  echo
}

cert() {
  sudo apt-get update -y
  sudo apt-get install -y certbot python3-certbot-nginx
  echo "Make sure server_name in your nginx site includes: $API_HOST"
  sudo certbot --nginx -d "$API_HOST" --redirect --agree-tos --register-unsafely-without-email --non-interactive
  sudo nginx -t && sudo systemctl reload nginx
}

case "$MODE" in
  inspect) inspect ;;
  deploy) deploy ;;
  cert) cert ;;
  *) echo "Unknown mode: $MODE (use inspect, deploy or cert)"; exit 1 ;;
esac
