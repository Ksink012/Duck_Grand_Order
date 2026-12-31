'use strict';
/* 抓牌：「仅轮抓内生效，你可以移除……一项……」的卡，移不移除、移除哪一项由抓的人自己定 */
const path = require('node:path');
const assert = require('node:assert');
const { loadEngines } = require('../engines.js');
const { E: Draft, Gm, AN, seed } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const eq = assert.strictEqual, all = Object.values(seed.cards);
const card = name => all.find(c => c.name === name);
const plain = hr => all.filter(c => !!c.hr === hr && !c.location && c.type === 'skill' && !Draft.trimOpts(c).length && !/轮抓|抓取|记录/.test(c.body) && !/爱恋|Signorina|侦探|红色七月|劣根|少年|美少女|涂鸦/.test(c.name));
const LOW = plain(false).slice(0, 12), HIGH = plain(true).slice(0, 12);

/** 开一场抓牌，把 0 号位手里的包换成指定的几张；last = 上一抓拿了高稀有度 */
function table(names, { last = false, bots = false, seats = 2 } = {}) {
  const want = names.map(c => (typeof c === 'string' ? card(c) : c)), cards = [...new Set([...LOW, ...HIGH, ...all.filter(c => Draft.trimOpts(c).length), ...want])];
  const d = Draft.newDraft({ cards, config: { seats, packSize: 4, picks: 3, keep: 2, leftover: 'discard', hrRule: true, rateWindow: false }, seatsInit: Array.from({ length: seats }, (_, i) => ({ name: '玩家' + i, bot: bots && i > 0 })) });
  Draft.start(d);
  const ids = want.map(c => c.id);
  d.packs = d.packs.map((p, i) => (i === d.holder[0] ? ids : p.filter(id => !ids.includes(id))));
  d.packLog = []; Draft.recordRound(d); d.seats[0].lastHR = last;
  return d;
}
const pick = (d, name, trim, type = 'pick', seat = 0) => Draft.act(d, seat, { type, card: card(name) ? card(name).id : name, trim, pickNo: d.pickNo, ...(type === 'repick' ? { previous: d.seats[seat].selection } : {}) });
const rest = d => Draft.act(d, 1, { type: 'pick', card: Draft.legalPicks(d, 1)[0], pickNo: d.pickNo });
const text = (d, name) => d.cards[card(name).id];

// 1) 认得出全部 13 张，写法对得上，移除后不能再移除
{
  const list = all.filter(c => Draft.trimOpts(c).length);
  eq(list.length, 13); eq(list.reduce((n, c) => n + Draft.trimOpts(c).length, 0), 19);
  for (const c of list) for (const [i, o] of Draft.trimOpts(c).entries()) {
    eq(o.hr, !c.hr, c.name + '：有{高稀有度}的移除后没有，没有的移除后加上');
    assert.ok(!o.body.includes(o.cut) && o.cut.length > 8, c.name);
    assert.ok(/仅轮抓内生效/.test(o.body), c.name + '：只移除选中的那一项');
    eq(o.body.split('\n').length + o.rows.length, c.body.split('\n').length);
    eq(Draft.trimOpts({ ...c, body: o.body, hr: o.hr, fxTrim: i }).length, 0);
    assert.ok(AN.analyze(c.name, o.body).script, c.name + '：移除后的写法在对局里也要能自动结算');
  }
  assert.ok(Draft.trimOpts(card('自己//黄昏'))[0].body.split('\n').length === 2, '附注跟着被移除的那一项走');
  assert.ok(!/寰宇漫游/.test(Draft.trimOpts(card('寸心寄云汉'))[0].body), '附带能力的说明一起移除');
  assert.ok(!all.some(c => /仅轮抓/.test(c.body) && /移除本(技能|宝具)中/.test(c.body) && !Draft.trimOpts(c).length), '同一种写法的卡都要认得出');
}

// 2) 不移除：原样抓走，正文和稀有度都不变
{
  const d = table(['花蕾绽放//春风烂漫', '纯白//超越', LOW[0], LOW[1]]); pick(d, '花蕾绽放//春风烂漫'); rest(d);
  eq(text(d, '花蕾绽放//春风烂漫').body, card('花蕾绽放//春风烂漫').body); eq(d.seats[0].lastHR, true);
  const e = table(['纯白//超越', LOW[0], LOW[1]]); pick(e, '纯白//超越', null); rest(e);
  eq(text(e, '纯白//超越').body, card('纯白//超越').body); eq(e.seats[0].lastHR, false); eq(!!text(e, '纯白//超越').hr, false);
}

// 3) 上一抓拿了高稀有度：冬柏这组要先移除一项才能抓；林檎这组只能原样抓
{
  const d = table(['花蕾绽放//春风烂漫', HIGH[0], '纯白//超越', LOW[0]], { last: true }), id = card('花蕾绽放//春风烂漫').id;
  eq(Draft.legalPicks(d, 0).sort().join(), [id, card('纯白//超越').id, LOW[0].id].sort().join());
  eq(Draft.pickWays(d, 0, id).map(w => +w.ok).join(''), '011'); eq(Draft.pickWays(d, 0, card('纯白//超越').id).map(w => +w.ok).join(''), '10'); eq(Draft.pickWays(d, 0, HIGH[0].id).map(w => +w.ok).join(''), '0');
  assert.throws(() => pick(d, '花蕾绽放//春风烂漫'), /先移除一项/); assert.throws(() => pick(d, '纯白//超越', 0), /不能给它加上/); assert.throws(() => pick(d, HIGH[0].id), /不能主动抓取/); assert.throws(() => pick(d, LOW[0].id, 0), /没有这一项/);
  pick(d, '花蕾绽放//春风烂漫', 1); rest(d);
  const c = text(d, '花蕾绽放//春风烂漫'); assert.ok(/洗入你的牌堆/.test(c.body) && !/增伤/.test(c.body)); eq(c.hr, false); eq(d.seats[0].lastHR, false); assert.ok(d.fx.log.some(x => /去掉高稀有度，移除了/.test(x.t)));
}

// 4) 没有这个限制时：林檎这组移除后带上高稀有度，下一抓就受限制
{
  const d = table(['纯白//超越', LOW[0], HIGH[0]]); pick(d, '纯白//超越', 0); rest(d);
  const c = text(d, '纯白//超越'); assert.ok(!/立即死亡/.test(c.body)); eq(c.hr, true); eq(d.seats[0].lastHR, true);
  // 包里全是高稀有度：都能拿，也都能移除
  const e = table(['花蕾绽放//春风烂漫', HIGH[0]], { last: true }); eq(Draft.pickWays(e, 0, card('花蕾绽放//春风烂漫').id).every(w => w.ok), true);
  // 【转学而来的美少女】让旁边的卡不算高稀有度
  const f = table(['花蕾绽放//春风烂漫', '转学而来的美少女', LOW[0]], { last: true }); eq(Draft.pickWays(f, 0, card('花蕾绽放//春风烂漫').id).every(w => w.ok), true);
}

// 5) 换主意：同一张换一种移除法、改抓别的、撤回，都不留下上一次的选择
{
  const d = table(['花蕾绽放//春风烂漫', '绽放//开花的代价', LOW[0]]);
  pick(d, '花蕾绽放//春风烂漫', 0); eq(d.seats[0].trim, 0); pick(d, '花蕾绽放//春风烂漫', 1, 'repick'); eq(d.seats[0].trim, 1); pick(d, '花蕾绽放//春风烂漫', null, 'repick'); eq(d.seats[0].trim, undefined);
  pick(d, '绽放//开花的代价', 1, 'repick'); pick(d, LOW[0].id, null, 'repick'); eq(d.seats[0].trim, undefined);
  pick(d, '绽放//开花的代价', 0, 'repick'); Draft.act(d, 0, { type: 'unpick' }); eq(d.seats[0].trim, undefined); eq(d.seats[0].selection, null);
  pick(d, LOW[0].id); rest(d); eq(text(d, '绽放//开花的代价').body, card('绽放//开花的代价').body);
}

// 6) 别人移除了哪一项看不出来：翻自己看过的包还是原文，本人看到的是移除后的
{
  const d = table(['花蕾绽放//春风烂漫', LOW[0], LOW[1], LOW[2]]), id = card('花蕾绽放//春风烂漫').id;
  d.packLog[0].seats[1] = d.packLog[0].seats[1].concat(id); // 1 号位之前也看过这张
  pick(d, '花蕾绽放//春风烂漫', 0); eq(Draft.viewFor(d, 0, false).seats[0].trim, 0); assert.ok(!('trim' in Draft.viewFor(d, 1, false).seats[0])); rest(d);
  assert.ok(!/洗入你的牌堆/.test(Draft.viewFor(d, 0, false).cards[id].body)); const o = Draft.viewFor(d, 1, false).cards[id]; eq(o.body, card('花蕾绽放//春风烂漫').body); eq(o.hr, true); assert.ok(!('fxTrim' in o) && !('fxWas' in o) && !('fxRare' in o));
}

// 7) 超时代抓：能原样抓就原样抓，只有移除后才拿得了的就移除第一项；AI 会去掉林檎那组的副作用
{
  const d = table(['花蕾绽放//春风烂漫', HIGH[0]]); d.packs[d.holder[0]] = [card('花蕾绽放//春风烂漫').id]; Draft.autoForSeat(d, 0); eq(d.seats[0].trim, undefined); eq(d.seats[0].selection, card('花蕾绽放//春风烂漫').id);
  const e = table(['花蕾绽放//春风烂漫', LOW[0]], { last: true }), want = card('花蕾绽放//春风烂漫').id; // 代抓带一点随机，换种子直到它抓了这张
  for (let i = 0; i < 200 && e.seats[0].selection !== want; i++) { if (e.seats[0].selection) Draft.act(e, 0, { type: 'unpick' }); e.rngSeed = i * 7919 + 1; Draft.autoForSeat(e, 0); }
  eq(e.seats[0].selection, want); eq(e.seats[0].trim, 0);
  const f = table([LOW[0], LOW[1], LOW[2]], { bots: true }), id = card('纯白//超越').id; f.seats[1].selection = null; f.packs[f.holder[1]] = [id]; f.seats[1].lastHR = false; pick(f, LOW[0].id); eq(f.cards[id].hr, true); assert.ok(!/立即死亡/.test(f.cards[id].body));
}

// 8) 抓来的能力带进对局：数值和被动都按移除后的写法结算
{
  const d = table(['纯白//超越', LOW[0]]); pick(d, '纯白//超越', 0); rest(d);
  d.seats[0].kept = d.seats[0].picks.slice(); d.seats[0].build = { cls: 'Saber', attrs: {}, tactic: { r: 8, g: 8, b: 8 } };
  const a = Gm.groupsFromDraft(d, null, 1).groups[0].servant.abilities.find(x => x.name === '纯白//超越'); eq(a.hr, true); eq(AN.analyze(a.name, a.body).script, '纯白//超越#70i9o6');
}
console.log('✓ 抓牌：13 张能移除一项的卡，移不移除、移除哪一项由抓的人自己选；高稀有度限制、换主意、代抓、保密、带进对局都对');
