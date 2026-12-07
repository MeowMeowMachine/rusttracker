#!/usr/bin/env bash
# Player Tracker backend for Linux (Debian/Ubuntu/Raspberry Pi OS, Fedora/RHEL, Arch, ...).
# Installs Node.js 22+ if missing and runs the tracker as a systemd service that starts at boot.
# Usage:  bash install-linux.sh             install / update service
#         bash install-linux.sh --remove    remove service (data stays)
# Options (env): PORT=8787  HOST=0.0.0.0 (LAN, default) or 127.0.0.1 (this machine only)
#                CLAN_PORT=8790 (clan dashboard for your teammates, 0 = off)  CLAN_HOST=0.0.0.0
#                DATA_DIR=<folder for tracker.db>, default: this folder
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8787}"
HOST="${HOST:-0.0.0.0}"
CLAN_PORT="${CLAN_PORT:-8790}"
CLAN_HOST="${CLAN_HOST:-0.0.0.0}"
DATA_DIR="${DATA_DIR:-$DIR}"
SERVICE=/etc/systemd/system/player-tracker.service

if [ "${1:-}" = "--remove" ]; then
  sudo systemctl disable --now player-tracker 2>/dev/null || true
  sudo rm -f "$SERVICE" && sudo systemctl daemon-reload
  echo "Dienst entfernt. Daten liegen weiter in $DATA_DIR/tracker.db"
  exit 0
fi

node_ok() {
  command -v node >/dev/null && node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)"
}
if ! node_ok; then
  echo "Installiere Node.js 22 ..."
  if command -v apt-get >/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs
  elif command -v dnf >/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
    sudo dnf install -y nodejs
  elif command -v pacman >/dev/null; then
    sudo pacman -Sy --noconfirm nodejs
  else
    echo "Bitte Node.js 22.5 oder neuer selbst installieren (https://nodejs.org) und Skript erneut starten." >&2
    exit 1
  fi
  node_ok || { echo "Node.js ist zu alt: $(node --version). Mindestens 22.5 nötig." >&2; exit 1; }
fi
mkdir -p "$DATA_DIR"

if ! command -v systemctl >/dev/null || [ ! -d /run/systemd/system ]; then
  echo "Kein systemd gefunden. Manuell starten mit:  bash $DIR/start.sh"
  exit 0
fi

sudo tee "$SERVICE" >/dev/null <<UNIT
[Unit]
Description=Player Tracker
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$DIR
Environment=HOST=$HOST
Environment=PORT=$PORT
Environment=CLAN_HOST=$CLAN_HOST
Environment=CLAN_PORT=$CLAN_PORT
Environment=DATA_DIR=$DATA_DIR
ExecStart=$(command -v node) --no-warnings $DIR/server.js
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable player-tracker
sudo systemctl restart player-tracker  # restart, not just start: running this again after an update loads the new code
sleep 2
systemctl --no-pager --lines=3 status player-tracker || true
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "Fertig. Im Browser öffnen: http://${IP:-localhost}:$PORT/"
if [ "$CLAN_PORT" != "0" ]; then
  echo "Clan-Dashboard für dein Team: http://${IP:-localhost}:$CLAN_PORT/"
  echo "  Clan-Passwort setzen: Tracker -> Einstellungen -> Clan-Dashboard."
  echo "  Von außen erreichbar machen: nur Port $CLAN_PORT freigeben (Router oder VPN), nie $PORT."
  if command -v ufw >/dev/null && sudo ufw status 2>/dev/null | grep -q "Status: active"; then
    echo "  Firewall (ufw) ist aktiv:  sudo ufw allow $CLAN_PORT/tcp"
  fi
fi
echo "Logs: journalctl -u player-tracker -f"
