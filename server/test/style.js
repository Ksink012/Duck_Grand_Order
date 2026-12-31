'use strict';
/* 个人风格：操作计数记得对不对、两张六维图算得对不对、跟着账号走、只有 GM 看得到所有人的
 * 运行：node server/test/style.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const INDEX = path.join(__dirname, '..', '..', 'index.html');
const { E, Gm, Style, R: RULES, seed } = require('../engines').loadEngines(INDEX);
const ok = m => console.log('✓ ' + m);
const plain = o => JSON.parse(JSON.stringify(o)); // 引擎在单独的环境里，比较前先换成这边的对象
const lib = Object.entries(seed.cards).map(([id, c]) => ({ id, ...c })).filter(c => !c.location);
const axis = (chart, k) => chart.axes.find(a => a.k === k).v;

// ---------- 对局计数 ----------
function newGame(seedNo, human = ['s', 'u']) {
  const item = c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character });
  const groups = [0, 1, 2].map(i => ({
    name: '第' + i, start: ['伽蓝之洞', '柳洞寺', '新都'][i],
    servant: { trueName: 'x', cls: RULES.classes[i].id, attrs: { str: 3, end: 3, agi: 3, mag: 3, luk: 3 }, tactic: { r: 8, g: 8, b: 8 }, abilities: lib.slice(i * 7 + seedNo * 21, i * 7 + 7 + seedNo * 21).map(item) },
    usurper: { name: '御主', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: 'rgb'[i] },
  }));
  const g = Gm.newGame({ id: 'T' + seedNo, seed: seedNo + 1, mapId: 'chains', groups, pool: lib.slice(300, 360).map(item), prizes: [] });
  Gm.placeStarts(g);
  g.groups.forEach((x, i) => { x.bot = { s: i > 0 || !human.includes('s'), u: i > 0 || !human.includes('u') }; });
  Gm.act(g, { gm: true }, { type: 'start' });
  return g;
}
/** 真人那一组随便选，自己另外数一遍做成了的；别的事（弃牌、选目标……）让 AI 托管，托管做的不该计数 */
function play(g, rounds, rnd) {
  const me = g.groups[0], mine = {}, any = l => l[Math.floor(rnd() * l.length)], nodes = Gm.MAPS.chains.nodes.map(n => n.id);
  const count = (p, k) => { (mine[p] ||= {})[k] = (mine[p][k] || 0) + 1; };
  const act = (a, role = 's') => { try { Gm.act(g, { group: 'g0', role }, a); return true; } catch (e) { return false; } };
  const auto = () => { me.bot = { s: true, u: true }; try { return Gm.botAct(g); } finally { me.bot = { s: false, u: false }; } };
  let waiting = null; // 已提交、还没结算的行动
  const mineToDo = () => {
    if ((g.asks || []).some(k => k.unit.startsWith('g0:'))) return false;
    const b = g.battles.find(x => x.id === me.battle && !x.over), p = [b, ...(g.strikes || [])].map(x => x && x.pending).find(z => z && z.type === 'respond' && z.queue[z.idx].startsWith('g0:'));
    if (p) {
      const k = p.queue[p.idx].split(':')[1], u = me.units[k];
      if (rnd() < 0.6 && u.hand.slice().some(id => ['r', 'g', 'b'].some(c => act({ type: 'respond', cards: [id], declared: [c] }, k)))) { count(k, 'resp'); return true; }
      const could = canAnswer(g, k, u); if (!act({ type: 'respond', take: true }, k)) return false;
      if (could) count(k, 'take'); return true;
    }
    if (g.phase === 'action' && me.ap > 0 && !me.engaged && !me.submitted) {
      const card = me.units.u.hand.find(id => g.cards[id].kind === 'loc' && g.cards[id].loc === me.loc);
      const tries = [['scout', { kind: 'scout', target: any(nodes) }], ['move', { kind: 'move', mode: 'adj', to: any(nodes) }], ['base', { kind: 'build', card }], ['soak', { kind: 'absorb' }], ['rest', { kind: 'pass' }]].map(t => [rnd(), t]).sort((x, y) => x[0] - y[0]);
      for (const [, [k, action]] of tries) {
        const at = [g.round, g.step].join(); if (!act({ type: 'submit', action })) continue;
        if (me.submitted && [g.round, g.step].join() === at && rnd() < 0.3) { act({ type: 'unsubmit' }); act({ type: 'submit', action: { kind: 'pass' } }); waiting = 'rest'; } else waiting = k; // 改主意：只算最后那次
        return true;
      }
    }
    if (g.phase === 'encounter' && me.encounter && !me.encounter.decided) { const go = rnd() < 0.7; if (!act({ type: 'declare', targets: go ? me.encounter.others.slice(0, 1) : [] })) return false; count('m', go ? 'war' : 'calm'); return true; }
    if (g.phase === 'answer' && g.decls.some(x => x.to === 'g0' && x.status === 'await')) { const free = canFlee(g, me); if (!act({ type: 'answer', choice: 'fight' })) return false; if (free) count('m', 'stand'); return true; }
    if (g.phase === 'battle' && b && !b.pending && b.order[b.cur] === 'g0' && b.actionsLeft > 0) for (const id of me.units.s.hand.slice(0, 6)) {
      const k = g.cards[id].kind === 'ability' ? 'cast' : 'atk';
      if (act({ type: 'attack', unit: 's', card: id, declared: any(['r', 'g', 'b']), targets: [any(b.groups.filter(x => x !== 'g0')) + ':s'], bonus: 0 })) { count('s', k); return true; }
    }
    return false;
  };
  for (let i = 0, idle = 0; i < 4000 && g.round <= rounds && g.phase !== 'over' && me.alive; i++) {
    if (mineToDo() || auto()) idle = 0; else { if (++idle > 3) throw new Error('卡住：' + g.phase); Gm.act(g, { gm: true }, { type: 'advance' }); }
    if (waiting && !me.submitted) { count('m', waiting); waiting = null; }
  }
  return mine;
}
// 引擎里判断「有没有得选」的两个函数没有导出，这里按同样的意思另算
function canAnswer(g, role, u) { const t = JSON.stringify({ ...g, history: [] }); return u.hand.some(id => ['r', 'g', 'b'].some(c => { try { Gm.act(JSON.parse(t), { group: 'g0', role }, { type: 'respond', cards: [id], declared: [c] }); return true; } catch (e) { return false; } })); }
const canFlee = (g, y) => y.units.u.hand.some(id => g.cards[id].kind === 'loc' && g.cards[id].loc !== y.loc) || y.strongholds.some(l => l !== y.loc);

let n = 7; const rnd = () => (n = (n * 48271) % 2147483647) / 2147483647;
{
  let total = 0; const kinds = new Set();
  for (let i = 0; i < 6; i++) {
    const g = newGame(i), mine = play(g, 5, rnd), row = plain(Style.battleRow(g, 'g0') || {});
    assert.deepEqual(row, plain(mine), `第${i}局的计数`);
    assert.deepEqual(Object.keys(plain(g.tally)), ['g0'], 'AI做的不计数');
    for (const p in row) for (const k in row[p]) { total += row[p][k]; kinds.add(p + '.' + k); }
  }
  assert.ok(total > 120 && kinds.size >= 9, `随便打也要覆盖到大部分种类：${total} 次，${[...kinds]}`);
  ok(`对局计数和另外数的一遍完全一样（6局，${total}次，${kinds.size}类）`);
}
{
  const g = newGame(1), who = (by, role) => ({ group: 'g0', role, by });
  while (g.phase !== 'action') if (!Gm.botAct(g)) { const y = g.groups[0], k = y.pendingDiscard.s ? 's' : 'u'; Gm.act(g, who('甲', k), { type: 'discardDown', unit: k, cards: y.units[k].hand.slice(-y.pendingDiscard[k]) }); }
  Gm.act(g, who('甲', 's'), { type: 'trueName', target: 'g1', name: '猜一个' });
  Gm.act(g, who('甲', 's'), { type: 'trueName', target: 'g1', name: '再猜一个' });
  Gm.act(g, who('乙', 'u'), { type: 'submit', action: { kind: 'scout', target: g.groups[0].loc } });
  assert.throws(() => Gm.act(g, who('乙', 'u'), { type: 'submit', action: { kind: 'move', mode: 'adj', to: '没有这个地方' } }));
  for (let i = 0; i < 20 && g.groups[0].submitted; i++) Gm.botAct(g);
  assert.deepEqual([plain(Style.battleRow(g, '甲')), plain(Style.battleRow(g, '乙'))], [{ m: { guess: 1 } }, { m: { scout: 1 } }]);
  ok('同一组两个人各记各的；连着猜真名每回合只算一次；没做成的不算');
}

// ---------- 六维图 ----------
{
  const usual = { m: { scout: 46, guess: 4, move: 56, base: 18, soak: 4, war: 6, stand: 3, calm: 11, rest: 6, key: 2, power: 6, flee: 1, leave: 1, chase: 1 }, s: { atk: 22, resp: 22, cast: 7, take: 2 }, u: { atk: 1, resp: 3, cast: 3, seal: 1, take: 1 } };
  const mid = Style.battle([usual]);
  assert.deepEqual([mid.title, mid.top], ['均衡型', '']);
  mid.axes.forEach(a => assert.ok(Math.abs(a.v - 50) <= 1, `一般人每项都在50：${a.name} ${a.v}`));
  const spy = Style.battle([{ m: { scout: 40, move: 20, base: 6, calm: 3 }, s: { atk: 6, resp: 8, cast: 2 } }]);
  assert.deepEqual([spy.title, spy.top], ['情报型', 'intel']); assert.ok(axis(spy, 'intel') > 65 && axis(spy, 'move') < 50);
  const wild = Style.battle([{ m: { scout: 10, move: 20, base: 5, war: 12, stand: 4 }, s: { atk: 40, resp: 10, cast: 4 } }]);
  assert.equal(wild.title, '猛攻型');
  assert.deepEqual([Style.battle([{ m: { scout: 5 } }]).ok, Style.battle([]).ok, Style.draft([]).ok], [false, false, false]);
  // 御主本来就很少出手：只管御主的人出手少，不能算成不爱进攻
  const map = { scout: 14, move: 17, base: 6, war: 3, calm: 3 }, fight = { resp: 8, cast: 4, take: 1 }, atkOf = role => axis(Style.battle([{ m: map, [role]: fight }]), 'atk');
  assert.ok(atkOf('u') > atkOf('s') + 15, `${atkOf('u')} ${atkOf('s')}`);
  const many = Style.baseline(Array.from({ length: 30 }, () => ({ b: [{ m: { scout: 50, move: 10 }, s: { atk: 20, resp: 20 } }], d: [] })));
  assert.ok(axis(Style.battle([{ m: { scout: 50, move: 10 }, s: { atk: 20, resp: 20 } }], many), 'intel') < 60, '大家都这么打，就不算特别');
  ok('一般人是50分的均衡型；偏什么就是什么型；次数太少不画；跟大家的平均比');
}
/** 一次轮抓：0号位是真人，按 like 给每张打分，抓分最高的 */
function draftOnce(like, act = { type: 'pick' }) {
  const d = E.newDraft({ cards: lib.filter((_, i) => i % 9 === Math.floor(rnd() * 9)).slice(0, 64), config: { seats: 4, packSize: 16, leftover: 'discard', rateWindow: false }, seatsInit: [0, 1, 2, 3].map(i => ({ name: 'P' + i, bot: i > 0 })) });
  E.start(d);
  for (let i = 0; i < 60 && d.phase === 'drafting'; i++) {
    const best = E.legalPicks(d, 0).map(id => [like(d.cards[id], d.seats[0].picks.map(x => d.cards[x])) + rnd() * 0.2, id]).sort((a, b) => b[0] - a[0]);
    const hit = best.find(([, card]) => { try { const way = E.pickWays(d, 0, card).find(w => w.ok); E.act(d, 0, { ...act, card, trim: way ? way.trim : null }); return true; } catch (e) { return false; } });
    if (!hit) { E.autoForSeat(d, 0); continue; }
    while (d.phase === 'drafting' && d.seats[0].pending?.length) E.act(d, 0, { type: 'record', card: d.seats[0].pending[0].options[0] });
  }
  return d;
}
const rowOf = d => Style.draftRow(d.cards, d.draftCapture.picks, 1);
{
  const taste = { 火力型: c => Style.kinds(c).atk || 0, 铁壁型: c => Style.kinds(c).def || 0, 续航型: c => Style.kinds(c).res || 0, 控场型: c => Style.kinds(c).ctl || 0, 追星型: c => +!!c.hr, 联动型: (c, mine) => +mine.some(x => Style.paired(c, x)) };
  for (const [title, like] of Object.entries(taste)) {
    const rows = Array.from({ length: 6 }, () => plain(rowOf(draftOnce(like))));
    const c = Style.draft(rows); assert.equal(c.title, title, JSON.stringify(c.axes)); assert.equal(c.n, 6);
  }
  ok('专挑哪一类抓，图上就是哪一型（六种都对）');
  assert.equal(rowOf(draftOnce(() => 0, { type: 'pick', by: 'gm' })), null);
  const d = E.newDraft({ cards: lib.slice(0, 64), config: { seats: 4, packSize: 16 }, seatsInit: [0, 1, 2, 3].map(i => ({ name: 'P' + i, bot: i > 0 })) });
  E.start(d); for (let i = 0; i < 60 && d.phase === 'drafting'; i++) E.autoForSeat(d, 0, 'bot');
  assert.equal(rowOf(d), null);
  ok('GM 替抓、AI 代抓的都不算');
}
{
  assert.equal(Style.cleanBattle({ m: { scout: 'x', hack: 5 }, z: 1 }), null);
  assert.deepEqual(plain(Style.cleanBattle({ m: { scout: 3.7, move: -2, rest: 1e9 }, s: null })), { m: { scout: 3, rest: 2000 } });
  assert.deepEqual([null, 5, 'x', {}, { n: 0 }].map(Style.cleanDraft), [null, null, null, null, null]);
  assert.deepEqual(plain(Style.cleanDraft({ n: 9, atk: [99, 4.123, 9], def: 'x', pair: [1, 1, 1e9] })), { n: 9, atk: [9, 4.12, 9], pair: [1, 1, 9] });
  ok('页面带上来的记录只留认得的，数字不会离谱');
}

// ---------- 服务器 ----------
const PORT = 24600 + Math.floor(Math.random() * 800), BASE = `http://127.0.0.1:${PORT}`, GM = 'gm-style-test';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-style-'));
let srv;
function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], { stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => { srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); }); srv.on('exit', c => rej(new Error('server exited ' + c))); });
}
const stop = () => new Promise(res => { srv.removeAllListeners('exit'); srv.on('exit', res); srv.kill(); });
const L = require('./login.js')(BASE);
let cid = 0;
async function post(p, body, expect) {
  const r = await fetch(BASE + '/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid: 'c' + (++cid), ...body }) }), j = await r.json();
  assert.equal(r.status, expect || 200, `${p} ${r.status} ${JSON.stringify(j).slice(0, 200)}`); return j;
}
const people = async () => Object.fromEntries((await post('account/styles', { key: GM })).people.map(p => [p.name, p]));

(async () => {
  try {
    await start();
    const [a, b] = await Promise.all(['甲甲', '乙乙'].map(L.sessionFor)), names = {};
    for (const [k, s] of [['a', a], ['b', b]]) names[k] = (await post('account/me', { session: s })).name;
    let v = await post('account/style', { session: a });
    assert.deepEqual([v.battle.ok, v.draft.ok, v.battle.axes.length, v.draft.axes.length], [false, false, 6, 6]);
    const game = { m: { scout: 40, move: 15, base: 4 }, s: { atk: 6, resp: 8 } };
    v = await post('account/style', { session: a, b: [['local-aaaa', game]], d: [['cap-1', plain(rowOf(draftOnce(c => +!!c.hr)))]] });
    assert.deepEqual([v.battle.n, v.battle.title, v.draft.n, v.draft.ok], [1, '情报型', 1, true]);
    v = await post('account/style', { session: a, b: [['local-aaaa', { ...game, m: { ...game.m, scout: 44 } }], ['坏 编号', game], null, ['local-bbbb', { x: 1 }]] });
    assert.equal(v.battle.n, 1); // 同一局再交是更新，坏的不收
    await post('account/style', {}, 401);
    ok('单人局带上来就记到自己账号；同一局反复交不会重复算');

    await post('account/styles', {}, 403); await post('account/styles', { key: 'acct.' + a }, 403);
    let all = await people();
    assert.deepEqual([all[names.a].battle.title, all[names.b]], ['情报型', undefined]); // 还没打过的不列
    assert.equal((await post('account/styles', { key: GM })).rest, 1);
    ok('GM 看得到每个账号的，玩家只看得到自己的');

    // 联机轮抓
    const ids = lib.slice(0, 60).map(c => c.id);
    const { id: room } = await post('room/create', { key: GM, name: '风格房', cardIds: ids, seats: [{ name: '空1' }, { name: '空2' }], config: { seats: 2, picks: 8, keep: 2 } });
    const sa = await L.join(room, { displayName: '甲甲' }, GM), sb = await L.join(room, { displayName: '乙乙' }, GM);
    await post('room/act', { key: GM, room, action: { type: 'start' } });
    const state = async who => (await fetch(`${BASE}/api/room/state?room=${room}&token=${who.token}`)).json();
    for (let i = 0; i < 80; i++) {
      const vs = await Promise.all([sa, sb].map(state)); if (!['drafting', 'wishes', 'keeping'].includes(vs[0].phase)) break;
      if (vs[0].phase !== 'drafting') { for (let seat = 0; seat < 2; seat++) await post('room/act', { key: GM, room, action: { type: 'auto', seat } }); continue; }
      for (const [k, who] of [sa, sb].entries()) {
        const y = vs[k], s = y.seats[who.seat]; if (s.selection) { if (s.pending?.length) await post('room/act', { room, token: who.token, action: { type: 'record', card: s.pending[0].options[0] } }); continue; }
        for (const card of y.packs[y.holder[who.seat]]) { const r = await fetch(BASE + '/api/room/act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid: 'p' + (++cid), room, token: who.token, action: { type: 'pick', card } }) }); if (r.ok) break; }
      }
    }
    all = await people();
    assert.deepEqual([all[names.a].draft.n, all[names.b].draft.n, all[names.b].draft.ok], [2, 1, true]);
    ok('联机轮抓：抓完自动记到各自账号');

    // 服务器上打的对局（用存的卡开小对战）
    const servant = { trueName: '测试', cls: RULES.classes[0].id, attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities: lib.slice(0, 5).map(c => ({ name: c.name, body: c.body, type: c.type, character: c.character })) };
    await post('account/cards/save', { session: b, key: 'R1:0', servant });
    const q = await post('quick/game', { session: b, mine: 'R1:0', foes: ['R1:0'], mapId: 'chains', mode: 'su', chainMode: 'off' });
    const at = async () => (await fetch(`${BASE}/api/game/state?game=${q.id}&token=${q.token}&role=s`)).json(), wait = ms => new Promise(r => setTimeout(r, ms));
    let count = 0;
    for (let i = 0; i < 60 && !count; i++) {
      const y = await at(), me = y.groups.find(x => x.id === y.me), k = ['s', 'u'].find(x => me.pendingDiscard[x]);
      if (k) await post('game/act', { game: q.id, token: q.token, role: k, action: { type: 'discardDown', unit: k, cards: me.units[k].hand.slice(-me.pendingDiscard[k]) } });
      else if (y.phase === 'action' && !me.submitted) await post('game/act', { game: q.id, token: q.token, role: 's', action: { type: 'submit', action: { kind: 'scout', target: me.loc } } });
      else await wait(150);
      count = (await people())[names.b].battle.n;
    }
    assert.equal(count, 1, '打过一次行动点就有记录');
    ok('服务器上打的对局：行动结算后记到这个账号');

    await wait(200); await stop(); await start();
    all = await people();
    assert.deepEqual([all[names.a].battle.n, all[names.a].draft.n, all[names.b].battle.n, all[names.b].draft.n], [1, 2, 1, 1]);
    ok('重启后还在');

    // 有这个功能之前存下的轮抓样本：第一次启动时补算
    await stop();
    const store = require('../store').openStore(DATA); for (const { id } of store.all('style')) store.del('style', id); store.close();
    await start();
    all = await people();
    assert.deepEqual([all[names.a].draft.n, all[names.b].draft.n], [1, 1]);
    ok('以前存下的联机轮抓能补算进来');
    console.log('\n个人风格测试通过');
  } finally { await stop().catch(() => {}); fs.rmSync(DATA, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
