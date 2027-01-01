'use strict';
/* 喵式轮抽法：有高稀有度可拿时整场只能跳过一次；抓完后 GM 点「开始扰动」，每人的一整组随机换给别人。
 * 运行：node server/test/meow.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { loadEngines } = require('../engines.js');
const { E: Draft, seed } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const eq = assert.equal, all = Object.values(seed.cards), card = name => all.find(c => c.name === name);
const plain = hr => all.filter(c => !!c.hr === hr && !c.location && c.type === 'skill' && !Draft.trimOpts(c).length && !/轮抓|抓取|记录|地图/.test(c.body)
  && !/爱恋|Signorina|侦探|红色七月|劣根|错谬|普通的少年|转学|涂鸦|骗子的房间|溟痕|远古血亲|同归殊途|腐化之心|大怪兽|终末鸟|晚安布布|隐德来希|伊布/.test(c.name + c.character + c.source));
const LOW = plain(false), HIGH = plain(true);

/** 开一场抓牌；packs 给出时，把 0 号位接下来每一抓拿到的包换成指定的 */
function table({ seats = 2, picks = 4, keep = 2, meow = true, bots = false, cards = [...LOW.slice(0, 20), ...HIGH.slice(0, 20)], seed: s } = {}) {
  const d = Draft.newDraft({ cards, seed: s, config: { seats, packSize: Math.max(8, picks + 6), picks, keep, leftover: 'discard', meow, rateWindow: false }, seatsInit: Array.from({ length: seats }, (_, i) => ({ name: 'P' + (i + 1), bot: bots || i > 0 })) });
  Draft.start(d); return d;
}
/** 0 号位手里换成这几张 */
function hand(d, cards) { const ids = cards.map(c => c.id); cards.forEach(c => { d.cards[c.id] ||= JSON.parse(JSON.stringify(c)); }); d.packs[d.holder[0]] = ids; return ids; }
const pick = (d, c, trim) => Draft.act(d, 0, { type: 'pick', card: c.id, trim, pickNo: d.pickNo });
const legal = d => Draft.legalPicks(d, 0).sort().join();
const ids = (...l) => l.map(c => c.id).sort().join();

// 1) 只能跳过一次；拿了高稀有度之后那一抓本来就不能拿，不算跳过；没有高稀有度的包也不算
{
  const d = table({ picks: 7 }); hand(d, [LOW[0], LOW[1], HIGH[0]]);
  eq(Draft.skipsLeft(d, 0), 1); eq(legal(d), ids(LOW[0], LOW[1], HIGH[0]), '还有跳过机会：都能拿');
  hand(d, [LOW[0], LOW[1]]); pick(d, LOW[0]); eq(Draft.skipsLeft(d, 0), 1, '包里没有高稀有度，不算跳过');
  hand(d, [LOW[2], HIGH[0]]); pick(d, LOW[2]); eq(Draft.skipsLeft(d, 0), 0, '有却没拿，用掉一次');
  hand(d, [LOW[3], LOW[4]]); eq(legal(d), ids(LOW[3], LOW[4]), '没有高稀有度时随便拿'); pick(d, LOW[3]);
  hand(d, [LOW[5], HIGH[1], HIGH[2]]); eq(Draft.mustRare(d, 0), true); eq(legal(d), ids(HIGH[1], HIGH[2]), '必须拿，拿哪一张自己选');
  assert.throws(() => pick(d, LOW[5]), /必须拿高稀有度/); pick(d, HIGH[1]);
  hand(d, [LOW[6], HIGH[3]]); eq(Draft.mustRare(d, 0), false); eq(legal(d), ids(LOW[6]), '上一抓刚拿过：这一抓照旧不能拿'); pick(d, LOW[6]); eq(Draft.skipsLeft(d, 0), 0);
  hand(d, [LOW[7], HIGH[4]]); eq(legal(d), ids(HIGH[4]));
  // 换主意、撤回都不提前扣次数
  const e = table(); hand(e, [LOW[0], HIGH[0]]); e.seats[1].bot = false; e.seats[1].selection = null; pick(e, LOW[0]); eq(Draft.skipsLeft(e, 0), 1, '还没结算不扣');
  Draft.act(e, 0, { type: 'repick', card: HIGH[0].id, previous: LOW[0].id, pickNo: e.pickNo }); Draft.autoForSeat(e, 1); eq(e.seats[0].picks[0], HIGH[0].id); eq(Draft.skipsLeft(e, 0), 1);
}

// 2) 看不见的、被封锁的不算「有得拿」；能移除一项的卡不能靠移除躲掉
{
  const d = table(), note = { ...card('涂鸦般的我'), hr: false }, veil = all.find(c => /Signorina/.test(c.name)), lock = card('独来独往的侦探'), trim = card('花蕾绽放//春风烂漫');
  d.seats[0].hrSkips = 1;
  hand(d, [HIGH[0], note, LOW[0]]); eq(Draft.rareOpen(d, 0), false, '旁边那张被隐藏，不逼着拿'); eq(Draft.legalPicks(d, 0).length, 3);
  hand(d, [HIGH[0], note, LOW[0], HIGH[1]]); eq(legal(d), ids(HIGH[1]), '必须拿看得见的；被隐藏的拿不了，也就不会说漏');
  hand(d, [HIGH[0], veil, LOW[0]]); eq(Draft.rareOpen(d, 0), false, '整包的高稀有度都被隐藏'); eq(Draft.legalPicks(d, 0).length, 3);
  hand(d, [HIGH[0], lock, LOW[0], LOW[1]]); eq(Draft.rareOpen(d, 0), false, '被封锁的拿不了，不算'); eq(legal(d), ids(lock, LOW[1]));
  hand(d, [trim, LOW[0]]); eq(Draft.pickWays(d, 0, trim.id).map(w => +w.ok).join(''), '100', '必须拿的时候只能原样拿'); assert.throws(() => pick(d, trim, 0), /这样抓就不算了/);
  d.seats[0].hrSkips = 0; pick(d, trim, 0); eq(Draft.skipsLeft(d, 0), 0, '移除之后不是高稀有度了，也算跳过');
}

// 3) 七个电脑抓满 10 轮，逐抓核对没有人跳过两次；没开这个规则时照旧
for (let k = 0; k < 12; k++) {
  const d = table({ seats: 7, picks: 10, keep: 7, bots: true, cards: [...LOW.slice(0, 75), ...HIGH.slice(0, 37)], seed: 1000 + k * 77 });
  eq(d.phase, 'scramble', '全是电脑也要停下来等 GM');
  for (let s = 1; s <= 7; s++) {
    let skips = 0;
    for (const p of d.draftCapture.picks.filter(x => x.seat === s)) {
      const open = p.rare.some(Boolean) && !(p.lastHR && p.rare.some(x => !x));
      if (open && !p.rare[p.offered.indexOf(p.selected)]) skips++;
    }
    assert.ok(skips <= 1, `${s} 号跳过了 ${skips} 次`); eq(d.seats[s - 1].hrSkips || 0, skips);
  }
  const before = d.seats.map(s => s.picks.slice()); Draft.scramble(d);
  d.seats.forEach((s, i) => { eq(s.picks.join(), before[d.scramble.from[i]].join(), '一整组过去，顺序都不变'); assert.notEqual(s.picks.join(), before[i].join()); eq(s.gave.join(), before[i].join()); });
  eq(d.seats.flatMap(s => s.picks).sort().join(), before.flat().sort().join()); eq(d.phase, 'done', '扰动完不用再点，电脑自己走完');
  d.seats.forEach(s => assert.ok(s.kept.every(id => s.picks.includes(id)), '保留的是换来的牌'));
  eq(table({ seats: 7, picks: 10, keep: 7, bots: true, meow: false, cards: [...LOW.slice(0, 75), ...HIGH.slice(0, 37)], seed: k }).phase, 'done');
}

// 4) 打乱：没有人拿回自己的，每一种换法机会均等（7 人有 1854 种）
for (const [n, kinds] of [[2, 1], [3, 2], [4, 9], [7, 1854]]) {
  const runs = Math.max(4000, kinds * 30), seen = new Map(), to = Array.from({ length: n }, () => Array(n).fill(0));
  for (let r = 0; r < runs; r++) {
    const d = { phase: 'scramble', rngSeed: Math.floor(Math.random() * 2 ** 31), config: {}, log: [], seats: Array.from({ length: n }, (_, i) => ({ picks: [i], records: [{ card: i }] })) };
    Draft.scramble(d); const from = d.seats.map(s => s.picks[0]);
    from.forEach((x, i) => { assert.notEqual(x, i); eq(d.seats[i].records[0].card, x, '[记录]跟着那一组走'); to[i][x]++; }); eq(new Set(from).size, n);
    seen.set(from.join(), (seen.get(from.join()) || 0) + 1);
  }
  eq(seen.size, kinds, `${n} 人应该每种换法都出现`);
  const chi = (list, want) => list.reduce((t, x) => t + (x - want) ** 2 / want, 0), df = kinds - 1;
  if (df) assert.ok(chi([...seen.values()], runs / kinds) < df + 6 * Math.sqrt(2 * df) + 12, `${n} 人：换法分布不均匀`);
  if (n > 2) to.forEach((row, i) => assert.ok(chi(row.filter((_, j) => j !== i), runs / (n - 1)) < (n - 2) + 6 * Math.sqrt(2 * (n - 2)) + 12, `${n} 人：拿到谁的机会不均等`));
}

// 5) 保密：玩家只知道换过了，看不到谁换给谁；自己换出去的还能看
{
  const d = table({ seats: 4, cards: [...LOW.slice(0, 30), ...HIGH.slice(0, 20)], picks: 3 }); while (d.phase === 'drafting') Draft.autoForSeat(d, 0);
  assert.throws(() => Draft.act(d, 0, { type: 'scramble' }), /未知动作/); const mine = d.seats[0].picks.slice(); Draft.scramble(d); assert.throws(() => Draft.scramble(d), /已经扰动过/);
  const v = Draft.viewFor(d, 0, false); eq(Object.keys(v.scramble).join(), 'at'); eq(v.seats[0].gave.join(), mine.join()); assert.ok(v.seats.slice(1).every(s => !('gave' in s) && !('picks' in s)));
  assert.ok([...v.seats[0].picks, ...mine].every(id => v.cards[id]?.body)); assert.ok(!v.log.some(x => /扰动/.test(x.msg) && /P\d/.test(x.msg))); eq(Draft.viewFor(d, null, true).scramble.from.length, 4);
  d.phase = 'done'; assert.ok(Draft.viewFor(d, 0, false).seats.slice(1).every(s => !('gave' in s)));
}
console.log('✓ 喵式轮抽法：高稀有度只能跳过一次、整组打乱、没有人拿回自己的、每种换法机会均等、不泄露谁换给谁');

// 6) 联机：GM 开关规则、点「开始扰动」，之后自动往下走
const PORT = 20000 + Math.floor(Math.random() * 1000), BASE = `http://127.0.0.1:${PORT}`, GM = 'gm-test-key';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-meow-')), L = require('./login.js')(BASE); let srv;
async function post(p, body) {
  body = await L.body(p, body);
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid: 'c' + Math.random(), ...body }) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j;
}
const get = async p => { const r = await fetch(BASE + p), j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j; };
(async () => {
  try {
    srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], { stdio: ['ignore', 'pipe', 'pipe'] });
    srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
    await new Promise((res, rej) => { srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); }); srv.on('exit', c => rej(new Error('server exited ' + c))); });
    const cardIds = [...LOW.slice(0, 20), ...HIGH.slice(0, 12)].map(c => c.id);
    const { id: room } = await post('/api/room/create', { key: GM, name: '喵', config: { seats: 4, picks: 2, keep: 1, packSize: 8 }, cardIds, seats: [{}, {}, {}, { bot: true }] });
    const gm = action => post('/api/room/act', { room, key: GM, action }), state = t => get(`/api/room/state?room=${room}&` + (t ? 'token=' + t : 'key=' + GM));
    eq((await state()).config.meow, false); await gm({ type: 'meow', on: true }); eq((await state()).config.meow, true);
    const p = [], act = (i, action) => post('/api/room/act', { room, token: p[i].token, action });
    for (const name of ['甲', '乙', '丙']) p.push(await L.join(room, { name }, GM));
    eq((await state(p[0].token)).config.meow, true, '玩家看得到开了这条规则'); await assert.rejects(act(0, { type: 'meow', on: false })); eq((await state()).config.meow, true);
    await gm({ type: 'start' }); await assert.rejects(gm({ type: 'meow', on: false }), /409/); await assert.rejects(gm({ type: 'scramble' }), /409/);
    for (let n = 1; n <= 2; n++) for (let i = 0; i < 3; i++) { const v = await state(p[i].token); await act(i, { type: 'pick', pickNo: n, card: Draft.legalPicks(v, p[i].seat)[0] }); }
    const wait = await state(p[0].token); eq(wait.phase, 'scramble'); await assert.rejects(act(0, { type: 'scramble' })); await assert.rejects(act(0, { type: 'wishes', wishes: [] }));
    const before = (await state()).seats.map(s => s.picks.join()); await gm({ type: 'scramble' }); const after = await state(); eq(after.phase, 'wishes');
    after.seats.forEach((s, i) => { assert.notEqual(s.picks.join(), before[i]); eq(s.picks.join(), before[after.scramble.from[i]]); });
    const v = await state(p[0].token); eq(v.scramble.from, undefined); eq(v.seats[0].picks.join(), after.seats[0].picks.join()); assert.ok(!JSON.stringify(v).includes('"from"')); await assert.rejects(gm({ type: 'scramble' }), /已经扰动过/);
    const wishes = Draft.wishCount ? ['Saber', 'Lancer', 'Archer', 'Rider', 'Caster', 'Assassin', 'Berserker'].slice(0, Draft.wishCount()) : [];
    for (let i = 0; i < 3; i++) await act(i, { type: 'wishes', wishes });
    for (let i = 0; i < 3; i++) { const w = await state(p[i].token); eq(w.phase, 'keeping'); await act(i, { type: 'keep', cards: [w.seats[p[i].seat].picks[0]] }); }
    eq((await state()).phase, 'building', '扰动以后不用 GM 再点');
    console.log('✓ 联机：GM 开关规则、开始扰动，玩家点不了；之后志愿、保留、建卡自动往下走');
  } finally { srv?.removeAllListeners('exit'); srv?.kill(); await new Promise(r => setTimeout(r, 300)); fs.rmSync(DATA, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
