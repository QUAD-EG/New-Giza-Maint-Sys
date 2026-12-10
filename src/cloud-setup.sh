#!/usr/bin/env bash
# One-command 24/7 Cloud Installer for FM Maintenance Ticket System
# Target: Ubuntu 22.04 / 24.04 LTS or Debian 12 (ARM64 Ampere & AMD64) — Oracle Cloud Always Free VM
#
# Usage:
#   sudo bash src/cloud-setup.sh
# Or non-interactive:
#   sudo DOMAIN="fm-tickets.duckdns.org" DUCKDNS_TOKEN="..." ADMIN_PIN="StrongPin2026" bash src/cloud-setup.sh

set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "[ERROR] Please run with sudo: sudo bash src/cloud-setup.sh"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_USER="${APP_USER:-${SUDO_USER:-ubuntu}}"
if ! id "${APP_USER}" >/dev/null 2>&1; then
  APP_USER="$(stat -c '%U' "${APP_DIR}" 2>/dev/null || echo root)"
fi
APP_GROUP="$(id -gn "${APP_USER}" 2>/dev/null || echo "${APP_USER}")"
APP_HOME="$(getent passwd "${APP_USER}" 2>/dev/null | cut -d: -f6 || true)"
[[ -z "${APP_HOME}" ]] && APP_HOME="/home/${APP_USER}"

echo "============================================================"
echo " FM Maintenance Ticket System — 24/7 Cloud Setup"
echo " App Directory : ${APP_DIR}"
echo " Service User  : ${APP_USER}"
echo " Architecture  : $(uname -m)"
echo "============================================================"

# 1) Collect configuration (interactive if not provided via env)
DOMAIN="${DOMAIN:-}"
if [[ -z "${DOMAIN}" ]]; then
  read -r -p "Enter your public domain (e.g. my-fm.duckdns.org): " DOMAIN
fi
DOMAIN="$(echo "${DOMAIN}" | sed -E 's#^https?://##; s#/.*$##; s#[[:space:]]##g' | tr '[:upper:]' '[:lower:]')"
if [[ -z "${DOMAIN}" || "${DOMAIN}" != *.* ]]; then
  echo "[ERROR] A valid domain name (e.g. my-fm.duckdns.org) is required for automatic HTTPS."
  exit 1
fi

DUCKDNS_TOKEN="${DUCKDNS_TOKEN:-}"
if [[ "${DOMAIN}" == *.duckdns.org && -z "${DUCKDNS_TOKEN}" && -t 0 ]]; then
  read -r -p "DuckDNS token (optional — press Enter to skip auto-IP updater): " DUCKDNS_TOKEN
  DUCKDNS_TOKEN="$(echo "${DUCKDNS_TOKEN}" | tr -d '[:space:]')"
fi

ADMIN_PIN="${ADMIN_PIN:-}"
if [[ ! -f "${APP_DIR}/.env" && -z "${ADMIN_PIN}" ]]; then
  while true; do
    read -r -s -p "Choose an initial Admin PIN (6+ chars, cannot be 1234): " ADMIN_PIN
    echo ""
    if [[ "${ADMIN_PIN}" == "1234" ]]; then
      echo "  [!] 1234 is forbidden in production. Choose another PIN."
    elif [[ "${#ADMIN_PIN}" -lt 6 ]]; then
      echo "  [!] PIN must be at least 6 characters."
    else
      break
    fi
  done
fi

WHATSAPP_ENABLED="${WHATSAPP_ENABLED:-true}"

# 2) Ensure 2 GB Swap (protects headless Chromium sessions from OOM spikes)
if ! swapon --show | grep -q '/'; then
  if [[ ! -f /swapfile ]]; then
    echo "[1/8] Creating 2 GB swapfile..."
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile || true
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
else
  echo "[1/8] Swap already active."
fi

# 3) Base packages + Arabic & Emoji fonts for headless Chromium / WhatsApp Web
echo "[2/8] Installing system utilities and Arabic/Emoji fonts..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg unzip fontconfig \
  fonts-noto-core fonts-noto-color-emoji software-properties-common cron

# Optional DuckDNS automatic IP update (runs immediately so Let's Encrypt validation succeeds)
if [[ "${DOMAIN}" == *.duckdns.org && -n "${DUCKDNS_TOKEN}" ]]; then
  SUBDOMAIN="${DOMAIN%.duckdns.org}"
  echo "[DuckDNS] Pointing ${DOMAIN} to this VM's public IP..."
  mkdir -p /opt/duckdns
  cat >/opt/duckdns/duck.sh <<EOF
#!/usr/bin/env bash
curl -fsSL "https://www.duckdns.org/update?domains=${SUBDOMAIN}&token=${DUCKDNS_TOKEN}&ip=" -o /opt/duckdns/duck.log
EOF
  chmod 700 /opt/duckdns/duck.sh
  /opt/duckdns/duck.sh || true
  echo "*/5 * * * * root /opt/duckdns/duck.sh >/dev/null 2>&1" >/etc/cron.d/maint-duckdns
  chmod 644 /etc/cron.d/maint-duckdns
  systemctl enable --now cron >/dev/null 2>&1 || true
fi

# 4) Install Node.js 22 LTS (>=22.5 required for built-in node:sqlite)
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node -p 'const [maj,min]=process.versions.node.split(".").map(Number); maj>22 || (maj===22 && min>=5) ? "ok" : "old"')"
  [[ "${NODE_VER}" == "ok" ]] && NEED_NODE=0
fi
if [[ "${NEED_NODE}" -eq 1 ]]; then
  echo "[3/8] Installing Node.js 22.x LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "[3/8] Node.js $(node -v) already meets >=22.5."
fi
NODE_BIN="$(command -v node)"

# 5) Install native Chromium (works on both ARM64 Ampere and AMD64 without Snap confinement issues)
echo "[4/8] Checking Chromium browser for WhatsApp Web automation..."
find_chrome() {
  for candidate in /usr/bin/chromium /usr/bin/google-chrome-stable /usr/bin/google-chrome /usr/bin/chromium-browser /snap/bin/chromium; do
    if [[ -x "${candidate}" ]]; then
      echo "${candidate}"
      return 0
    fi
  done
  return 1
}

CHROME_BIN="$(find_chrome || true)"
if [[ -z "${CHROME_BIN}" ]]; then
  . /etc/os-release
  if [[ "${ID:-}" == "ubuntu" ]]; then
    echo "  -> Installing native .deb Chromium from ppa:xtradeb/apps..."
    if add-apt-repository -y ppa:xtradeb/apps && apt-get update -y && apt-get install -y chromium; then
      true
    else
      echo "  -> Falling back to Ubuntu default chromium-browser / snap..."
      add-apt-repository -r -y ppa:xtradeb/apps >/dev/null 2>&1 || true
      apt-get update -y
      apt-get install -y chromium-browser || snap install chromium
    fi
  else
    apt-get install -y chromium || apt-get install -y chromium-browser
  fi
  CHROME_BIN="$(find_chrome || true)"
fi
echo "  -> Detected browser: ${CHROME_BIN:-none}"

# 6) Install NPM dependencies & configure .env securely
echo "[5/8] Installing production npm packages (skipping bundled Puppeteer download)..."
mkdir -p "${APP_DIR}/data"
chown -R "${APP_USER}:${APP_GROUP}" "${APP_DIR}"
sudo -u "${APP_USER}" -H bash -c "cd \"${APP_DIR}\" && PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev || PUPPETEER_SKIP_DOWNLOAD=true npm install --omit=dev"

echo "[6/8] Configuring production .env and VAPID Web Push keys..."
APP_DIR_ENV="${APP_DIR}" \
DOMAIN_ENV="${DOMAIN}" \
ADMIN_PIN_ENV="${ADMIN_PIN}" \
CHROME_BIN_ENV="${CHROME_BIN}" \
WHATSAPP_ENABLED_ENV="${WHATSAPP_ENABLED}" \
"${NODE_BIN}" - <<'NODE_EOF'
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const appDir = process.env.APP_DIR_ENV;
const domain = process.env.DOMAIN_ENV;
const adminPin = process.env.ADMIN_PIN_ENV || '';
const chromeBin = process.env.CHROME_BIN_ENV || '';
const waEnabled = process.env.WHATSAPP_ENABLED_ENV || 'true';
const envPath = path.join(appDir, '.env');

const existing = {};
let lines = [];
if (fs.existsSync(envPath)) {
  lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) existing[m[1]] = m[2];
  }
}

let vapidPub = existing.VAPID_PUBLIC_KEY || '';
let vapidPriv = existing.VAPID_PRIVATE_KEY || '';
if (!vapidPub || !vapidPriv) {
  try {
    const webpush = require(path.join(appDir, 'node_modules', 'web-push'));
    const keys = webpush.generateVAPIDKeys();
    vapidPub = keys.publicKey;
    vapidPriv = keys.privateKey;
  } catch (e) {
    console.warn('[WARN] Could not generate VAPID keys:', e.message);
  }
}

const secret = (existing.SESSION_SECRET && existing.SESSION_SECRET !== 'change-this-to-a-long-random-secret' && existing.SESSION_SECRET.length >= 32)
  ? existing.SESSION_SECRET
  : crypto.randomBytes(32).toString('hex');

const effectivePin = adminPin || (existing.ADMIN_PIN && existing.ADMIN_PIN !== '1234' ? existing.ADMIN_PIN : 'Admin@2026');

const updates = {
  DEMO: '0',
  PORT: '3000',
  HOST: '127.0.0.1',
  TRUST_PROXY: '1',
  AUTO_HTTPS: 'false',
  BASE_URL: `https://${domain}`,
  SESSION_SECRET: secret,
  CREATE_DEFAULT_ADMIN: 'true',
  ALLOW_DEFAULT_ADMIN_PIN: 'false',
  ADMIN_PIN: effectivePin,
  WHATSAPP_ENABLED: waEnabled,
  CHROME_PATH: chromeBin,
  VAPID_PUBLIC_KEY: vapidPub,
  VAPID_PRIVATE_KEY: vapidPriv,
  VAPID_SUBJECT: existing.VAPID_SUBJECT || `mailto:admin@${domain}`,
  BACKUP_ENABLED: existing.BACKUP_ENABLED || 'true',
  BACKUP_KEEP_DAYS: existing.BACKUP_KEEP_DAYS || '30',
};

const seen = new Set();
const out = [];
for (const line of lines) {
  const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
  if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
    out.push(`${m[1]}=${updates[m[1]]}`);
    seen.add(m[1]);
  } else {
    out.push(line);
  }
}
for (const [k, v] of Object.entries(updates)) {
  if (!seen.has(k)) out.push(`${k}=${v}`);
}

fs.writeFileSync(envPath, out.filter((l, idx, arr) => !(idx === arr.length - 1 && l === '')).join('\n') + '\n', { mode: 0o600 });
NODE_EOF
chown "${APP_USER}:${APP_GROUP}" "${APP_DIR}/.env"
chmod 600 "${APP_DIR}/.env"

# 7) Open local OS firewall ports 80 & 443 (crucial on Oracle Cloud Ubuntu iptables!) & install Caddy
echo "[7/8] Configuring firewall (ports 80/443) and Caddy automatic HTTPS..."
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null || true
  ufw allow 443/tcp >/dev/null || true
  ufw allow 443/udp >/dev/null || true
fi
if command -v iptables >/dev/null 2>&1; then
  iptables -C INPUT -p tcp --dport 80 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport 80 -j ACCEPT || true
  iptables -C INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport 443 -j ACCEPT || true
  iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p udp --dport 443 -j ACCEPT || true
  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save >/dev/null 2>&1 || true
  fi
fi

if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y
  apt-get install -y caddy
fi

cat >/etc/caddy/Caddyfile <<EOF
${DOMAIN} {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
EOF

# 8) Create & start systemd service for 24/7 execution
echo "[8/8] Creating and starting systemd service (maint-system.service)..."
cat >/etc/systemd/system/maint-system.service <<EOF
[Unit]
Description=FM Maintenance Ticket System
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_GROUP}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=HOME=${APP_HOME}
ExecStart=${NODE_BIN} ${APP_DIR}/src/server.js
Restart=always
RestartSec=5
KillMode=control-group
TimeoutStopSec=20
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now maint-system.service
systemctl enable --now caddy.service
systemctl reload caddy.service || systemctl restart caddy.service

sleep 3
if curl -fsS http://127.0.0.1:3000/api/auth/me >/dev/null 2>&1; then
  echo ""
  echo "============================================================"
  echo " SUCCESS! FM Ticket System is running 24/7!"
  echo " Public URL : https://${DOMAIN}"
  echo " Admin User : admin"
  echo " Logs       : sudo journalctl -u maint-system -f"
  echo " Restart    : sudo systemctl restart maint-system"
  echo "============================================================"
else
  echo "[WARN] Service started, still initializing. Check logs with:"
  echo "  sudo journalctl -u maint-system -n 50 --no-pager"
fi
