'use strict';
/* 问题反馈：谁都能发，只有 GM 能看；截图和存档的限制；联机局面留底；重启后还在
 * 运行：node server/test/feedback.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

const PORT = 21900 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-feedback-'));
const MASTER = 'gm-feedback-test';
const { seed } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
let srv;
const ok = m => console.log('✓ ' + m);
function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', MASTER, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], { stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(res => { srv.removeAllListeners('exit'); srv.on('exit', res); srv.kill(); });
// 每次换一个来源地址，限速那条单独测
let ip = 0;
async function post(p, body, from = '10.0.0.' + (++ip)) {
  const r = await fetch(BASE + '/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': from }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j;
}
const refused = (p, status) => assert.rejects(p, e => e.status === status);
const list = () => post('feedback/list', { key: MASTER }).then(j => j.items);
const png = 'data:image/png;base64,' + Buffer.from('fake picture').toString('base64');

(async () => {
  try {
    await start();
    const first = await post('feedback', { text: '  点了攻击没反应  ', name: '路人', image: png, where: { page: '对局', round: 3, token: '不该留下', errors: ['x'.repeat(999), '目标不对'] } });
    let [item] = await list();
    assert.equal(item.id, first.id);
    assert.equal(item.text, '点了攻击没反应');
    assert.deepEqual([item.name, item.account, item.done, item.hasImage, item.hasSave], ['路人', false, false, true, false]);
    assert.deepEqual(item.where, { page: '对局', round: '3' });
    assert.equal(item.errors[0].length, 240);
    assert.ok(!('image' in item), '列表里不带图');
    assert.equal((await post('feedback/open', { key: MASTER, id: first.id })).image, png);
    ok('不登录也能发；只留认识的字段；截图点开才取');

    await refused(post('feedback', { text: ' ' }), 400);
    await refused(post('feedback', { text: '图不对', image: 'data:text/html;base64,PGI+' }), 400);
    await refused(post('feedback', { text: '图不对', image: 'https://example.com/a.png' }), 400);
    await refused(post('feedback', { text: '图太大', image: 'data:image/png;base64,' + 'A'.repeat(700e3) }), 400);
    assert.equal((await list()).length, 1);
    ok('空的、不是图片的、太大的都不收');

    const { session } = await post('account/register', { name: '普通人', password: 'secret123' });
    for (const p of ['list', 'open', 'done', 'delete']) {
      await refused(post('feedback/' + p, { id: first.id }), 403);
      await refused(post('feedback/' + p, { id: first.id, key: 'acct.' + session }), 403);
    }
    ok('玩家看不到也动不了别人的反馈');

    const cards = Object.values(seed.cards).filter(c => !c.location).slice(0, 60);
    const solo = await post('solo/draft', { session, cards, config: { seats: 2, packSize: 16 }, seats: [{ name: '普通人' }, { name: '电脑' }] });
    await post('feedback', { text: '轮抓卡住了', name: '冒充别人', session, where: { page: '轮抓', room: solo.id } });
    [item] = await list();
    assert.deepEqual([item.name, item.account, item.hasSave], ['普通人', true, true]);
    const kept = JSON.parse(zlib.gunzipSync(Buffer.from((await post('feedback/open', { key: MASTER, id: item.id })).save, 'base64')));
    assert.equal(kept.kind, 'draft');
    assert.equal(kept.state.seats.length, 2);
    assert.ok(!JSON.stringify(kept).includes(solo.token), '存档里没有入座凭证');
    ok('登录后用账号名；联机的局面留了一份，不带凭证');

    await post('feedback/done', { key: MASTER, id: first.id, done: true });
    await stop(); await start();
    const after = await list();
    assert.deepEqual(after.map(x => x.done), [false, true]);
    assert.equal((await post('feedback/open', { key: MASTER, id: first.id })).image, png);
    await post('feedback/delete', { key: MASTER, id: first.id });
    await refused(post('feedback/open', { key: MASTER, id: first.id }), 404);
    assert.equal((await list()).length, 1);
    ok('标记处理、删除都生效，重启后还在');

    for (let i = 0; i < 10; i++) await post('feedback', { text: '刷屏 ' + i }, '10.9.9.9');
    await refused(post('feedback', { text: '刷屏' }, '10.9.9.9'), 429);
    ok('同一个人一小时最多 10 条');

    for (let i = 0; i < 195; i++) await post('feedback', { text: '很多 ' + i });
    const full = await list();
    assert.equal(full.length, 200);
    assert.equal(full[0].text, '很多 194');
    ok('最多留 200 条，先丢最早的');
    const heavy = { image: 'data:image/png;base64,' + 'A'.repeat(570e3), save: 'A'.repeat(880e3) };
    for (let i = 0; i < 30; i++) await post('feedback', { text: '很大 ' + i, ...heavy });
    const capped = await list();
    assert.ok(capped.reduce((n, x) => n + x.size, 0) <= 40e6, '总大小封顶');
    assert.equal(capped[0].text, '很大 29');
    ok('截图和存档合计最多 40 MB');
    console.log('\n反馈测试全部通过');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { await stop(); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* Windows 上文件可能还没松开 */ } }
})();
