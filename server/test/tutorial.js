'use strict';
/* 战斗教程页回归测试
 *  - 服务器路由：/tutorial、/tutorial.html 可访问，截图都能取到
 *  - 首页有入口，部署脚本带上了这一页（缺了它服务器起不来）
 * 运行：node server/test/tutorial.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..', '..');
const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-tutorial-'));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', 'tutorial-key', '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(r => { srv.removeAllListeners('exit'); srv.on('exit', r); srv.kill('SIGTERM'); setTimeout(() => { try { srv.kill('SIGKILL'); } catch (e) { /* */ } r(); }, 3000); });

(async () => {
  await start();
  const page = await fetch(BASE + '/tutorial');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('战斗教程'), '/tutorial 应返回教程页');
  const etag = page.headers.get('etag');
  assert.equal((await fetch(BASE + '/tutorial', { headers: { 'If-None-Match': etag } })).status, 304);
  assert.equal(await (await fetch(BASE + '/tutorial.html')).text(), html);

  const images = [...new Set([...html.matchAll(/<img src="([^"]+)"/g)].map(m => m[1]))];
  assert.ok(images.length > 20, '教程应有配图');
  assert.ok(!html.includes('data:image'), '截图应是单独的文件，不塞在网页里');
  for (const src of images) {
    const r = await fetch(new URL(src, BASE + '/tutorial'));
    assert.equal(r.status, 200, src + ' 取不到');
    assert.equal(r.headers.get('content-type'), 'image/webp');
    await r.arrayBuffer();
  }
  const files = fs.readdirSync(path.join(ROOT, 'assets', 'tutorial')).map(f => 'assets/tutorial/' + f);
  assert.deepEqual(files.filter(f => !images.includes(f)), [], '有没用到的截图');
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes(`id="${id}"`), '目录指向的章节不存在：' + id);

  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.ok(read('client/src/ui/lobby/LobbyScreen.tsx').includes('href="/tutorial"'), '首页应有教程入口');
  assert.ok(/tar .*\btutorial\.html\b/.test(read('deploy/pack.ps1')), '打包脚本要带上 tutorial.html');
  assert.ok(read('deploy/install.sh').includes('cp "$SRC_DIR/tutorial.html"'), '安装脚本要复制 tutorial.html');

  console.log(`✓ 战斗教程：/tutorial 路由、${images.length} 张截图、首页入口和部署脚本正常`);
  await stop();
  process.exit(0);
})().catch(async e => {
  console.error('FAILED', e.stack || e);
  try { await stop(); } catch (err) { /* */ }
  process.exit(1);
});
