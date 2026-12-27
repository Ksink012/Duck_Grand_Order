#!/usr/bin/env bash
# 从备份恢复存档（部署时装成了 shengbeisha-restore 命令）：sudo shengbeisha-restore game-20261227-0430.db.gz
# 会先停服务，把现在的存档挪到 /var/lib/shengbeisha/before-restore-时间/，再换上备份，然后启动。
set -euo pipefail
BK_DIR=/var/backups/shengbeisha
DATA_DIR=/var/lib/shengbeisha
SVC=shengbeisha
[ "$(id -u)" = 0 ] || { echo "请用 sudo 运行"; exit 1; }
if [ $# -lt 1 ]; then echo "用法：sudo shengbeisha-restore 备份文件名"; echo "现有备份："; ls -1t "$BK_DIR" | head -40; exit 1; fi
F="$1"; [ -f "$F" ] || F="$BK_DIR/$1"
[ -f "$F" ] || { echo "找不到备份 $1"; exit 1; }
gzip -t "$F" || { echo "备份文件坏了：$F"; exit 1; }
OLD="$DATA_DIR/before-restore-$(date +%Y%m%d-%H%M%S)"
systemctl stop $SVC
mkdir -p "$OLD"
for x in game.db game.db-wal game.db-shm; do [ -f "$DATA_DIR/$x" ] && mv "$DATA_DIR/$x" "$OLD/"; done
gunzip -c "$F" > "$DATA_DIR/game.db"
chown -R $SVC:$SVC "$DATA_DIR"
systemctl start $SVC
sleep 2
curl -fsS http://127.0.0.1:8080/api/health && echo && echo "已恢复 $(basename "$F")；原来的存档在 $OLD"
