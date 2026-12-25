'use strict';
/* GM 推荐 + 轮抓数据采集
 *  - GM 推荐：只高亮给那个玩家看（观战这一家的人也看得到），不替他选；过了这一抓自动失效
 *  - 每一局都自动采集；数据集按人给出完整序列（上一包到下一包的上下文都在）
 *  - 本机单人轮抓的数据可以上传；管理员能下载全部
 * 运行：node server/test/capture.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-capture-'));
const GM = 'gm-capture-key';
const { seed } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const CARD_IDS = Object.keys(seed.cards).filter(id => !seed.cards[id].location).slice(0, 60);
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
const L = require('./login.js')(BASE);
let cid = 0;
async function post(p, body, expect) {
  body = await L.body(p, body);
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cid: 'c' + (++cid) }, body)) });
  const j = await r.json();
  if (expect) { assert.equal(r.status, expect, `${p} 期望 ${expect} 实际 ${r.status} ${JSON.stringify(j)}`); return j; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`);
  return j;
}
async function get(p) { const r = await fetch(BASE + await L.url(p)); const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j; }
const gmAct = (room, action, expect) => post('/api/room/act', { key: GM, room, action }, expect);
const ok = t => console.log('✓ ' + t);

(async () => {
  await start();
  try {
    const { id: room } = await post('/api/room/create', {
      key: GM, name: '采集房', cardIds: CARD_IDS,
      seats: [{ name: '空位1' }, { name: '空位2' }, { name: 'AI', bot: true }],
      config: { seats: 3, picks: 3, keep: 2 },
    });
    const a = await L.join(room, { displayName: '甲玩家' }, GM);
    const b = await L.join(room, { displayName: '乙玩家' }, GM);
    await gmAct(room, { type: 'start' });

    // ---- GM 推荐 ----
    let gv = await get(`/api/room/state?room=${room}&key=${GM}`);
    const packA = gv.packs[gv.holder[a.seat]];
    await gmAct(room, { type: 'recommend', seat: a.seat, card: gv.packs[gv.holder[b.seat]][0] }, 400); // 不在 TA 包里
    await post('/api/room/act', { room, token: b.token, action: { type: 'recommend', seat: a.seat, card: packA[0] } }, 400); // 玩家不能推荐
    await gmAct(room, { type: 'recommend', seat: a.seat, card: packA[1] });
    const va = await get(`/api/room/state?room=${room}&token=${a.token}`);
    assert.equal(va.gmRec?.card, packA[1], '被推荐的玩家看不到推荐');
    assert.equal(va.seats[a.seat].selection, null, '推荐不能替玩家选');
    const vb = await get(`/api/room/state?room=${room}&token=${b.token}`);
    assert.equal(vb.gmRec, undefined, '别的玩家看到了不是给他的推荐');
    const wa = await get(`/api/room/state?room=${room}&watch=1&as=${a.seat}`);
    assert.equal(wa.gmRec?.card, packA[1], '观战这一家的人看不到推荐');
    gv = await get(`/api/room/state?room=${room}&key=${GM}`);
    assert.equal(gv.gmRecs[a.seat].card, packA[1]);
    ok('GM 推荐：只给那个玩家（和看这一家的观战者）高亮，不替他选');

    // 两个人都选完 → 结算；推荐跟着这一抓走
    const packB = gv.packs[gv.holder[b.seat]];
    await post('/api/room/act', { room, token: b.token, action: { type: 'pick', card: packB[0], pickNo: 1 } });
    await post('/api/room/act', { room, token: b.token, action: { type: 'repick', card: packB[1], previous: packB[0], pickNo: 1 } });
    await post('/api/room/act', { room, token: a.token, action: { type: 'pick', card: packA[0], pickNo: 1 } });
    const after = await get(`/api/room/state?room=${room}&token=${a.token}`);
    assert.equal(after.pickNo, 2);
    assert.equal(after.gmRec, undefined, '过了这一抓推荐还在');
    ok('推荐过了这一抓自动失效');

    // 打完剩下两抓（真人每次拿包里第一张）
    for (let n = 2; n <= 3; n++) {
      for (const p of [a, b]) {
        const v = await get(`/api/room/state?room=${room}&token=${p.token}`);
        const pk = v.packs[v.holder[p.seat]];
        // 上一抓拿了高稀有度就避开高稀有度（同 smoke.js）
        const opts = v.config.hrRule && v.seats[p.seat].lastHR ? pk.filter(id => !v.cards[id].hr) : pk;
        await post('/api/room/act', { room, token: p.token, action: { type: 'pick', card: (opts.length ? opts : pk)[0], pickNo: n } });
      }
    }
    gv = await get(`/api/room/state?room=${room}&key=${GM}`);
    assert.equal(gv.phase, 'wishes');

    // ---- 数据集：按人给出完整序列 ----
    await post('/api/draft/dataset', { key: 'wrong' }, 403);
    let ds = await post('/api/draft/dataset', { key: GM });
    const sample = ds.samples.find(s => s.storeId === room);
    assert.ok(sample, '进行中的房间也要能导出');
    assert.equal(sample.schemaVersion, 2);
    const sa = sample.seats[a.seat], sb = sample.seats[b.seat], sbot = sample.seats.find(s => s.bot);
    assert.match(sa.player, /^[0-9a-f]{16}$/, '真人座位要有匿名编号');
    assert.notEqual(sa.player, sb.player, '不同的人编号不同');
    assert.equal(sbot.player, null);
    assert.ok(!JSON.stringify(sample).includes('甲玩家'), '数据集里不该有账号名');
    for (const s of [sa, sb, sbot]) {
      assert.deepEqual(s.sequence.map(x => x.pick), [1, 2, 3], '序列要按抓数排好');
      // 上下文连续：下一抓的「之前已抓」= 上一抓的「之前已抓」+ 上一抓选的
      for (let k = 1; k < s.sequence.length; k++) assert.deepEqual(s.sequence[k].priorPicks, s.sequence[k - 1].priorPicks.concat(s.sequence[k - 1].selected));
      for (const x of s.sequence) { assert.ok(x.offered.includes(x.selected)); assert.equal(x.rare.length, x.offered.length); }
    }
    assert.equal(sa.sequence[0].gmRec, packA[1], '要记下当时 GM 推荐了什么');
    assert.equal(sa.sequence[0].selected, packA[0]);
    assert.equal(sb.sequence[0].swaps, 1, '要记下换抓了几次');
    assert.equal(sa.sequence[0].source, 'human'); assert.equal(sbot.sequence[0].source, 'bot');
    ok('数据集按人给出完整序列：上一包到下一包的上下文连续，记下 GM 推荐、换抓次数、来源');

    // ---- 本机单人上传 ----
    await post('/api/draft/upload', { data: { sampleId: 'bad id!', picks: [], seats: [] } }, 400);
    await post('/api/draft/upload', { data: 'x' }, 400);
    const upload = { schemaVersion: 2, sampleId: 'cap_local_1', rules: { picks: 1 }, cards: {}, seats: [{ seat: 1, bot: false, sequence: [] }, { seat: 2, bot: true, sequence: [] }], picks: [{ pick: 1, seat: 1, offered: ['x'], selected: 'x' }] };
    await post('/api/draft/upload', { data: upload, session: await L.sessionFor('单人玩家') });
    await post('/api/draft/upload', { data: Object.assign({}, upload, { picks: upload.picks.concat(upload.picks) }), session: await L.sessionFor('单人玩家') }); // 同一局再传一次 = 覆盖
    ds = await post('/api/draft/dataset', { key: GM });
    const solo = ds.samples.filter(s => s.storeId === 'S-cap_local_1');
    assert.equal(solo.length, 1, '同一局多次上传应该覆盖');
    assert.equal(solo[0].picks.length, 2);
    assert.match(solo[0].seats[0].player, /^[0-9a-f]{16}$/, '上传者要有匿名编号');
    assert.equal(solo[0].seats[1].player, null);
    ok('本机单人轮抓的数据可以上传，同一局覆盖，管理员能下载全部');

    // ---- 观战评价：夯～拉完了 每抓一次只弹大字；「区」整场一次，被区后可以改这一抓 ----
    // 两个真人 + AI：被看的人先选，另一个人还没选，这一抓还开着
    const { id: r2 } = await post('/api/room/create', { key: GM, name: '评价房', cardIds: CARD_IDS, seats: [{ name: '空位1' }, { name: '空位2' }, { name: 'AI', bot: true }], config: { seats: 3, picks: 4, keep: 1 } });
    const p = await L.join(r2, { displayName: '被看的人' }, GM);
    const o = await L.join(r2, { displayName: '另一个人' }, GM);
    await gmAct(r2, { type: 'start' });
    const watchSess = await L.sessionFor('看的人');
    await get('/api/room/state?room=' + r2 + '&watch=1&as=' + p.seat + '&session=' + encodeURIComponent(watchSess)); // 锁定看 p
    const rate = (tier, expect) => post('/api/room/rate', { room: r2, watch: '1', session: watchSess, tier }, expect);
    const pickOf = async (who, n) => {
      const v = await get('/api/room/state?room=' + r2 + '&token=' + who.token);
      const pk = v.packs[v.holder[who.seat]];
      const opts = v.config.hrRule && v.seats[who.seat].lastHR ? pk.filter(id => !v.cards[id].hr) : pk;
      const list = opts.length ? opts : pk;
      await post('/api/room/act', { room: r2, token: who.token, action: { type: 'pick', card: list[0], pickNo: n, hold: 99999 } });
      return list;
    };
    const stateOf = () => get('/api/room/state?room=' + r2 + '&token=' + p.token);

    // 第 1 抓：普通评价，不影响流程
    await rate('夯', 409); // 还没有确定的一抓
    await pickOf(p, 1);
    let v = await stateOf();
    assert.equal(v.holds?.[p.seat], undefined, '选定后不该停下来等评价');
    await rate('很好', 409);
    await rate('拉完了');
    await rate('夯', 409); // 一抓只能评一次
    await rate('区', 409); // 这一抓评过了，也不能再区
    v = await stateOf();
    assert.equal(v.holds?.[p.seat], undefined, '普通评价不能改抓');
    assert.equal(v.ratings.at(-1).tier, '拉完了', '被评的本人要拿到评价（弹大字）');
    const wv = () => get('/api/room/state?room=' + r2 + '&watch=1&session=' + encodeURIComponent(watchSess));
    let w = await wv();
    assert.equal(w.ratings.at(-1).tier, '拉完了', '观战的人看得到');
    assert.match(w.ratings.at(-1).by, /^看的人/);
    await pickOf(o, 1);
    v = await stateOf();
    assert.equal(v.pickNo, 2, '普通评价不拖流程');

    // 第 2 抓：被看的人最后一个选，一选就结算；观战的人还能补评刚才那一抓，但不能区
    await pickOf(o, 2);
    await pickOf(p, 2);
    v = await stateOf();
    assert.equal(v.pickNo, 3);
    await rate('区', 409); // 已经结算的那一抓不能区
    await rate('NPC');
    w = await wv();
    assert.deepEqual([w.ratings.at(-1).pick, w.ratings.at(-1).tier], [2, 'NPC'], '补评的是刚结算的第 2 抓');

    // 第 3 抓：区 → 可以改抓，改完才结算
    const l3 = await pickOf(p, 3);
    await rate('区');
    v = await stateOf();
    assert.equal(v.holds[p.seat].rating.tier, '区');
    assert.deepEqual(v.ratings.map(r => r.tier), ['拉完了', 'NPC', '区'], '本人拿到对自己的所有评价');
    const vo = await get('/api/room/state?room=' + r2 + '&token=' + o.token);
    assert.equal((vo.ratings || []).length, 0, '别的玩家看不到别人被怎么评');
    assert.equal(v.holds[p.seat].until, null, '改抓不限时');
    await pickOf(o, 3);
    v = await stateOf();
    assert.equal(v.pickNo, 3, '被区的人还在考虑，这一抓先不结算');
    await post('/api/room/act', { room: r2, token: p.token, action: { type: 'repick', card: l3[1], previous: l3[0], pickNo: 3 } });
    v = await stateOf();
    assert.equal(v.pickNo, 4, '改完抓就结算');
    assert.ok(v.seats[p.seat].picks.includes(l3[1]));

    // 第 4 抓：整场只能区一次
    await pickOf(p, 4);
    await rate('区', 409);
    await rate('顶级');
    await pickOf(o, 4);
    v = await stateOf();
    assert.notEqual(v.phase, 'drafting');

    const ds2 = await post('/api/draft/dataset', { key: GM });
    const seatData = ds2.samples.find(s => s.storeId === r2).seats[p.seat];
    assert.deepEqual(seatData.ratings.map(r => [r.pick, r.tier]), [[1, '拉完了'], [2, 'NPC'], [3, '区'], [4, '顶级']]);
    assert.deepEqual(seatData.sequence[2].rating, { tier: '区', before: l3[0], changed: true }, '区之后改没改也要记下');
    ok('观战评价：夯～拉完了每抓一次、不拖流程（结算后还能补评）；区整场一次、只能用在没结算的那一抓、被区后可改抓；都进数据集');

    // ---- GM 开关 ----
    const { id: r3 } = await post('/api/room/create', { key: GM, name: '开关房', cardIds: CARD_IDS, seats: [{ name: '空位1' }, { name: '空位2' }, { name: 'AI', bot: true }], config: { seats: 3, picks: 2, keep: 1, timer: 30 } });
    const a3 = await L.join(r3, { displayName: '被看的人2' }, GM);
    const b3 = await L.join(r3, { displayName: '另一个人2' }, GM);
    await gmAct(r3, { type: 'start' });
    let g3 = await get('/api/room/state?room=' + r3 + '&key=' + GM);
    assert.equal(g3.config.timer, 0, '轮抓一律不限时');
    await get('/api/room/state?room=' + r3 + '&watch=1&as=' + a3.seat + '&session=' + encodeURIComponent(watchSess));
    const pick3 = async (who, n) => { const v = await get('/api/room/state?room=' + r3 + '&token=' + who.token); const pk = v.packs[v.holder[who.seat]]; const op = v.config.hrRule && v.seats[who.seat].lastHR ? pk.filter(id => !v.cards[id].hr) : pk; await post('/api/room/act', { room: r3, token: who.token, action: { type: 'pick', card: (op.length ? op : pk)[0], pickNo: n } }); };
    await pick3(a3, 1);
    await post('/api/room/rate', { room: r3, watch: '1', session: watchSess, tier: '区' });
    await pick3(b3, 1);
    g3 = await get('/api/room/state?room=' + r3 + '&key=' + GM);
    assert.equal(g3.pickNo, 1, '被区的人还在考虑');
    await post('/api/room/act', { room: r3, token: a3.token, action: { type: 'rateWindow', on: false } }, 400); // 玩家不能关
    await gmAct(r3, { type: 'rateWindow', on: false });
    g3 = await get('/api/room/state?room=' + r3 + '&key=' + GM);
    assert.equal(g3.pickNo, 2, 'GM 关掉后，正在考虑的人按现在选的结算');
    assert.equal(g3.config.rateWindow, false);
    await pick3(a3, 2);
    await post('/api/room/rate', { room: r3, watch: '1', session: watchSess, tier: '夯' }, 409);
    await gmAct(r3, { type: 'rateWindow', on: true });
    await post('/api/room/rate', { room: r3, watch: '1', session: watchSess, tier: '夯' });
    ok('GM 开关观战评价：关掉时正在考虑的人立刻结算、不能再评；再开就恢复；轮抓一律不限时');
  } finally {
    await stop();
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* */ }
  }
  console.log('全部通过');
})().catch(e => { console.error(e); stop().finally(() => process.exit(1)); });
