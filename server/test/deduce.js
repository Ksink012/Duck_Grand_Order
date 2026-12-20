'use strict';
/* 轮抓推演台回归测试
 *  - deduce.html 解析器：新版 TXT / 新版 JSON / 旧版 TXT
 *  - 服务器路由：/deduce、/deduce.html，首页与回顾页入口
 * 运行：node server/test/deduce.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..', '..');
const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-deduce-'));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', 'deduce-key', '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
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
  const html = fs.readFileSync(path.join(ROOT, 'deduce.html'), 'utf8');
  const m = html.match(/<script id="deduce-parser">([\s\S]*?)<\/script>/);
  assert.ok(m, 'deduce.html 应包含 deduce-parser 脚本');
  const ctx = { globalThis: null };
  ctx.globalThis = ctx;
  vm.runInNewContext(m[1], ctx, { filename: 'deduce.html#deduce-parser' });
  assert.ok(ctx.DeduceParser && typeof ctx.DeduceParser.parsePackLog === 'function', 'DeduceParser 应导出 parsePackLog');
  return ctx.DeduceParser.parsePackLog;
}

const sampleTxt = `包记录 · 推演测试房
座位：2. 玩家甲
共 2 抓 · 4 张 · 有效高稀有度 ★1 张
导出时间：2026/12/20 21:30:00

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
第 2 抓  ·  1 张  ·  有效高稀有度 ★0
════════════════════════════════════════
1. 普通技能  [技能]  角色：A  出处：B
   正文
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

const sampleOld = `包记录 · 6. 澪
共 1 抓 · 导出时间 2026/12/19 10:00:00

===== 第 1 抓（2 张 · 有效高稀有度 1 张）=====

★ 【旧卡】 技能 · 角色甲 · 出处甲 [高稀有度]
  旧正文
【普通卡】 宝具 · 角色乙 · 出处乙
  旧正文2
`;

(async () => {
  const parse = loadParser();

  const t = parse(sampleTxt, '包记录_2号_玩家甲.txt');
  assert.equal(t.seat, 2);
  assert.equal(t.player, '玩家甲');
  assert.equal(t.roomName, '推演测试房');
  assert.equal(t.exportTime, '2026/12/20 21:30:00');
  assert.equal(t.rounds.length, 2);
  assert.equal(t.rounds[0].r, 1);
  assert.equal(t.rounds[0].declaredCount, 3);
  assert.equal(t.rounds[0].declaredHR, 1);
  assert.equal(t.rounds[0].items.length, 3);
  assert.equal(t.rounds[0].items[0].name, '裂空审判');
  assert.equal(t.rounds[0].items[0].char, '爱丽丝');
  assert.equal(t.rounds[0].items[0].work, '060-神魔交锋');
  assert.equal(t.rounds[0].items[0].rarity, true);
  assert.equal(t.rounds[0].items[0].kind, '技能');
  assert.ok(t.rounds[0].items[0].effect.includes('裂空审判·极'));
  assert.equal(t.rounds[0].items[1].kind, '宝具');
  assert.equal(t.rounds[0].items[1].char, '某某');
  assert.equal(t.rounds[0].items[2].name, '无角色技能');
  assert.equal(t.rounds[0].items[2].char, '未知角色');
  assert.equal(t.rounds[1].items[0].rarity, false);
  assert.equal(t.rounds[1].items[0].char, 'A');
  assert.equal(t.warnings.length, 0);

  const j = parse(sampleJson, '任意文件名.json');
  assert.equal(j.seat, 1);
  assert.equal(j.player, '玩家J');
  assert.equal(j.roomName, '房间J');
  assert.equal(j.rounds.length, 1);
  assert.equal(j.rounds[0].items.length, 2);
  assert.equal(j.rounds[0].items[0].rarity, false);
  assert.equal(j.rounds[0].items[1].kind, '宝具');
  assert.equal(j.rounds[0].items[1].rarity, true);
  assert.equal(j.rounds[0].items[1].char, '未知角色');

  const jNoSeat = parse(JSON.stringify({ rounds: [{ pickNo: 1, cards: [{ name: 'X', type: '技能', body: 'y' }] }] }), '包记录_3号_某人.json');
  assert.equal(jNoSeat.seat, 3);
  assert.equal(jNoSeat.rounds[0].items[0].name, 'X');

  const o = parse(sampleOld, '轮抓记录.txt');
  assert.equal(o.seat, 6);
  assert.equal(o.player, '澪');
  assert.equal(o.rounds.length, 1);
  assert.equal(o.rounds[0].items.length, 2);
  assert.equal(o.rounds[0].items[0].name, '旧卡');
  assert.equal(o.rounds[0].items[0].char, '角色甲');
  assert.equal(o.rounds[0].items[0].work, '出处甲');
  assert.equal(o.rounds[0].items[0].rarity, true);
  assert.equal(o.rounds[0].items[1].kind, '宝具');
  assert.equal(o.rounds[0].items[1].rarity, false);
  assert.ok(o.rounds[0].items[0].effect.includes('旧正文'));

  assert.throws(() => parse('<html><body>包记录</body></html>'), /可视化 HTML 包记录/);

  await start();
  const r = await fetch(BASE + '/deduce');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.ok(html.includes('轮抓推演台') && html.includes('id="deduce-parser"') && html.includes('href="review.html"') && html.includes('href="index.html"'), '/deduce 应返回完整推演台页面');
  const etag = r.headers.get('etag');
  assert.ok(etag, '/deduce 应返回 ETag');
  assert.equal((await fetch(BASE + '/deduce', { headers: { 'If-None-Match': etag } })).status, 304);
  const r2 = await fetch(BASE + '/deduce.html');
  assert.equal(r2.status, 200);
  assert.ok((await r2.text()).includes('DeduceParser'));
  const homeHtml = await (await fetch(BASE + '/')).text();
  assert.ok(homeHtml.includes('href="deduce.html"') && homeHtml.includes('轮抓推演'), '首页顶栏应有轮抓推演入口');
  const reviewHtml = await (await fetch(BASE + '/review')).text();
  assert.ok(reviewHtml.includes('href="deduce.html"'), '回顾页顶栏应有推演入口');

  console.log('✓ 轮抓推演台：新版 TXT / JSON / 旧版解析均通过，/deduce 路由与首页/回顾入口正常');
  await stop();
  process.exit(0);
})().catch(async e => {
  console.error('FAILED', e.stack || e);
  try { await stop(); } catch (err) { /* */ }
  process.exit(1);
});