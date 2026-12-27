'use strict';
/* 存档备份：给 game.db 拍一份快照（服务器运行中也安全），压缩后放进备份目录，只留最近 N 天
 *   node server/tools/backup.js [--data /var/lib/shengbeisha] [--out /var/backups/shengbeisha] [--keep 30]
 * 服务器上由 systemd 定时器每天跑一次（deploy/shengbeisha-backup.timer），以 shengbeisha 用户身份运行，
 * 这样不会在存档目录里留下 root 的文件。
 * 恢复：sudo shengbeisha-restore 备份文件名 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const DATA = arg('data', process.env.DATA_DIR || '/var/lib/shengbeisha');
const OUT = arg('out', '/var/backups/shengbeisha');
const KEEP = Math.max(1, +arg('keep', 30));
const src = path.join(DATA, 'game.db');
if (!fs.existsSync(src)) { console.error('找不到存档 ' + src); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });

const pad = n => String(n).padStart(2, '0');
const d = new Date(Date.now() + 8 * 3600e3); // 文件名用北京时间
const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
const tmp = path.join(OUT, `.game-${stamp}.db`);
const dst = path.join(OUT, `game-${stamp}.db.gz`);

// VACUUM INTO：在一个读事务里把整个库写成一个新文件，正在进行的写入不会让快照变成半截
fs.rmSync(tmp, { force: true });
const db = new DatabaseSync(src);
db.exec('PRAGMA busy_timeout=10000');
db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
db.close();

// 检查快照能打开、没坏，顺便数一下里面有什么
const chk = new DatabaseSync(tmp, { readOnly: true });
const ok = chk.prepare('PRAGMA integrity_check').get();
const counts = chk.prepare('SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind').all();
chk.close();
if (Object.values(ok)[0] !== 'ok') { fs.rmSync(tmp, { force: true }); console.error('快照校验失败：' + JSON.stringify(ok)); process.exit(1); }

fs.writeFileSync(dst + '.part', zlib.gzipSync(fs.readFileSync(tmp), { level: 9 }));
fs.renameSync(dst + '.part', dst);
fs.rmSync(tmp, { force: true });

// 只留最近 KEEP 天（按文件名里的日期；同一天多份都留着）
const files = fs.readdirSync(OUT).filter(f => /^game-\d{8}-\d{4}\.db\.gz$/.test(f)).sort();
const days = [...new Set(files.map(f => f.slice(5, 13)))];
const cut = days.slice(0, Math.max(0, days.length - KEEP));
for (const f of files) if (cut.includes(f.slice(5, 13))) fs.rmSync(path.join(OUT, f));

const kb = Math.round(fs.statSync(dst).size / 1024);
console.log(`备份完成 ${path.basename(dst)}（${kb} KB）：${counts.map(c => c.kind + ' ' + c.n).join('，')}；共保留 ${days.length - cut.length} 天`);
