#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT=/opt/hiesg/current
ENV_ROOT=/etc/hiesg
REPO_URL=https://github.com/wangUPC/hiesg-content-agent.git
BRANCH=spike

if [[ $(id -u) -ne 0 ]]; then echo '请使用 root 或 sudo 运行。' >&2; exit 1; fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl git nginx postgresql postgresql-contrib
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y --no-install-recommends nodejs
apt-get autoremove -y
apt-get clean

id -u hiesg >/dev/null 2>&1 || useradd --system --home /opt/hiesg --shell /usr/sbin/nologin hiesg
install -d -o hiesg -g hiesg -m 0750 /opt/hiesg /var/log/hiesg "$ENV_ROOT"
if [[ ! -d "$APP_ROOT/.git" ]]; then
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_ROOT"
else
  git -C "$APP_ROOT" fetch --depth 1 origin "$BRANCH"
  git -C "$APP_ROOT" checkout -f "$BRANCH"
  git -C "$APP_ROOT" reset --hard "origin/$BRANCH"
fi
chown -R hiesg:hiesg /opt/hiesg
sudo -u hiesg npm --prefix "$APP_ROOT" ci --omit=dev --ignore-scripts
sudo -u hiesg npm --prefix "$APP_ROOT" run build:web

if [[ -f "$ENV_ROOT/hiesg.env" ]]; then
  set -a
  source "$ENV_ROOT/hiesg.env"
  set +a
else
  DB_PASSWORD=$(openssl rand -base64 30 | tr -d '\n')
  JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')
  ADMIN_SECRET=$(openssl rand -base64 36 | tr -d '\n')
  cat > "$ENV_ROOT/hiesg.env" <<ENV
PG_HOST=127.0.0.1
PG_PORT=5432
PG_DATABASE=hiesg
PG_USER=hiesg
PG_PASSWORD=$DB_PASSWORD
PG_POOL_MAX=5
JWT_SECRET=$JWT_SECRET
ADMIN_SECRET=$ADMIN_SECRET
RESPONSES_API_KEY=
APP_ORIGIN=
PORT=3000
ENV
  chmod 0640 "$ENV_ROOT/hiesg.env"
  chown root:hiesg "$ENV_ROOT/hiesg.env"
fi
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hiesg') THEN CREATE ROLE hiesg LOGIN PASSWORD '$DB_PASSWORD'; END IF;
END \$\$;
SQL
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname = 'hiesg'" | grep -q 1; then
  sudo -u postgres createdb -O hiesg hiesg
fi

set -a
source "$ENV_ROOT/hiesg.env"
set +a
sudo -u hiesg env PG_HOST="$PG_HOST" PG_PORT="$PG_PORT" PG_DATABASE="$PG_DATABASE" PG_USER="$PG_USER" PG_PASSWORD="$PG_PASSWORD" PG_POOL_MAX="$PG_POOL_MAX" npm --prefix "$APP_ROOT" run migrate
install -m 0644 "$APP_ROOT/deploy/hiesg.service" /etc/systemd/system/hiesg.service
install -m 0644 "$APP_ROOT/deploy/nginx-hiesg.conf" /etc/nginx/sites-available/hiesg
ln -sf /etc/nginx/sites-available/hiesg /etc/nginx/sites-enabled/hiesg
rm -f /etc/nginx/sites-enabled/default
install -m 0644 "$APP_ROOT/deploy/logrotate-hiesg" /etc/logrotate.d/hiesg
systemctl daemon-reload
systemctl enable --now hiesg nginx
nginx -t && systemctl reload nginx
echo '已完成基础部署。请在 /etc/hiesg/hiesg.env 填入 RESPONSES_API_KEY 后执行：systemctl restart hiesg'
