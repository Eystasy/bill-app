#!/usr/bin/env bash
# 拾光记账一键安装 / 升级 / 备份 / 恢复（Ubuntu 24.04 + Docker + 宿主机 Caddy）
# 用法：
#   bash <(curl -fsSL https://raw.githubusercontent.com/Eystasy/bill-app/main/deploy/install.sh)
#   bash /opt/billapp/install.sh [install | update <版本> | backup | restore <文件> | cron]
# 说明：脚本会修改系统配置（/etc/caddy/conf.d/bill.caddy、可选 cron），建议先下载看一遍再执行。
#       重复运行 install 不覆盖 .env 和数据；只新增 Caddy conf.d 站点，不动现有站点。
set -Eeuo pipefail
DIR=${BILL_DIR:-/opt/billapp}
DOMAIN=${DOMAIN:-bill.okkk.top}
RAW=${BILL_RAW:-https://raw.githubusercontent.com/Eystasy/bill-app/main/deploy}
PORT=8720
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

[[ $EUID -eq 0 ]] || { echo "请用 root 运行"; exit 1; }
command -v docker >/dev/null || { echo "需要 Docker"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "需要 Docker Compose 插件"; exit 1; }
mkdir -p "$DIR/data" "$DIR/backup"
cd "$DIR"
# 先下载到临时文件再改名，避免覆盖正在运行的脚本；下载失败不影响备份和恢复
curl -fsSL "$RAW/install.sh" -o install.sh.new 2>/dev/null && mv install.sh.new install.sh || true
chmod +x install.sh 2>/dev/null || true

health_check() {
  for _ in $(seq 1 60); do
    curl -fsS "127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "健康检查失败，最近日志："
  docker compose logs --tail 80 || true
  return 1
}

backup() {
  [[ -f data/bill.sqlite ]] || { echo "尚无数据库，跳过备份"; return 0; }
  local stamp file
  stamp=$(date +%Y%m%d-%H%M%S)
  file="backup/bill-$stamp.sqlite"
  if docker compose ps --status running app 2>/dev/null | grep -q app; then
    # 容器在线时用 SQLite 在线备份，不停机、不拷 WAL 半成品
    docker compose exec -T app python -c "
import sqlite3
s = sqlite3.connect('/app/data/bill.sqlite')
d = sqlite3.connect('/app/data/backup-$stamp.sqlite')
s.backup(d); d.close(); s.close()
"
    mv "data/backup-$stamp.sqlite" "$file"
  else
    cp data/bill.sqlite "$file"
  fi
  # 完整性校验（宿主机有 python3 时）
  if command -v python3 >/dev/null; then
    python3 -c "
import sqlite3, sys
r = sqlite3.connect('$file').execute('PRAGMA integrity_check').fetchone()[0]
sys.exit(0 if r == 'ok' else 1)
" || { echo "备份完整性校验失败：$file"; return 1; }
  fi
  echo "已备份：$DIR/$file"
  # 清理过期备份
  find backup -maxdepth 1 -name 'bill-*.sqlite' -mtime +"$BACKUP_KEEP_DAYS" -delete 2>/dev/null || true
}

install_cron() {
  if curl -fsSL "$RAW/bill-backup.cron" -o /etc/cron.d/bill-backup 2>/dev/null; then
    chmod 644 /etc/cron.d/bill-backup
    echo "已安装每日备份 cron（03:30，保留 ${BACKUP_KEEP_DAYS} 天）：/etc/cron.d/bill-backup"
  else
    echo "cron 文件下载失败，可手动创建 /etc/cron.d/bill-backup："
    echo "30 3 * * * root /bin/bash $DIR/install.sh backup >> /var/log/bill-backup.log 2>&1"
  fi
}

install_app() {
  curl -fsSL "$RAW/docker-compose.yml" -o docker-compose.yml
  if [[ ! -f .env ]]; then
    umask 077
    cat > .env <<ENV
DB_PATH=/app/data/bill.sqlite
ALLOWED_ORIGINS=capacitor://localhost,http://tauri.localhost
COOKIE_SECURE=true
AI_BASE_URL=
AI_API_KEY=
AI_MODEL=
ENV
    chmod 600 .env
    echo "已生成 $DIR/.env（AI 三项可稍后填写，填完 docker compose up -d 重启生效）"
  fi
  docker compose pull || { echo "拉取镜像失败：请确认 GitHub 上 release 已构建成功，且 bill-app 镜像包已设为 Public"; return 1; }
  docker compose up -d
  health_check || return 1

  if command -v caddy >/dev/null; then
    mkdir -p /etc/caddy/conf.d
    touch /etc/caddy/Caddyfile
    grep -q 'conf\.d/' /etc/caddy/Caddyfile || printf '\nimport conf.d/*.caddy\n' >> /etc/caddy/Caddyfile
    cat > /etc/caddy/conf.d/bill.caddy <<CADDY
$DOMAIN {
	encode zstd gzip
	request_body {
		max_size 2MB
	}
	reverse_proxy 127.0.0.1:$PORT {
		flush_interval -1
	}
}
CADDY
    caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile
    systemctl reload caddy 2>/dev/null || caddy reload --config /etc/caddy/Caddyfile || true
    echo "Caddy 站点已写入 /etc/caddy/conf.d/bill.caddy（未改动其他站点）"
  else
    echo "未检测到 Caddy：请把 $DOMAIN 反代到 127.0.0.1:$PORT（需支持 WebSocket，请求体上限建议 2MB）"
  fi

  # 每日备份 cron：环境变量 INSTALL_BACKUP_CRON=1 直接装；交互终端则询问
  if [[ "${INSTALL_BACKUP_CRON:-}" == "1" ]]; then
    install_cron
  elif [[ -t 0 ]]; then
    read -r -p "安装每日自动备份 cron？[y/N] " ans
    [[ "$ans" =~ ^[Yy]$ ]] && install_cron || echo "跳过 cron（之后可运行：bash $DIR/install.sh cron）"
  fi

  echo
  echo "安装完成：https://$DOMAIN"
  echo "首次使用请创建管理员账号（之后在网页里生成邀请码给家人）："
  echo "  cd $DIR && docker compose exec app python -m app.cli create-user 用户名"
  echo "升级：bash $DIR/install.sh update <版本>   备份：bash $DIR/install.sh backup"
}

set_version() {
  touch .env
  sed -i '/^BILL_VERSION=/d' .env
  echo "BILL_VERSION=$1" >> .env
}

update_app() { # $1=版本号，如 v1.0.1
  [[ -n "${1:-}" ]] || { echo "请指定版本号，如：install.sh update v1.0.1"; exit 1; }
  local old
  old=$(sed -n 's/^BILL_VERSION=//p' .env 2>/dev/null || true)
  backup
  set_version "$1"
  if ! install_app; then
    echo "更新失败，退回 ${old:-latest}（数据库结构有变化时请同时恢复升级前备份）"
    set_version "${old:-latest}"
    docker compose pull || true
    docker compose up -d || true
    exit 1
  fi
  echo "已升级到 $1"
}

restore() { # $1=备份文件
  [[ -f "${1:-}" ]] || { echo "请指定备份文件，现有备份："; ls -1 backup/ 2>/dev/null || true; exit 1; }
  read -r -p "将覆盖当前数据，输入 RESTORE 确认：" a
  [[ $a == RESTORE ]] || { echo "已取消"; exit 0; }
  local src keep
  src=$(realpath "$1")
  docker compose down || true
  # 停机后直接复制当前库，即使应用已无法启动也能留底
  keep="backup/before-restore-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$keep"
  cp data/bill.sqlite* "$keep"/ 2>/dev/null || true
  rm -f data/bill.sqlite-wal data/bill.sqlite-shm
  cp "$src" data/bill.sqlite
  docker compose up -d
  health_check
  echo "恢复完成（恢复前数据保留在 $DIR/$keep）"
}

case "${1:-install}" in
  install) install_app ;;
  update)  update_app "${2:-}" ;;
  backup)  backup ;;
  cron)    install_cron ;;
  restore)
    f=${2:-}
    [[ $f == /* ]] || f="$OLDPWD/$f"
    restore "$f"
    ;;
  *) echo "用法: install.sh [install | update <版本> | backup | restore <文件> | cron]"; exit 1 ;;
esac
