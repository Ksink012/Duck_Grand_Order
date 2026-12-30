#!/usr/bin/env bash
# 圣杯杀·时缝之战 一键部署（Ubuntu 22.04 / 24.04，也适用于 Debian 12）
# 用法：在解压后的项目文件夹里运行
#   sudo bash deploy/install.sh              # 用服务器IP访问
#   sudo bash deploy/install.sh 你的域名      # 用域名访问（之后可以再配 HTTPS）
# 重复运行就是“更新”：只替换程序文件，GM密码和存档都保留。
set -euo pipefail

DOMAIN="${1:-_}"
APP_DIR=/opt/shengbeisha
DATA_DIR=/var/lib/shengbeisha
ENV_FILE=/etc/shengbeisha.env
SVC=shengbeisha
NODE_MAJOR=24
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(id -u)" = 0 ] || { echo "请用 sudo 运行"; exit 1; }
[ -f "$SRC_DIR/index.html" ] && [ -f "$SRC_DIR/server/server.js" ] || { echo "请在解压后的项目文件夹里运行（要有 index.html 和 server/）"; exit 1; }

echo "== 1/5 安装 nginx =="
if ! command -v nginx >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y && apt-get install -y nginx curl xz-utils ca-certificates
fi

echo "== 2/5 安装 Node.js ${NODE_MAJOR}（国内镜像优先，失败再用官方源）=="
need_node=1
if command -v node >/dev/null; then
  v=$(node -p 'process.versions.node'); maj=${v%%.*}; rest=${v#*.}; min=${rest%%.*}
  if [ "$maj" -gt 22 ] || { [ "$maj" -eq 22 ] && [ "$min" -ge 13 ]; }; then need_node=0; echo "已有 Node $v，跳过"; fi
fi
if [ $need_node = 1 ]; then
  case "$(uname -m)" in x86_64) ARCH=x64;; aarch64|arm64) ARCH=arm64;; *) echo "不支持的CPU架构 $(uname -m)"; exit 1;; esac
  ok=0
  for BASE in https://npmmirror.com/mirrors/node https://nodejs.org/dist; do
    SUMS=$(curl -fsSL --retry 3 --connect-timeout 10 "$BASE/latest-v${NODE_MAJOR}.x/SHASUMS256.txt" || true)
    FILE=$(echo "$SUMS" | grep -oE "node-v[0-9.]+-linux-${ARCH}\.tar\.xz" | head -1 || true)
    [ -n "$FILE" ] || continue
    TMP=$(mktemp -d)
    if curl -fL --retry 3 --connect-timeout 10 -o "$TMP/$FILE" "$BASE/latest-v${NODE_MAJOR}.x/$FILE" \
       && (cd "$TMP" && echo "$SUMS" | grep " $FILE\$" | sha256sum -c -); then
      DIR=/opt/${FILE%.tar.xz}
      rm -rf "$DIR" && tar -xJf "$TMP/$FILE" -C /opt
      ln -sf "$DIR/bin/node" /usr/local/bin/node
      ok=1; rm -rf "$TMP"; break
    fi
    rm -rf "$TMP"
  done
  [ $ok = 1 ] || { echo "Node.js 下载失败，请检查网络后重试"; exit 1; }
  echo "已安装 Node $(node -v)"
fi

echo "== 3/5 复制程序文件 =="
id -u "$SVC" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$SVC"
mkdir -p "$APP_DIR" "$DATA_DIR"
rm -rf "$APP_DIR/server" "$APP_DIR/assets" "$APP_DIR/engine" "$APP_DIR/client"
cp "$SRC_DIR/index.html" "$APP_DIR/"
[ -f "$SRC_DIR/review.html" ] && cp "$SRC_DIR/review.html" "$APP_DIR/"
[ -f "$SRC_DIR/deduce.html" ] && cp "$SRC_DIR/deduce.html" "$APP_DIR/"
[ -f "$SRC_DIR/tutorial.html" ] && cp "$SRC_DIR/tutorial.html" "$APP_DIR/"
cp -r "$SRC_DIR/server" "$APP_DIR/"
[ -d "$SRC_DIR/engine" ] && cp -r "$SRC_DIR/engine" "$APP_DIR/"
[ -d "$SRC_DIR/assets" ] && cp -r "$SRC_DIR/assets" "$APP_DIR/"
if [ -d "$SRC_DIR/client/dist" ]; then mkdir -p "$APP_DIR/client" && cp -r "$SRC_DIR/client/dist" "$APP_DIR/client/"; fi
chown -R root:root "$APP_DIR"
chown -R "$SVC:$SVC" "$DATA_DIR" && chmod 750 "$DATA_DIR"

if [ ! -f "$ENV_FILE" ]; then
  GM=$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')
  cat > "$ENV_FILE" <<EOF
GM_KEY=$GM
PORT=8080
HOST=127.0.0.1
DATA_DIR=$DATA_DIR
EOF
  chmod 600 "$ENV_FILE"
  echo "已生成GM密码（保存在 $ENV_FILE）"
fi

echo "== 4/5 配置开机自启（systemd）=="
cp "$SRC_DIR/deploy/shengbeisha.service" /etc/systemd/system/$SVC.service
systemctl daemon-reload
systemctl enable $SVC >/dev/null
systemctl restart $SVC
# 每天北京时间 4:30 备份存档到 /var/backups/shengbeisha，保留 30 天（只有 root 和 shengbeisha 能看）
mkdir -p /var/backups/shengbeisha && chown $SVC:$SVC /var/backups/shengbeisha && chmod 750 /var/backups/shengbeisha
cp "$SRC_DIR/deploy/shengbeisha-backup.service" "$SRC_DIR/deploy/shengbeisha-backup.timer" /etc/systemd/system/
install -m 755 "$SRC_DIR/deploy/restore.sh" /usr/local/sbin/shengbeisha-restore   # 恢复：sudo shengbeisha-restore 备份文件名
systemctl daemon-reload
systemctl enable --now shengbeisha-backup.timer >/dev/null

echo "== 5/5 配置 nginx =="
sed "s/__DOMAIN__/$DOMAIN/" "$SRC_DIR/deploy/nginx.conf" > /etc/nginx/sites-available/$SVC.conf
ln -sf /etc/nginx/sites-available/$SVC.conf /etc/nginx/sites-enabled/$SVC.conf
[ "$DOMAIN" = "_" ] && rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

sleep 1
if curl -fsS http://127.0.0.1:8080/api/health >/dev/null; then
  IP=$(curl -fsS --connect-timeout 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')
  echo
  echo "部署完成！"
  [ "$DOMAIN" = "_" ] && echo "访问地址：http://$IP/" || echo "访问地址：http://$DOMAIN/"
  echo "GM密码：$(grep '^GM_KEY=' $ENV_FILE | cut -d= -f2)"
  echo "查看日志：journalctl -u $SVC -f"
else
  echo "服务没有正常启动，看日志：journalctl -u $SVC -n 50"; exit 1
fi
