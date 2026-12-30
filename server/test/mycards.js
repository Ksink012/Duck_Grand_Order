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

    // 篡者卡：每台设备只交自己改过的，互不覆盖
    const master = (name, more) => ({ title: '', name, arch: '武术家', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: 'r', choice: {}, abil: { martial0: '【直拳】[CD1]\n造成伤害' }, artRoll: [], artPick: [], persona: '人设', ...more });
    const masters = (who, save = [], remove = []) => post('/api/account/masters', { session: who, save, remove });
    await rejects(masters(''), /登录/);
    assert.deepEqual((await masters(session)).cards, []);
    await masters(session, [{ id: 'mastera1', u: master('甲') }]);
    let ms = await masters(session, [{ id: 'masterb2', u: master('乙', { junk: 'x'.repeat(50), title: 'x'.repeat(500) }) }]);
    assert.deepEqual(ms.cards.map(c => c.u.name), ['甲', '乙'], '第二台设备存卡不会冲掉第一台的');
    assert.deepEqual(ms.cards[0].u, master('甲'), '草稿原样取回');
    assert.equal(ms.cards[1].u.junk, undefined); assert.equal(ms.cards[1].u.title.length, 60);
    assert.deepEqual((await masters(other)).cards, [], '别的账号看不到');
    await masters(other, [], ['mastera1']); assert.equal((await masters(session)).cards.length, 2, '别的账号删不掉');
    await rejects(masters(session, [{ id: '__proto__', u: master('坏') }]), /编号/);
    await rejects(masters(session, [{ id: 'masterc3', u: null }]), /格式/);
    ms = await masters(session, [{ id: 'mastera1', u: master('甲改') }], ['masterb2']);
    assert.deepEqual(ms.cards.map(c => c.u.name), ['甲改']);
    ms = await masters(other, Array.from({ length: 61 }, (_, i) => ({ id: 'full' + String(i).padStart(4, '0'), u: master('多' + i) })));
    assert.equal(ms.cards.length, 60); assert.deepEqual(ms.left, ['full0060'], '放不下的告诉设备，不丢');
    ok('篡者卡跟着账号：多设备合并、改、删、上限');

    // GM 的模组库
    const mods = (who, save = [], remove = []) => post('/api/account/modules', { session: who, save, remove });
    await rejects(mods(''), /登录/);
    await mods(session, [{ id: 'Pone', name: '月下', edits: { martial0: '甲' } }, { id: 'Pbad', name: ' ', edits: { martial0: '乙' } }, { id: 'Pnone', name: '空', edits: { 'x y': '丙' } }]);
    let lib = (await mods(session, [{ id: 'Ptwo', name: '灰塔', edits: { spell0: '丁' } }])).modules;
    assert.deepEqual(lib.map(m => m.name), ['灰塔', '月下'], '最新的在前，没名字和没内容的不存');
    lib = (await mods(session, [{ id: 'Pdup', name: '月下', edits: { martial0: '甲' } }])).modules;
    assert.deepEqual(lib.map(m => m.id), ['Pdup', 'Ptwo'], '一样的只留一份');
    assert.deepEqual((await mods(other)).modules, []); await mods(other, [], ['Ptwo']); assert.equal((await mods(session)).modules.length, 2);
    assert.deepEqual((await mods(session, [], ['Pdup'])).modules.map(m => m.id), ['Ptwo']); ok('模组库跟着账号：存、去重、删，别的账号碰不到');

    // 重启后还在（等存盘的 50ms 过去）
    await new Promise(r => setTimeout(r, 300));
    await stop(); await start();
    list = (await post('/api/account/cards', { session })).cards;
    assert.equal(list.length, 2); assert.ok(list.find(c => c.id === 'R1:0').hasUsurper);
    assert.deepEqual((await masters(session)).cards.map(c => c.u.name), ['甲改']);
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
