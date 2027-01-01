#!/usr/bin/env bash
# 好记账（HaoBill）一键部署（Ubuntu 24.04 + Docker + Caddy / Nginx）
#
#   sudo bash install.sh                                   打开菜单（推荐）
#   sudo bash install.sh install --domain bill.okkk.top    全自动安装（Caddy）
#   sudo bash install.sh install --local                   不配反向代理，只监听本机
#   sudo bash install.sh update [版本] | backup | restore [文件] | user | info | cron | uninstall
#
# 环境变量：CF_API_TOKEN=xxx  用 Cloudflare DNS 验证证书，并自动创建解析记录
set -Eeuo pipefail

RAW_URL="https://raw.githubusercontent.com/Eystasy/bill-app/main/deploy/install.sh"
IMAGE_REPO="ghcr.io/eystasy/bill-app"
DIR="${BILL_DIR:-/opt/billapp}"
ENV_FILE="$DIR/.env"
STATE_FILE="$DIR/install.state"
BACKUP_DIR="$DIR/backup"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
PORT=8720
CMD_FILE="/usr/local/bin/haobill"
CRON_FILE="/etc/cron.d/bill-backup"
CADDYFILE="/etc/caddy/Caddyfile"
SITE="/etc/caddy/conf.d/bill.caddy"
CADDY_CF_ENV="/etc/caddy/bill-cloudflare.env"
CADDY_CF_DROPIN="/etc/systemd/system/caddy.service.d/bill-cloudflare.conf"
CADDY_RELEASE="https://github.com/Eystasy/notes-app/releases/download/caddy-cloudflare"
NGINX_SITE="/etc/nginx/sites-available/haobill"
NGINX_LINK="/etc/nginx/sites-enabled/haobill"
LE_CF_INI="/etc/letsencrypt/bill-cloudflare.ini"

DOMAIN="${DOMAIN:-}"
PROXY=""       # caddy | nginx | other
TLS_MODE=""    # http | dns

say()  { printf '\n\033[1;36m[好记账] %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m注意：%s\033[0m\n' "$*" >&2; }
fail() { printf '\n\033[1;31m错误：%s\033[0m\n' "$*" >&2; exit 1; }

state_get() { [[ -f "$STATE_FILE" ]] && sed -n "s/^$1=//p" "$STATE_FILE" | head -n1 || true; }
save_state() { printf 'DOMAIN=%s\nPROXY=%s\nTLS_MODE=%s\n' "$DOMAIN" "$PROXY" "$TLS_MODE" > "$STATE_FILE"; }
load_state() {
  [[ -f "$DIR/docker-compose.yml" ]] || fail '还没有安装，请先在菜单里选 1-3。'
  DOMAIN=$(state_get DOMAIN); PROXY=$(state_get PROXY); TLS_MODE=$(state_get TLS_MODE)
  # 旧版脚本没有状态文件，从 Caddy 站点里认出域名
  if [[ -z "$PROXY" && -f "$SITE" ]]; then
    PROXY=caddy; DOMAIN=$(awk '/\{/{print $1; exit}' "$SITE")
  fi
  PROXY=${PROXY:-other}; TLS_MODE=${TLS_MODE:-http}
}
dc() { docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" "$@"; }
port_busy() { [[ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]]; }

# ---------- 环境与配置 ----------
install_deps() {
  say '检查系统依赖'
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl openssl python3 iproute2 >/dev/null
  command -v docker >/dev/null || fail '没有找到 docker，请先安装 Docker。'
  docker compose version >/dev/null 2>&1 || fail '需要 Docker Compose 插件。'
  docker info >/dev/null 2>&1 || systemctl start docker || fail 'Docker 服务没有运行。'
}

write_files() {
  install -d -m 755 "$DIR" "$DIR/data" "$BACKUP_DIR"
  cat > "$DIR/docker-compose.yml" <<'YML'
services:
  app:
    image: ghcr.io/eystasy/bill-app:${BILL_VERSION:-latest}
    container_name: bill-app
    restart: unless-stopped
    env_file: .env
    ports:
      - "127.0.0.1:8720:8720"
    volumes:
      - ./data:/app/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:8720/api/health"]
      interval: 30s
      timeout: 5s
      start_period: 20s
      retries: 3
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
YML
  [[ -f "$ENV_FILE" ]] || (umask 077; cat > "$ENV_FILE" <<'ENV'
DB_PATH=/app/data/bill.sqlite
ALLOWED_ORIGINS=capacitor://localhost,http://tauri.localhost
COOKIE_SECURE=true
AI_BASE_URL=
AI_API_KEY=
AI_MODEL=
ENV
)
}

set_version() {
  sed -i '/^BILL_VERSION=/d' "$ENV_FILE"
  # 手动编辑过的 .env 末尾可能没有换行，先补上，避免两行粘在一起
  [[ -z "$(tail -c1 "$ENV_FILE")" ]] || echo >> "$ENV_FILE"
  echo "BILL_VERSION=$1" >> "$ENV_FILE"
}

healthy() {
  local i
  for ((i = 0; i < 60; i++)); do
    curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

# ---------- DNS 与反向代理 ----------
cf_dns_record() {
  say '配置 Cloudflare DNS 解析'
  CF_API_TOKEN="$CF_API_TOKEN" python3 - "$DOMAIN" <<'PY'
import json, os, sys, urllib.parse, urllib.request
api = 'https://api.cloudflare.com/client/v4'
domain = sys.argv[1]

def call(method, path, body=None):
    req = urllib.request.Request(api + path, method=method,
        data=json.dumps(body).encode() if body else None,
        headers={'Authorization': 'Bearer ' + os.environ['CF_API_TOKEN'], 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.load(res)['result']

try:
    labels = domain.split('.')
    for i in range(len(labels) - 1):
        zones = call('GET', '/zones?name=' + '.'.join(labels[i:]))
        if zones:
            break
    else:
        sys.exit('这个 Token 找不到 %s 所在的 Zone。' % domain)
    base = '/zones/%s/dns_records' % zones[0]['id']
    text = urllib.request.urlopen('https://1.1.1.1/cdn-cgi/trace', timeout=20).read().decode()
    ip = dict(l.split('=', 1) for l in text.splitlines() if '=' in l)['ip']
    if ':' in ip:
        sys.exit('只检测到 IPv6 地址，请手动添加 AAAA 记录。')
    found = [r for r in call('GET', base + '?name=' + urllib.parse.quote(domain)) if r['type'] in ('A', 'AAAA', 'CNAME')]
    if not found:
        call('POST', base, {'type': 'A', 'name': domain, 'content': ip, 'ttl': 1, 'proxied': False})
        print('已创建解析：%s -> %s' % (domain, ip))
    elif any(r['content'] == ip for r in found):
        print('解析已指向本机。')
    else:
        sys.exit('%s 已有指向别处的记录，请到 Cloudflare 手动处理。' % domain)
except OSError as e:
    sys.exit('访问 Cloudflare 失败：%s' % e)
PY
}

ensure_caddy() {
  command -v caddy >/dev/null && return 0
  ! port_busy 80 && ! port_busy 443 || fail '80/443 端口已被占用，请改选 Nginx 或“其他/自行管理”。'
  say '安装 Caddy'
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
}

ensure_caddy_cloudflare() {
  grep -q '^dns.providers.cloudflare' <<<"$(caddy list-modules 2>/dev/null || true)" && return 0
  say '下载带 Cloudflare DNS 模块的 Caddy'
  local arch tmp bin
  arch=$(dpkg --print-architecture); bin=$(command -v caddy)
  case "$arch" in amd64|arm64) ;; *) fail "不支持的架构：$arch" ;; esac
  tmp=$(mktemp -d)
  curl -fsSL "$CADDY_RELEASE/caddy-linux-$arch" -o "$tmp/caddy-linux-$arch" &&
    curl -fsSL "$CADDY_RELEASE/SHA256SUMS" -o "$tmp/SHA256SUMS" &&
    (cd "$tmp" && sha256sum --check --ignore-missing --status SHA256SUMS) ||
    fail '下载或校验 Caddy 失败，请改用 HTTP 验证。'
  cp -a "$bin" "$bin.bak-$(date +%s)"
  install -m 755 "$tmp/caddy-linux-$arch" "$bin"
  apt-mark hold caddy >/dev/null || true
  rm -rf "$tmp"
}

# 只写本项目的站点文件；校验失败就还原
configure_caddy() {
  ensure_caddy
  local tls="" main_bak site_bak=""
  if [[ "$TLS_MODE" == dns ]]; then
    ensure_caddy_cloudflare
    if [[ -n "${CF_API_TOKEN:-}" ]]; then
      (umask 077; printf 'BILL_CF_API_TOKEN=%q\n' "$CF_API_TOKEN" > "$CADDY_CF_ENV")
      mkdir -p "$(dirname "$CADDY_CF_DROPIN")"
      printf '[Service]\nEnvironmentFile=%s\n' "$CADDY_CF_ENV" > "$CADDY_CF_DROPIN"
      systemctl daemon-reload
    fi
    tls=$'\ttls {\n\t\tdns cloudflare {env.BILL_CF_API_TOKEN}\n\t\tresolvers 1.1.1.1 1.0.0.1\n\t}'
  fi
  say '配置 Caddy'
  install -d -m 755 "$(dirname "$SITE")"
  touch "$CADDYFILE"
  main_bak="$CADDYFILE.bak-$(date +%s)"; cp -a "$CADDYFILE" "$main_bak"
  if [[ -f "$SITE" ]]; then site_bak="$SITE.bak-$(date +%s)"; cp -a "$SITE" "$site_bak"; fi
  grep -Eq '^[[:space:]]*import[[:space:]]+(/etc/caddy/)?conf\.d/' "$CADDYFILE" ||
    printf '\nimport conf.d/*.caddy\n' >> "$CADDYFILE"
  cat > "$SITE" <<CADDY
$DOMAIN {
$tls
	encode zstd gzip
	request_body {
		max_size 2MB
	}
	reverse_proxy 127.0.0.1:$PORT {
		flush_interval -1
	}
}
CADDY
  if ! (set -a; for f in /etc/caddy/*.env; do [[ ! -f "$f" ]] || . "$f"; done; set +a
        caddy validate --adapter caddyfile --config "$CADDYFILE"); then
    cp -a "$main_bak" "$CADDYFILE"
    if [[ -n "$site_bak" ]]; then cp -a "$site_bak" "$SITE"; else rm -f "$SITE"; fi
    fail "Caddy 配置校验失败，已还原。请检查 $DOMAIN 是否已在别处配置。"
  fi
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl restart caddy
}

configure_nginx() {
  if ! command -v nginx >/dev/null; then
    ! port_busy 80 && ! port_busy 443 || fail '80/443 端口已被占用，请改选 Caddy 或“其他/自行管理”。'
  fi
  say '配置 Nginx'
  apt-get install -y nginx certbot
  local listen='listen 80;' redirect=''
  if [[ "$TLS_MODE" == dns ]]; then
    apt-get install -y python3-certbot-dns-cloudflare
    install -d -m 700 "$(dirname "$LE_CF_INI")"
    [[ -z "${CF_API_TOKEN:-}" ]] || (umask 077; printf 'dns_cloudflare_api_token = %s\n' "$CF_API_TOKEN" > "$LE_CF_INI")
    certbot certonly --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring \
      --dns-cloudflare --dns-cloudflare-credentials "$LE_CF_INI" --deploy-hook 'systemctl reload nginx' -d "$DOMAIN" ||
      fail '证书申请失败。'
    listen="listen 443 ssl; ssl_certificate /etc/letsencrypt/live/$DOMAIN/fullchain.pem; ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;"
    redirect="server { listen 80; server_name $DOMAIN; return 301 https://\$host\$request_uri; }"
  else
    apt-get install -y python3-certbot-nginx
  fi
  cat > "$NGINX_SITE" <<NGINX
$redirect
server {
  $listen
  server_name $DOMAIN;
  client_max_body_size 2m;
  location / {
    proxy_pass http://127.0.0.1:$PORT;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection \$http_connection;
    proxy_buffering off;
    proxy_read_timeout 3600s;
  }
}
NGINX
  ln -sfn "$NGINX_SITE" "$NGINX_LINK"
  nginx -t || { rm -f "$NGINX_LINK"; fail "Nginx 配置校验失败，请检查 $NGINX_SITE"; }
  systemctl enable nginx >/dev/null 2>&1 || true
  systemctl restart nginx
  if [[ "$TLS_MODE" == http ]]; then
    certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email --redirect -d "$DOMAIN" ||
      fail '证书申请失败，请确认域名已解析到本机并放行 80/443。'
  fi
}

remove_caddy_site() {
  [[ -f "$SITE" || -f "$CADDY_CF_ENV" ]] || return 0
  rm -f "$SITE" "$CADDY_CF_ENV" "$CADDY_CF_DROPIN"
  systemctl daemon-reload
  systemctl try-restart caddy || warn 'Caddy 重启失败。'
}
remove_nginx_site() {
  [[ -f "$NGINX_SITE" ]] || return 0
  rm -f "$NGINX_SITE" "$NGINX_LINK" "$LE_CF_INI"
  systemctl try-reload-or-restart nginx || warn 'Nginx 重载失败。'
}

# ---------- 快捷命令、账号、信息 ----------
install_command() {
  local self="${BASH_SOURCE[0]:-}" new="$DIR/install.sh.new"
  if [[ "${1:-}" != latest && -f "$self" ]]; then
    [[ "$self" -ef "$DIR/install.sh" ]] || install -m 700 "$self" "$DIR/install.sh"
  elif curl -fsSL "$RAW_URL" -o "$new" && [[ -s "$new" ]] && bash -n "$new"; then
    install -m 700 "$new" "$DIR/install.sh"
  else
    warn '没能下载安装脚本，沿用现有版本。'
  fi
  rm -f "$new"
  [[ -f "$DIR/install.sh" ]] || return 0
  if [[ -e "$CMD_FILE" ]] && ! grep -q 'haobill-shortcut' "$CMD_FILE"; then
    warn "$CMD_FILE 已被占用，请用 bash $DIR/install.sh"; return 0
  fi
  printf '#!/usr/bin/env bash\n# haobill-shortcut\nexec bash %q "$@"\n' "$DIR/install.sh" > "$CMD_FILE"
  chmod 755 "$CMD_FILE"
}

create_user() {
  load_state
  local name
  read -r -p '新账号用户名（第一个账号是管理员，直接回车跳过）：' name || return 0
  [[ -n "$name" ]] || return 0
  dc exec app python -m app.cli create-user "$name" || warn '创建账号失败，可稍后在菜单里重试。'
}

user_count() {
  dc exec -T app python -c "import sqlite3; print(sqlite3.connect('/app/data/bill.sqlite').execute('select count(*) from users').fetchone()[0])" 2>/dev/null || true
}

show_info() {
  load_state
  say '访问信息'
  if [[ -n "$DOMAIN" ]]; then
    echo "网页 / 客户端服务器地址：https://$DOMAIN"
    [[ "$PROXY" != other ]] || echo "请自行把 $DOMAIN 反代到 127.0.0.1:$PORT（HTTPS、支持 WebSocket、请求体上限 2MB）。"
  else
    echo "仅本机访问。在自己电脑上执行 ssh -L $PORT:127.0.0.1:$PORT root@服务器IP，再打开 http://localhost:$PORT"
  fi
  echo "配置文件：$ENV_FILE（改完 AI 设置后执行 haobill update）"
  docker ps --filter 'name=^/bill-app$' --format '容器状态：{{.Status}}（镜像 {{.Image}}）'
}

# ---------- 备份与恢复 ----------
backup() {
  [[ -f "$DIR/data/bill.sqlite" ]] || { echo '尚无数据库，跳过备份。'; return 0; }
  install -d -m 700 "$BACKUP_DIR"
  local out
  out="$BACKUP_DIR/bill-$(date +%Y%m%d-%H%M%S).sqlite"
  # SQLite 在线备份：不停机，也不会拷到写了一半的数据
  (umask 077; python3 - "$DIR/data/bill.sqlite" "$out" <<'PY'
import sqlite3, sys
s = sqlite3.connect(sys.argv[1]); d = sqlite3.connect(sys.argv[2])
s.backup(d)
ok = d.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
d.close(); s.close()
sys.exit(0 if ok else 1)
PY
  ) || { rm -f "$out"; fail '备份或完整性校验失败。'; }
  echo "已备份：$out"
  find "$BACKUP_DIR" -maxdepth 1 -name 'bill-*.sqlite' -mtime +"$KEEP_DAYS" -delete || true
}

restore() {
  load_state
  local f="${1:-}" files=() i choice answer keep
  if [[ -z "$f" ]]; then
    for i in "$BACKUP_DIR"/bill-*.sqlite; do [[ ! -f "$i" ]] || files+=("$i"); done
    ((${#files[@]})) || fail "$BACKUP_DIR 里没有备份。"
    for i in "${!files[@]}"; do printf '%d. %s\n' "$((i + 1))" "${files[$i]}"; done
    read -r -p '输入要恢复的编号（0 取消）：' choice || return 0
    [[ "$choice" =~ ^[1-9][0-9]{0,3}$ ]] && ((choice <= ${#files[@]})) || { echo '已取消。'; return 0; }
    f="${files[$((choice - 1))]}"
  fi
  [[ -f "$f" ]] || fail "找不到备份文件：$f"
  read -r -p '当前数据会被覆盖，确认请输入大写 RESTORE：' answer || return 0
  [[ "$answer" == RESTORE ]] || { echo '已取消。'; return 0; }
  dc down
  keep="$BACKUP_DIR/before-restore-$(date +%Y%m%d-%H%M%S)"
  install -d -m 700 "$keep"
  cp -a "$DIR"/data/bill.sqlite* "$keep"/ 2>/dev/null || true
  rm -f "$DIR/data/bill.sqlite-wal" "$DIR/data/bill.sqlite-shm"
  cp "$f" "$DIR/data/bill.sqlite"
  dc up -d
  healthy || fail "恢复后服务未就绪，原数据保存在 $keep"
  echo "恢复完成，原数据保存在 $keep"
}

install_cron() {
  printf '30 3 * * * root BILL_DIR=%q /bin/bash %q backup >> /var/log/bill-backup.log 2>&1\n' "$DIR" "$DIR/install.sh" > "$CRON_FILE"
  chmod 644 "$CRON_FILE"
  echo "已开启每日 03:30 自动备份，保留 $KEEP_DAYS 天。"
}

# ---------- 安装、更新、卸载 ----------
ask_choice() {
  local prompt="$1"; shift
  local choice option
  while true; do
    read -r -p "$prompt" choice || return 1
    for option in "$@"; do
      [[ "$choice" == "$option" ]] && { printf '%s' "$choice"; return 0; }
    done
    echo '选项无效，请重新输入。' >&2
  done
}

ask_install_options() {
  local choice default
  default=$(state_get DOMAIN); default=${default:-bill.okkk.top}
  say '选择 TLS 验证方式'
  choice=$(ask_choice $'  1. HTTP 验证（域名需已解析到本机）\n  2. Cloudflare API Token（DNS 验证，自动添加解析）\n  0. 退出\n请输入编号：' 0 1 2)
  [[ "$choice" != 0 ]] || exit 0
  if [[ "$choice" == 2 ]]; then
    TLS_MODE=dns
    read -r -s -p '请输入 Cloudflare API Token（需要 Zone:DNS:Edit 权限）：' CF_API_TOKEN; echo
    [[ -n "$CF_API_TOKEN" ]] || fail 'Token 不能为空。'
  else
    TLS_MODE=http
  fi
  read -r -p "请输入域名（直接回车 = $default）：" DOMAIN
  DOMAIN=${DOMAIN:-$default}
}

do_install() {
  PROXY=${PROXY:-caddy}
  TLS_MODE=${TLS_MODE:-$([[ -n "${CF_API_TOKEN:-}" ]] && echo dns || echo http)}
  DOMAIN=${DOMAIN,,}
  if [[ -n "$DOMAIN" ]]; then
    [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail '域名格式不正确（不要带 https:// 和斜杠）。'
    ! grep -rqsF "$DOMAIN" /etc/caddy/conf.d --include='*.caddy' --exclude=bill.caddy ||
      fail "$DOMAIN 已被其他站点使用，请换一个子域名。"
  elif [[ "$PROXY" != other ]]; then
    fail '使用 Caddy / Nginx 时域名不能为空。'
  fi
  install_deps
  docker container inspect bill-app >/dev/null 2>&1 || ! port_busy "$PORT" || fail "端口 $PORT 已被占用。"
  [[ -z "$DOMAIN" || -z "${CF_API_TOKEN:-}" ]] || cf_dns_record || fail 'DNS 解析配置失败。'
  write_files
  say '拉取镜像并启动'
  dc pull || fail "拉取镜像失败。请确认 GitHub 的 release 工作流已成功，且 $IMAGE_REPO 已设为 Public。"
  dc up -d
  healthy || { dc logs --tail 60 || true; fail '服务没有通过健康检查，日志见上。'; }
  [[ "$PROXY" == caddy ]] || remove_caddy_site
  [[ "$PROXY" == nginx ]] || remove_nginx_site
  case "$PROXY" in
    caddy) configure_caddy ;;
    nginx) configure_nginx ;;
  esac
  if [[ "$PROXY" != other ]] && command -v ufw >/dev/null && grep -q '^Status: active' <<<"$(ufw status)"; then
    ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  fi
  save_state
  install_command
  if [[ -t 0 ]]; then
    [[ "$(user_count)" != 0 ]] || create_user
    local ans
    if [[ ! -f "$CRON_FILE" ]]; then
      read -r -p '开启每日自动备份？[Y/n] ' ans || ans=n
      [[ "$ans" =~ ^[Nn]$ ]] || install_cron
    fi
  fi
  say '安装完成'
  show_info
  echo '以后用 root 输入 haobill 打开管理菜单。云厂商安全组需放行 80/443。'
}

do_update() { # $1=版本号，默认 latest
  load_state
  local version="${1:-latest}" old_version old_image
  old_version=$(sed -n 's/^BILL_VERSION=//p' "$ENV_FILE")
  old_image=$(docker inspect -f '{{.Image}}' bill-app 2>/dev/null || true)
  # 给旧镜像打标签，latest 被覆盖后仍能退回
  [[ -z "$old_image" ]] || docker tag "$old_image" "$IMAGE_REPO:rollback"
  backup
  write_files
  set_version "$version"
  say "更新到 $version"
  if ! dc pull; then
    set_version "${old_version:-latest}"; fail '拉取新版本失败，现有服务未改动。'
  fi
  if ! { dc up -d && healthy; }; then
    warn '新版本启动失败，换回旧版本。'
    dc logs --tail 60 || true
    [[ -n "$old_image" ]] || fail '没有可退回的旧版本。'
    set_version rollback
    dc up -d && healthy || fail '旧版本也没有启动成功，请查看日志。'
    fail '更新失败，已换回旧版本。如数据异常，请用菜单里的“恢复”。'
  fi
  save_state
  install_command latest
  say '更新完成'
}

do_uninstall() {
  load_state
  echo '将删除容器、反向代理配置、自动备份任务和 haobill 命令。Docker、Caddy、Nginx 会保留。'
  local answer
  read -r -p '确认卸载请输入大写 DELETE：' answer || return 0
  [[ "$answer" == DELETE ]] || { echo '已取消。'; return 0; }
  backup
  dc down
  remove_caddy_site
  remove_nginx_site
  rm -f "$CRON_FILE"
  ! grep -qs 'haobill-shortcut' "$CMD_FILE" || rm -f "$CMD_FILE"
  read -r -p "账本数据和备份在 $DIR。要一起永久删除请输入大写 PURGE，直接回车则保留：" answer || answer=""
  if [[ "$answer" == PURGE ]]; then rm -rf "$DIR"; echo '已全部删除。'; else echo "数据保留在 $DIR"; fi
}

usage() { sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

main() {
  local action="" arg=""
  while (($#)); do
    case "$1" in
      install|update|backup|restore|user|info|cron|uninstall) action="$1" ;;
      --domain) [[ -n "${2:-}" ]] || fail '--domain 后面要写域名。'; DOMAIN="$2"; shift; action="${action:-install}" ;;
      --local) PROXY=other; action="${action:-install}" ;;
      -h|--help) usage; return 0 ;;
      -*) fail "未知参数：$1" ;;
      *) arg="$1" ;;
    esac
    shift
  done
  [[ $EUID -eq 0 ]] || fail '请使用 root 运行：sudo bash install.sh'
  command -v apt-get >/dev/null || fail '仅支持 Ubuntu / Debian。'
  [[ "$action" != restore || -z "$arg" ]] || arg=$(realpath -m "$arg")

  if [[ -z "$action" || ( "$action" == install && -z "$DOMAIN" && "$PROXY" != other ) ]]; then
    say '好记账 一键部署'
    local choice
    choice=$(ask_choice $'  1. 安装：Caddy（推荐）\n  2. 安装：Nginx\n  3. 安装：其他/自行管理反代\n  4. 一键更新\n  5. 备份数据\n  6. 恢复数据\n  7. 新建账号\n  8. 查看访问信息\n  9. 卸载\n  0. 退出\n请输入编号：' 0 1 2 3 4 5 6 7 8 9) || return 0
    case "$choice" in
      1) action=install; PROXY=caddy ;; 2) action=install; PROXY=nginx ;; 3) action=install; PROXY=other ;;
      4) action=update ;; 5) action=backup ;; 6) action=restore ;; 7) action=user ;; 8) action=info ;; 9) action=uninstall ;;
      *) return 0 ;;
    esac
    [[ "$action" != install ]] || ask_install_options
  fi

  case "$action" in
    install) do_install ;;
    update) do_update "$arg" ;;
    backup) backup ;;
    restore) restore "$arg" ;;
    user) create_user ;;
    info) show_info ;;
    cron) install_command; install_cron ;;
    uninstall) do_uninstall ;;
  esac
}

# 整个脚本读完才执行：更新时覆盖脚本文件也不受影响
main "$@"; exit
