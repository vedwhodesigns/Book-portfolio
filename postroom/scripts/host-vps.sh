#!/usr/bin/env bash
# Postroom on a Linux server (Ubuntu 24.04, e.g. a Hetzner CX22), run as root. Normally started for you by
# scripts/move-to-server.ps1 on the PC, in two steps:
#   host-vps.sh install                 tools, Postroom, the background services (Postroom is not started yet)
#   host-vps.sh start <tailscale-name>  signs the server in to Tailscale, opens the public link, starts Postroom
# Settings come from /root/postroom.env (the PC's .env.production) and media from /root/postroom-media, both copied by
# the PC script. Running it again is safe.
set -euo pipefail
BRANCH=claude/funny-newton-oa89cj
REPO=vedwhodesigns/Book-portfolio
BASE=/opt/postroom
SHARED=$BASE/shared
ENVF=$SHARED/.env.production
STAGE=${1:-install}
NAME=${2:-vedwhodesings}
export DEBIAN_FRONTEND=noninteractive
ok() { printf '\033[32mOK  %s\033[0m\n' "$*"; }
step() { printf '\033[36m... %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!!  %s\033[0m\n' "$*"; }

if [ "$STAGE" = "install" ]; then
  step 'Installing tools (Node.js 22, ffmpeg, yt-dlp, Tailscale)'
  timedatectl set-timezone Asia/Kolkata 2>/dev/null || true
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates unzip ffmpeg python3 ufw >/dev/null
  if ! command -v node >/dev/null || [ "$(node -v | tr -d v | cut -d. -f1)" -lt 22 ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  fi
  ytdlp=yt-dlp_linux
  [ "$(uname -m)" = aarch64 ] && ytdlp=yt-dlp_linux_aarch64 # Arm servers (Hetzner CAX)
  curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$ytdlp" && chmod +x /usr/local/bin/yt-dlp
  command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh >/dev/null
  # 2 GB of swap: npm and the video tools can need more memory than the server has for a moment
  if ! swapon --show | grep -q /swapfile; then
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
  # only SSH is open to the internet; the public link comes in through Tailscale
  ufw allow OpenSSH >/dev/null && ufw --force enable >/dev/null
  ok "Node $(node -v), ffmpeg, yt-dlp $(yt-dlp --version), Tailscale $(tailscale version | head -1)"

  id postroom >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/postroom --shell /usr/sbin/nologin postroom
  mkdir -p "$SHARED/.data/media"
  if [ -f /root/postroom.env ]; then
    # from Windows: drop the byte-order mark and the \r line ends
    sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' /root/postroom.env >"$ENVF"
    rm -f /root/postroom.env
  fi
  [ -f "$ENVF" ] || { warn "No settings found (/root/postroom.env). Run move-to-server.ps1 on the PC."; exit 1; }
  chmod 600 "$ENVF"
  if [ -d /root/postroom-media ]; then
    cp -an /root/postroom-media/. "$SHARED/.data/media/" && rm -rf /root/postroom-media
  fi
  ok "Settings and $(ls "$SHARED/.data/media" | wc -l) media files in place"

  step 'Downloading and building Postroom (a few minutes)'
  curl -fsSL "https://raw.githubusercontent.com/$REPO/$BRANCH/postroom/scripts/update.sh" -o /usr/local/bin/postroom-update
  chmod +x /usr/local/bin/postroom-update
  /usr/local/bin/postroom-update --now
  chown -R postroom:postroom "$SHARED"

  cat >/etc/systemd/system/postroom.service <<EOF
[Unit]
Description=Postroom
After=network-online.target
Wants=network-online.target

[Service]
User=postroom
WorkingDirectory=$BASE/current
ExecStart=/usr/bin/node --env-file=$ENVF scripts/serve.mjs
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=PATH=/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=multi-user.target
EOF
  cat >/etc/systemd/system/postroom-update.service <<EOF
[Unit]
Description=Postroom updater

[Service]
Type=oneshot
ExecStart=/bin/bash -c 'if [ -x $BASE/current/scripts/update.sh ]; then exec $BASE/current/scripts/update.sh; else exec /usr/local/bin/postroom-update; fi'
EOF
  cat >/etc/systemd/system/postroom-update.timer <<EOF
[Unit]
Description=Check for a new Postroom every 10 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
EOF
  chmod +x "$BASE"/releases/*/scripts/update.sh 2>/dev/null || true
  systemctl daemon-reload
  ok 'Postroom is installed (not started yet)'
  exit 0
fi

if [ "$STAGE" = "start" ]; then
  step "Signing the server in to Tailscale as \"$NAME\" (if a link appears, open it and sign in with the same account as the PC)"
  tailscale up --hostname="$NAME" --operator=postroom
  for _ in $(seq 1 10); do
    dns=$(tailscale status --json | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log((JSON.parse(s).Self.DNSName||"").replace(/\.$/,"")))')
    [ -n "$dns" ] && break
    sleep 2
  done
  case "$dns" in
    "$NAME".*) ;;
    *)
      warn "Tailscale named the server \"$dns\", not \"$NAME\" (the PC still holds that name)."
      warn "Open https://login.tailscale.com/admin/machines: rename the PC to \"$NAME-pc\", rename this server to \"$NAME\"."
      read -r -p 'Press Enter when done… ' _ </dev/tty
      dns=$(tailscale status --json | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log((JSON.parse(s).Self.DNSName||"").replace(/\.$/,"")))')
      ;;
  esac
  ok "Tailscale name: $dns"
  step 'Opening the public link (if Tailscale prints a link to allow Funnel, open it and allow)'
  tailscale funnel --bg 3000
  grep -v -E '^(POSTROOM_PUBLIC_URL|POSTROOM_TUNNEL)=' "$ENVF" >"$ENVF.new" || true
  printf 'POSTROOM_PUBLIC_URL="https://%s"\nPOSTROOM_TUNNEL="tailscale"\n' "$dns" >>"$ENVF.new"
  mv "$ENVF.new" "$ENVF" && chmod 600 "$ENVF" && chown postroom:postroom "$ENVF"
  systemctl enable --now postroom postroom-update.timer
  systemctl restart postroom
  step 'Waiting for Postroom to answer'
  for i in $(seq 1 40); do
    if curl -fsS --max-time 10 "https://$dns/api/health" >/dev/null 2>&1; then ok "Postroom is live at https://$dns"; exit 0; fi
    [ "$i" = 20 ] && warn 'Still starting (the first answer on a new address can take a minute)…'
    sleep 3
  done
  warn "Not answering yet. Last lines from Postroom:"
  journalctl -u postroom -n 25 --no-pager || true
  exit 1
fi
echo "Usage: host-vps.sh install | start <tailscale-name>"
exit 2
