'use strict';
/* 轮抓回顾独立功能回归测试
 *  - review.html 里的包记录解析器：新版 TXT / 新版 JSON / 旧版 TXT
 *  - 服务器路由：/review、/review.html 可访问，首页带入口链接
 * 运行：node server/test/review.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..', '..');
const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-review-'));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', 'review-key', '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(r => { srv.removeAllListeners('exit'); srv.on('exit', r); srv.kill('SIGTERM'); setTimeout(() => { try { srv.kill('SIGKILL'); } catch (e) { /* */ } r(); }, 3000); });

function loadParser() {
  const html = fs.readFileSync(path.join(ROOT, 'review.html'), 'utf8');
  const m = html.match(/<script id="pack-parser">([\s\S]*?)<\/script>/);
  assert.ok(m, 'review.html 应包含 pack-parser 脚本');
  const ctx = { globalThis: null };
  ctx.globalThis = ctx;
  vm.runInNewContext(m[1], ctx, { filename: 'review.html#pack-parser' });
  assert.ok(ctx.PackParser && typeof ctx.PackParser.parsePackLog === 'function', 'PackParser 应导出 parsePackLog');
  return ctx.PackParser.parsePackLog;
}

const sampleTxt = `包记录 · 测试房间
座位：2. 玩家甲
共 2 抓 · 5 张 · 有效高稀有度 ★2 张
导出时间：2026/12/20 12:00:00

════════════════════════════════════════
第 1 抓  ·  3 张  ·  有效高稀有度 ★1
════════════════════════════════════════
1. ★ 裂空审判  [技能]  角色：爱丽丝  出处：060-神魔交锋  ★ 高稀有度
   第一段【裂空审判·极】
   第二段
   
2. 宝具测试  [宝具]  角色：某某
   宝具正文

3. 无角色技能  [技能]
   正文三

════════════════════════════════════════
第 2 抓  ·  2 张  ·  有效高稀有度 ★1
════════════════════════════════════════
1. 高稀技能  [技能]  角色：A  出处：B  ★ 高稀有度
   正文
2. 普通技能  [技能]
   正文2
`;

const sampleJson = JSON.stringify({
  format: 'duck-pack-log', version: 1, exportedAt: '2026-12-20T04:00:00.000Z',
  roomName: '房间J', seat: 1, seatName: '玩家J', roundCount: 1,
  rounds: [{
    pickNo: 1, count: 2, rareCount: 1, cards: [
      { id: 'a', name: '卡A', type: '技能', character: 'C', source: 'S', body: '正文A', hr: true, rare: false },
      { id: 'b', name: '卡B', type: 'noble', character: '', source: '', body: '正文B', hr: true, rare: true },
    ],
  }],
});

const sampleOld = `包记录 · 旧版玩家
共 1 抓 · 导出时间 2026/12/19 10:00:00

===== 第 1 抓（2 张 · 有效高稀有度 1 张）=====

★ 【旧卡】 技能 · 角色甲 · 出处甲 [高稀有度]
  旧正文
【普通卡】 技能 · 角色乙 · 出处乙
  旧正文2
`;

(async () => {
  const parse = loadParser();

  const t = parse(sampleTxt);
  assert.equal(t.roomName, '测试房间');
  assert.equal(t.player, '玩家甲');
  assert.equal(t.seatNo, 2);
  assert.equal(t.exportTime, '2026/12/20 12:00:00');
  assert.equal(t.declaredPicks, 2);
  assert.equal(t.picks.length, 2);
  assert.equal(t.picks[0].no, 1);
  assert.equal(t.picks[0].count, 3);
  assert.equal(t.picks[0].effectiveHR, 1);
  assert.equal(t.picks[0].cards.length, 3);
  assert.equal(t.picks[0].cards[0].name, '裂空审判');
  assert.equal(t.picks[0].cards[0].type, '技能');
  assert.equal(t.picks[0].cards[0].character, '爱丽丝');
  assert.equal(t.picks[0].cards[0].source, '060-神魔交锋');
  assert.equal(t.picks[0].cards[0].rare, true);
  assert.equal(t.picks[0].cards[0].body, '第一段【裂空审判·极】\n第二段');
  assert.equal(t.picks[0].cards[1].type, '宝具');
  assert.equal(t.picks[0].cards[1].character, '某某');
  assert.equal(t.picks[0].cards[1].source, '');
  assert.equal(t.picks[0].cards[2].name, '无角色技能');
  assert.equal(t.picks[0].cards[2].character, '');
  assert.equal(t.picks[1].cards[0].name, '高稀技能');
  assert.equal(t.picks[1].cards[0].character, 'A');
  assert.equal(t.picks[1].cards[0].source, 'B');
  assert.equal(t.picks[1].cards[0].rare, true);
  assert.equal(t.picks[1].cards[1].rare, false);

  const j = parse(sampleJson);
  assert.equal(j.roomName, '房间J');
  assert.equal(j.player, '玩家J');
  assert.equal(j.seatNo, 1);
  assert.equal(j.picks.length, 1);
  assert.equal(j.picks[0].effectiveHR, 1);
  assert.equal(j.picks[0].cards[0].rare, false);
  assert.equal(j.picks[0].cards[0].hr, true);
  assert.equal(j.picks[0].cards[1].type, '宝具');
  assert.equal(j.picks[0].cards[1].rare, true);

  const o = parse(sampleOld);
  assert.equal(o.player, '旧版玩家');
  assert.equal(o.roomName, '');
  assert.equal(o.picks.length, 1);
  assert.equal(o.picks[0].effectiveHR, 1);
  assert.equal(o.picks[0].cards[0].hr, true);

  assert.throws(() => parse('<html><body>包记录</body></html>'), /可视化 HTML 包记录/);

  await start();
  const r1 = await fetch(BASE + '/review');
  assert.equal(r1.status, 200);
  const html1 = await r1.text();
  assert.ok(html1.includes('轮抓回顾') && html1.includes('id="pack-parser"') && html1.includes('href="index.html"'), '/review 应返回完整回顾页面');
  const etag = r1.headers.get('etag');
  assert.ok(etag, '/review 应返回 ETag');
  const r304 = await fetch(BASE + '/review', { headers: { 'If-None-Match': etag } });
  assert.equal(r304.status, 304);
  const r2 = await fetch(BASE + '/review.html');
  assert.equal(r2.status, 200);
  assert.ok((await r2.text()).includes('PackParser'));
  const home = await fetch(BASE + '/');
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.ok(homeHtml.includes('href="review.html"') && homeHtml.includes('轮抓回顾'), '首页顶栏应有轮抓回顾入口');

  console.log('✓ 轮抓回顾：新版 TXT / JSON / 旧版解析均通过，/review 路由与首页入口正常');
  await stop();
  process.exit(0);
})().catch(async e => {
  console.error('FAILED', e.stack || e);
  try { await stop(); } catch (err) { /* */ }
  process.exit(1);
});