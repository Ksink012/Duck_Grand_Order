'use strict';
/* 我的卡：账号里存幻身卡＋篡者卡，改名、删除、重启后还在，用存的卡开小对战
 * 运行：node server/test/mycards.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 19800 + Math.floor(Math.random() * 150);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-mycards-'));
const { seed, R } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
let srv;
const ok = m => console.log('✓ ' + m);

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', 'gm-mycards', '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(res => { srv.removeAllListeners('exit'); srv.on('exit', res); srv.kill(); });
let cid = 0;
async function post(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cid: 'mc' + (++cid) }, body)) });
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j;
}
const rejects = (p, re) => assert.rejects(p, e => re.test(e.message));

const lib = Object.values(seed.cards).filter(c => !c.location);
const cls = R.classes[0];
const servant = (k, n = 5) => ({ trueName: '测试' + k, cls: cls.id, attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 },
  abilities: cls.abilities.map(a => ({ name: a.name, body: a.text, type: 'class' })).concat(lib.slice(k * n, k * n + n).map(c => ({ name: c.name, body: c.body, type: c.type, character: c.character }))) });

(async () => {
  try {
    await start();
    const { session } = await post('/api/account/register', { name: '存卡的人', password: 'secret123' });
    const other = (await post('/api/account/register', { name: '别人', password: 'secret123' })).session;
    await rejects(post('/api/account/cards', {}), /登录/);

    // 存幻身卡，再用同一个 key 补篡者卡
    const a = (await post('/api/account/cards/save', { session, key: 'R1:0', servant: servant(1), src: '房间 R1' })).card;
    assert.equal(a.name, `测试1 · ${cls.id}`); assert.equal(a.hasUsurper, false); assert.equal(a.abilities.length, 5);
    await rejects(post('/api/account/cards/save', { session, key: 'R9:0', usurper: { name: 'x' } }), /先完成幻身建卡/);
    const us = { name: '老练的篡者', title: '', attrs: { str: 2, end: 1, mag: 1, act: 2 }, style: 'g', abilities: [] };
    const a2 = (await post('/api/account/cards/save', { session, key: 'R1:0', usurper: us })).card;
    assert.equal(a2.hasUsurper, true); assert.equal(a2.usurperName, '老练的篡者'); assert.equal(a2.abilities.length, 5, '只补篡者，幻身不变');
    await post('/api/account/cards/save', { session, key: 'L2:0', servant: servant(2) });
    await rejects(post('/api/account/cards/save', { session, servant: { abilities: [] } }), /没有能力/);
    let list = (await post('/api/account/cards', { session })).cards;
    assert.equal(list.length, 2);
    assert.equal((await post('/api/account/cards', { session: other })).cards.length, 0, '别人看不到我的卡');
    await rejects(post('/api/account/cards/delete', { session: other, id: 'R1:0' }), /没有这张卡/);
    ok('存幻身卡、同一座位补篡者卡；别的账号看不到也删不了');

    await post('/api/account/cards/rename', { session, id: 'L2:0', name: '镜像练习' });
    await post('/api/account/cards/save', { session, key: 'tmp', servant: servant(3) });
    await post('/api/account/cards/delete', { session, id: 'tmp' });
    list = (await post('/api/account/cards', { session })).cards;
    assert.deepEqual(list.map(c => c.name).sort(), ['测试1 · ' + cls.id, '镜像练习'].sort());
    ok('改名、删除');

    // 重启后还在（等存盘的 50ms 过去）
    await new Promise(r => setTimeout(r, 300));
    await stop(); await start();
    list = (await post('/api/account/cards', { session })).cards;
    assert.equal(list.length, 2); assert.ok(list.find(c => c.id === 'R1:0').hasUsurper);
    ok('服务器重启后卡还在');

    // 小对战：我的卡 vs 两张（含镜像），新地图
    await rejects(post('/api/quick/game', { session, mine: 'R1:0', foes: [] }), /至少选一张/);
    const j = await post('/api/quick/game', { session, mine: 'R1:0', foes: ['L2:0', 'R1:0'], mapId: 'terra', mode: 's' });
    assert.deepEqual(j.roles, ['s']);
    const r = await fetch(`${BASE}/api/game/state?game=${j.id}&token=${encodeURIComponent(j.token)}&role=s`); const v = await r.json();
    const st = v.view || v;
    assert.equal(st.mapId, 'terra'); assert.equal(st.groups.length, 3);
    assert.equal(st.groups[0].units.u.name, '老练的篡者', '存的篡者卡用上了');
    assert.ok(st.phase !== 'lobby', '已经开局');
    const me = (await post('/api/account/me', { session })).games;
    assert.ok(me.some(x => x.id === j.id && x.solo), '小对战记在我的对局里');
    ok('用存的卡开小对战：地图、对手、篡者卡都对，记进我的对局');

    console.log('\n全部通过');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { if (srv) await stop(); fs.rmSync(DATA, { recursive: true, force: true }); }
})();
