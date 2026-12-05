#!/usr/bin/env bash
# Update the Django API on the EC2 server (Ubuntu + nginx + gunicorn).
#
# Usage on the server:
#   ./ec2-update.sh inspect                 # show what is installed; changes nothing
#   APP_DIR=/path/to/Safe SERVICE=gunicorn ./ec2-update.sh deploy
#   API_HOST=16-179-185-170.sslip.io ./ec2-update.sh cert
#   APP_DIR=/path/to/Safe ./ec2-update.sh schedule   # check PHIVOLCS every 30 seconds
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

# Run `manage.py sync_earthquakes` every 30 seconds with a systemd timer, so PHIVOLCS
# is checked even when no app is open. Safe to run again: it rewrites the same units.
schedule() {
  : "${APP_DIR:?Set APP_DIR to the repository root (the folder containing backend/)}"
  local backend="$APP_DIR/backend"
  local py="$backend/venv/bin/python"
  [ -x "$py" ] || py="$APP_DIR/venv/bin/python"
  [ -x "$py" ] || { echo "No virtualenv found in backend/venv or venv"; exit 1; }
  local run_user="${RUN_USER:-$(stat -c %U "$backend")}"

  sudo tee /etc/systemd/system/safe-earthquake-sync.service >/dev/null <<UNIT
[Unit]
Description=SAFE: fetch PHIVOLCS earthquakes and send alerts
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$run_user
WorkingDirectory=$backend
EnvironmentFile=$backend/.env
# --cache-timeout 45 lets the apps read this result until the next run (every 30s).
ExecStart=$py manage.py sync_earthquakes --cache-timeout 45
TimeoutStartSec=120
UNIT

  sudo tee /etc/systemd/system/safe-earthquake-sync.timer >/dev/null <<UNIT
[Unit]
Description=SAFE: check PHIVOLCS for earthquakes every 30 seconds

[Timer]
OnBootSec=30s
OnUnitActiveSec=30s
AccuracySec=1s
Unit=safe-earthquake-sync.service

[Install]
WantedBy=timers.target
UNIT

  sudo systemctl daemon-reload
  sudo systemctl enable --now safe-earthquake-sync.timer
  sudo systemctl start safe-earthquake-sync.service || true
  echo "== Timer"
  systemctl list-timers safe-earthquake-sync.timer --no-pager
  echo "== Last run"
  sudo journalctl -u safe-earthquake-sync.service -n 5 --no-pager
}

case "$MODE" in
  inspect) inspect ;;
  deploy) deploy ;;
  cert) cert ;;
  schedule) schedule ;;
  *) echo "Unknown mode: $MODE (use inspect, deploy, cert or schedule)"; exit 1 ;;
esac
