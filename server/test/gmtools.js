'use strict';
/* 新增能力的回归测试：完整/多卡包只是前端用法，这里测后端看得见的部分
 *  - 每轮记下每个座位的包（packLog）
 *  - GM 手动结算（manualRounds）与「一次只结算一抓」
 *  - GM 指定抓 / 改抓 / 撤销
 *  - 观战指定座位视角：内容与本人一样、但不能操作
 * 运行：node server/test/gmtools.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-gmtools-'));
const GM = 'gm-tools-key';
const { seed } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const CARD_IDS = Object.keys(seed.cards).slice(0, 80);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(r => { srv.removeAllListeners('exit'); srv.on('exit', r); srv.kill('SIGTERM'); setTimeout(() => { try { srv.kill('SIGKILL'); } catch (e) { /* */ } r(); }, 3000); });

let cid = 0;
async function post(p, body, expect) {
  body = await L.body(p, body);
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cid: 'g' + (++cid) }, body)) });
  const j = await r.json();
  if (expect) { assert.equal(r.status, expect, `${p} 期望 ${expect} 实际 ${r.status} ${JSON.stringify(j)}`); return j; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`);
  return j;
}
async function get(p) {
  const r = await fetch(BASE + await L.url(p));
  const j = await r.json();
  if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`);
  return j;
}
const L = require('./login.js')(BASE);
const gmState = room => get(`/api/room/state?room=${room}&key=${GM}`);
const gmAct = (room, action) => post('/api/room/act', { key: GM, room, action });
const ok = t => console.log('✓ ' + t);

(async () => {
  await start();
  try {
    const login = await post('/api/gm/login', { key: GM });
    assert.equal(login.gm.role, 'admin');
    await post('/api/library', { key: GM, library: { version: seed.version, packs: seed.packs, cards: seed.cards } });

    // ---- 手动结算：每轮等 GM ----
    const { id: room } = await post('/api/room/create', {
      key: GM, name: '手动结算房', cardIds: CARD_IDS,
      seats: [{ name: '空位1' }, { name: '空位2' }, { name: '空位3' }],
      config: { seats: 3, picks: 3, keep: 2, manualRounds: true },
    });
    const me = await L.join(room, { displayName: '人' }, GM);
    await gmAct(room, { type: 'start' });
    let st = await gmState(room);
    assert.equal(st.phase, 'drafting');
    assert.equal(st.pickNo, 1);
    assert.equal(st.config.manualRounds, true);
    assert.equal(st.awaitGM, false, '真人还没选，不该等 GM');
    assert.equal(st.packLog.length, 1, '开局就该记下第一轮的包');
    assert.equal(st.packLog[0].seats.length, st.seats.length);
    st.packLog[0].seats.forEach((pk, i) => assert.equal(pk.length, st.packs[st.holder[i]].length));
    ok('开局记录每人的包（packLog）');

    const pack0 = st.packs[st.holder[me.seat]];
    await gmAct(room, { type: 'pickFor', seat: me.seat, card: pack0[0] });
    st = await gmState(room);
    assert.equal(st.seats[me.seat].selection, pack0[0]);
    assert.equal(st.awaitGM, true, '全员选好后应该等 GM');
    await gmAct(room, { type: 'pickFor', seat: me.seat, card: pack0[1] });
    st = await gmState(room);
    assert.equal(st.seats[me.seat].selection, pack0[1]);
    assert.equal(st.seats[me.seat].picks.length, 0, '没结算前不该进 picks');
    ok('GM 指定抓 / 改抓');

    await gmAct(room, { type: 'pickFor', seat: me.seat, card: null });
    st = await gmState(room);
    assert.equal(st.seats[me.seat].selection, null);
    assert.equal(st.awaitGM, false);
    ok('GM 撤销这一抓');

    await gmAct(room, { type: 'pickFor', seat: me.seat, card: pack0[2] });
    await gmAct(room, { type: 'nextRound' });
    st = await gmState(room);
    assert.equal(st.pickNo, 2, '一次只结算一抓');
    assert.equal(st.seats[me.seat].picks.length, 1);
    assert.equal(st.packLog.length, 2);
    assert.equal(st.awaitGM, false, '新一抓真人还没选');
    ok('手动结算：一次只推进一抓');

    // ---- 观战指定视角 ----
    const w = await get(`/api/room/state?room=${room}&watch=1&as=${me.seat}`);
    assert.equal(w.watch, true);
    assert.equal(w.watchSeat, me.seat);
    assert.ok(Array.isArray(w.packs[w.holder[me.seat]]), '视角座位能看到自己的包');
    assert.equal(typeof w.packs[w.holder[(me.seat + 1) % w.seats.length]], 'number', '别人的包只给张数');
    assert.equal(w.packLog.length, st.packLog.length);
    assert.equal(w.cards[pack0[0]] == null || w.cards[pack0[0]] !== undefined, true);
    await post('/api/room/act', { room, watch: '1', action: { type: 'pick', card: pack0[0], pickNo: 2 } }, 403);
    const thinSess = await L.sessionFor('只看张数的观战者');
    const thin = await get(`/api/room/state?room=${room}&watch=1&session=${encodeURIComponent(thinSess)}`);
    assert.equal(thin.packs, undefined, '不指定座位只给瘦视图');
    const back = await get(`/api/room/state?room=${room}&watch=1`);
    assert.equal(back.watchSeat, me.seat, '同一个账号再进来还是锁定那一家');
    ok('观战指定座位：内容同本人、不能操作');

    // ---- 不勾手动结算就自动推进 ----
    const { id: auto } = await post('/api/room/create', {
      key: GM, name: '自动房', cardIds: CARD_IDS,
      seats: [{ name: '空位1' }, { name: '空位2' }],
      config: { seats: 2, picks: 3, keep: 2 },
    });
    const p2 = await L.join(auto, { displayName: '人2' }, GM);
    await gmAct(auto, { type: 'start' });
    let a = await gmState(auto);
    assert.equal(a.pickNo, 1);
    await gmAct(auto, { type: 'pickFor', seat: p2.seat, card: a.packs[a.holder[p2.seat]][0] });
    a = await gmState(auto);
    assert.equal(a.pickNo, 2, '没勾手动结算就该自动进下一抓');
    assert.equal(a.awaitGM, false);
    ok('默认全员选完自动进下一抓');
    // ---- 余数卡：不进地图池，GM 逐张决定塞包 / 丢掉 ----
    const { id: lr } = await post('/api/room/create', {
      key: GM, name: '余数卡房', cardIds: CARD_IDS,
      seats: [{ name: '空位1' }, { name: '空位2' }, { name: '空位3' }],
      config: { seats: 3, picks: 3, keep: 2, leftover: 'assign' },
    });
    await L.join(lr, { displayName: '人3' }, GM);
    await gmAct(lr, { type: 'start' });
    let l = await gmState(lr);
    const poolN = Object.values(l.cards).filter(c => !c.location).length;
    assert.equal(l.phase, 'leftover');
    assert.ok(l.leftover.length > 0, '凑不齐一包时应该等 GM 分配');
    assert.equal(l.leftover.length, poolN - l.packs.flat().length, '余数 = 轮抓池 − 已发包');
    assert.equal(l.overflow.length, 0, '分配前不该进地图池');
    const baseLen = l.packs[1].length;
    const [keepCard, dropCard] = l.leftover;
    await gmAct(lr, { type: 'assignLeftover', mapping: [{ card: keepCard, seat: 0 }, { card: dropCard, seat: null }] });
    l = await gmState(lr);
    assert.equal(l.phase, 'drafting');
    assert.equal(l.leftover.length, 0);
    assert.equal(l.packs[0].length, baseLen + 1, '留下的那张塞进 0 号包');
    assert.ok(l.packs[0].includes(keepCard));
    assert.equal(l.packs[1].length, baseLen);
    assert.deepEqual(l.discarded, [dropCard]);
    assert.equal(l.overflow.length, 0, '丢掉的卡不进地图池');
    ok('余数卡：GM 逐张塞包 / 丢掉，且不进地图池');
  } finally {
    await stop();
  }
  console.log('全部通过');
})().catch(e => { console.error(e); stop().finally(() => process.exit(1)); });
