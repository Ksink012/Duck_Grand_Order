'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { Gm, Chain, R } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const GM = { gm: true };
const act = (g, group, action) => Gm.act(g, { group, role: 's' }, action);
const events = (g, type) => Array.from(g.events.filter(e => e.type === type), e => e.payload);
const pass = (g, id) => act(g, id, { type: 'chainPass' });
const free = { name: '护身', body: '[自由]<1MP>获得3点AC。' };
const heal = { name: '疗愈', body: '[自由]回复2HP。' };
const active = { name: '调息', body: '<1MP>回复3HP。' };

function battle(abilities = [[], []], mode = 'strict') {
  const groups = [...abilities, []].map((list, i) => ({
    name: '组' + i, usurper: { name: '御主' + i, style: 'r' },
    servant: { cls: 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 },
      tactic: { r: 8, g: 8, b: 8 }, abilities: list },
  }));
  const g = Gm.newGame({ seed: 9, groups });
  assert.equal(g.chainMode, 'off');
  Gm.act(g, GM, { type: 'start' });
  const ids = g.groups.slice(0, -1).map(y => y.id);
  const b = { id: 'duel', loc: g.groups[0].loc, groups: ids, cur: 0, pending: null, rolls: {}, post: {} };
  g.battles = [b]; g.phase = 'preparation';
  for (const y of g.groups.slice(0, -1)) Object.assign(y, { loc: b.loc, engaged: true, battle: b.id });
  Gm.act(g, GM, { type: 'advance' });
  assert.equal(g.phase, 'battle');
  assert.equal(events(g, 'BATTLE_START').length, 1);
  assert.ok(events(g, 'TURN_START').length && events(g, 'ROUND_START').length);
  Object.assign(b, { order: ids.slice(), cur: 0, actionsLeft: 5, round: 3 });
  for (const y of g.groups) for (const u of Object.values(y.units)) {
    Object.assign(u, { hp: 20, hpMax: 30, mp: 4, mpMax: 8, extraMp: 0, hand: [], ac: 0, dr: 0, dmg: 6 });
  }
  if (mode) act(g, 'g0', { type: 'setChainMode', mode });
  return g;
}

function card(g, i, color) {
  const id = 'test' + g.nextId++;
  g.cards[id] = { id, name: color, color, kind: 'base' };
  g.groups[i].units.s.hand.push(id);
  return id;
}
function attack(g) {
  act(g, 'g0', { type: 'attack', card: card(g, 0, 'r'), targets: ['g1:s'] });
}
function use(g, i, mp = 0, index = 0, opts = {}) {
  const y = g.groups[i];
  act(g, y.id, { type: 'useAbility', abilityId: y.units.s.abilities[index].id, mp, ...opts });
}
function passAll(g, ids) {
  const b = g.battles[0];
  for (const id of ids) {
    assert.equal(b.chain.window.priorityGroup, id);
    pass(g, id);
  }
  assert.equal(b.chain.window, null);
  assert.equal(b.chain.frames.length, 0);
  assert.equal(b.chain.resolving, false);
}

{
  const c = Chain.create('c');
  const frames = ['A', 'B', 'C'].map(name => Chain.push(c, { kind: 'free', name, payload: { secret: true } }));
  assert.ok(frames.every((f, i) => f.seq === i + 1 && f.status === 'pending'));
  const w = Chain.openWindow(c, ['a', 'b', 'c'], 'b', 'C');
  assert.throws(() => Chain.pass(c, 'a'), /优先权/);
  assert.equal(Chain.pass(c, 'b').closed, false);
  assert.equal(w.priorityGroup, 'c');
  Chain.markUsedFree(c, 'a:s', 'skill');
  assert.ok(Chain.hasUsedFree(c, 'a:s', 'skill'));
  assert.ok(!Chain.hasUsedFree(c, 'a:u', 'skill'));
  const v = Chain.snapshot(c);
  assert.ok(!JSON.stringify(v).includes('secret'));
  assert.throws(() => v.frames[0].targets.push('a:s'), /extensible|read.only|frozen/i);
  Chain.pass(c, 'c');
  assert.ok(Chain.pass(c, 'a').closed && !c.window);
  assert.ok(Chain.negate(c, frames[1].id));
  assert.ok(!Chain.negate(c, frames[1].id));
  assert.equal(Chain.popNext(c).name, 'C');
  assert.equal(Chain.popNext(c).status, 'negated');
  assert.equal(Chain.popNext(c).name, 'A');
  assert.equal(Chain.popNext(c), null);
  console.log('✓ SGChain 压栈、轮转、无效化和只读快照');
}

for (const negate of [false, true]) {
  let g = battle([[active], [free], [heal]]);
  use(g, 0, 1);
  use(g, 1, 1);
  use(g, 2);
  // 服务端落盘再恢复后，后续结算不能依赖闭包或旧对象引用。
  g = JSON.parse(JSON.stringify(g));
  const b = g.battles[0], [a, t, r] = g.groups.map(y => y.units.s);
  assert.deepEqual(b.chain.frames.map(f => f.kind), ['ability', 'free', 'free']);
  assert.deepEqual([a.hp, t.ac, r.hp, a.mp, t.mp], [20, 0, 20, 3, 3]);
  const frameId = b.chain.frames[1].id;
  if (negate) act(g, 'g0', { type: 'chainNegate', frameId });
  pass(g, 'g0');
  assert.throws(() => use(g, 1, 1), /同一时点/);
  assert.equal(t.mp, 3);
  passAll(g, ['g1', 'g2']);
  assert.deepEqual(events(g, 'CHAIN_POP').map(e => e.name), ['疗愈', '护身', '调息']);
  assert.deepEqual(events(g, 'CHAIN_RESOLVE').map(e => e.name), negate ? ['疗愈', '调息'] : ['疗愈', '护身', '调息']);
  assert.deepEqual(events(g, 'CHAIN_NEGATED').map(e => e.frameId), negate ? [frameId] : []);
  assert.deepEqual([a.hp, t.ac, r.hp], [23, negate ? 0 : 3, 22]);
  use(g, 1, 1);
  passAll(g, ['g2', 'g0', 'g1']);
  assert.equal(t.ac, negate ? 3 : 6);
  console.log(negate ? '✓ 中间帧无效化跳过效果，下一时点可再次使用' : '✓ 三层实际效果按 C → B → A 结算，同一时点拒绝重复自由能力');
}

{
  const g = battle([[], [active], [free]]), b = g.battles[0];
  attack(g);
  assert.equal(b.pending, null);
  assert.deepEqual(Array.from(b.chain.window.eligibleGroups), ['g0', 'g1', 'g2']);
  assert.throws(() => pass(g, 'g2'), /优先权/);
  assert.throws(() => use(g, 2, 1), /优先权/);
  assert.throws(() => use(g, 1, 1, 0, { free: true }), /自由/);
  assert.throws(() => act(g, 'g0', { type: 'endTurn' }), /优先权/);
  pass(g, 'g1');
  use(g, 2, 1);
  assert.equal(b.chain.window.passedGroups.length, 0);
  assert.equal(Gm.viewFor(g, 'g1').battles[0].chain.window.usedFree['g2:s'], undefined);
  assert.ok(!('payload' in Gm.viewFor(g, 'g1').battles[0].chain.frames[0]));
  assert.equal(Gm.viewFor(g, 'g3').battles.length, 0);
  passAll(g, ['g0', 'g1', 'g2']);
  assert.equal(b.pending.type, 'respond');
  act(g, 'g1', { type: 'respond', cards: [card(g, 1, 'b')] });
  assert.equal(events(g, 'RESPOND_CARDS').length, 1);
  assert.equal(events(g, 'ATTACK_MISS').length, 1);
  assert.equal(events(g, 'DAMAGE_DEALT').length, 0);
  console.log('✓ strict 按顺位轮转，响应重置让过记录，清栈后才处理出牌格挡');
}

{
  for (const block of ['none', 'cd', 'off', 'mp', 'live']) {
    const g = battle([[], block === 'none' ? [] : [free]], 'auto'), b = g.battles[0];
    const t = g.groups[1].units.s;
    if (block === 'cd') t.abilities[0].cdLeft = 1;
    if (block === 'off') t.abilities[0].off = [{ until: 'game' }];
    if (block === 'mp') t.mp = 0;
    attack(g);
    if (block === 'live') {
      assert.equal(b.chain.window.priorityGroup, 'g1');
      assert.throws(() => use(g, 1), /MP/);
      use(g, 1, 1);
      assert.equal(t.ac, 3);
    } else assert.equal(events(g, 'CHAIN_OPEN').length, 0, block);
    assert.equal(b.chain.window, null);
    assert.equal(b.pending.type, 'respond');
  }
  for (const [type, s, u, open] of [['noble', 1, 2, 1], ['noble', 1, 1, 0], ['skill', 1, 2, 0], ['noble', 0, 3, 1]]) { // 宝具的MP两个人可以凑
    const g = battle([[], [{ ...free, type, body: '[自由]<3MP>获得3点AC。' }]], 'auto'), y = g.groups[1].units;
    y.s.mp = s; y.u.mp = u; attack(g);
    assert.equal(events(g, 'CHAIN_OPEN').length, open, [type, s, u].join());
    if (open) { use(g, 1, 3, 0, { mateMp: u }); assert.equal(y.s.ac, 3); assert.equal(y.s.mp + y.u.mp, 0); }
  }
  const g = battle([[], []], 'auto'), b = g.battles[0];
  g.groups[1].counterKey = 1;
  const keys = g.groups[1].units.u.keys;
  attack(g);
  assert.equal(b.chain.window.priorityGroup, 'g1');
  act(g, 'g1', { type: 'useKey', use: 'counter' });
  assert.equal(b.pending, null);
  assert.equal(g.groups[1].units.u.keys, keys - 1);
  assert.equal(events(g, 'CHAIN_NEGATED')[0].kind, 'attack');
  console.log('✓ auto 筛选 CD、失效、MP、自由能力及圣堂秘钥反制');
}

{
  const g = battle(), b = g.battles[0], t = g.groups[1].units.s;
  attack(g);
  act(g, 'g1', { type: 'useKey', use: 'mp', unit: 's' });
  assert.equal(t.mp, 4);
  assert.equal(b.chain.frames.at(-1).kind, 'key');
  Gm.act(g, GM, { type: 'chainNegate', frameId: b.chain.frames[0].id });
  g.groups[0].bot = { s: true, u: true };
  assert.equal(Gm.botAct(g).type, 'chainPass');
  assert.equal(Gm.botAct(g), null);
  g.groups[1].bot = { s: true, u: true };
  assert.equal(Gm.botAct(g).type, 'chainPass');
  assert.equal(t.mp, 8);
  assert.equal(b.chain.window, null);
  assert.equal(b.pending, null);
  assert.equal(events(g, 'KEY_USED').length, 1);
  console.log('✓ 秘钥延迟生效、GM 无效化、AI 让过并等待真人');
}

{
  const g = battle([[], []], null);
  assert.throws(() => Gm.act(g, GM, { type: 'setChainMode', mode: 'bad' }), /模式/);
  const t = g.groups[1].units.s;
  t.ac = 2; t.dr = 1;
  attack(g);
  assert.equal(events(g, 'CHAIN_PUSH').length, 0);
  act(g, 'g1', { type: 'respond', take: true });
  const dmg = events(g, 'DAMAGE_DEALT').at(-1);
  assert.deepEqual({ ...dmg }, { target: t.ref, before: 20, after: 17, dmg: 3, absorbed: 2, reduced: 1, dmgType: 'normal' });
  assert.equal(t.hp, dmg.after);
  // 攻击方看得到打了几点，但看不到对方剩余生命；没参战的组什么都收不到
  const seen = events(Gm.viewFor(g, 'g0'), 'DAMAGE_DEALT');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].dmg, 3);
  assert.ok(!('before' in seen[0]) && !('after' in seen[0]));
  assert.equal(events(Gm.viewFor(g, 'g1'), 'DAMAGE_DEALT')[0].after, 17);
  assert.equal(events(Gm.viewFor(g, 'g2'), 'DAMAGE_DEALT').length, 0);
  // 篡者的地点牌可以当无色攻击打出：花 1 魔力 1 动作，打完进弃牌堆
  const y = g.groups[0].units.u, id = y.deck.find(k => g.cards[k].kind === 'loc'), left = g.battles[0].actionsLeft;
  y.deck = y.deck.filter(k => k !== id); y.hand.push(id); t.ac = t.dr = 0;
  act(g, 'g0', { type: 'attack', unit: 'u', source: 'card', card: id, declared: 'none', targets: [t.ref] });
  act(g, 'g1', { type: 'respond', take: true });
  assert.equal(events(Gm.viewFor(g, 'g0'), 'DAMAGE_DEALT').at(-1).dmg, 6);
  assert.ok(y.mp === 3 && g.battles[0].actionsLeft === left - 1 && y.discard.includes(id));
  Gm.act(g, GM, { type: 'damage', unit: t.ref, amount: 2, dmgType: 'true' });
  assert.equal(events(g, 'DAMAGE_DEALT').at(-1).dmgType, 'true');
  Gm.act(g, GM, { type: 'setChainMode', mode: 'strict' });
  assert.equal(Gm.viewFor(g, 'g0').chainMode, 'strict');
  const src = { hand: ['secret'] };
  Chain.emitEvent(g, 'PRIVATE', src, ['g1']);
  src.hand.length = 0;
  const own = Gm.viewFor(g, 'g1'), foe = Gm.viewFor(g, 'g0'), gm = Gm.viewFor(g, null);
  assert.equal(own.events.at(-1).payload.hand[0], 'secret');
  own.events.at(-1).payload.hand.length = 0;
  assert.equal(g.events.at(-1).payload.hand[0], 'secret');
  assert.equal(events(foe, 'PRIVATE').length, 0);
  assert.equal(gm.events.length, g.events.length);
  assert.equal(foe.eventSeq, g.eventSeq);
  for (let i = 0; i < 205; i++) Chain.emitEvent(g, 'TEST', { i });
  assert.equal(g.events.length, 200);
  assert.equal(g.events[0].payload.i, 5);
  assert.ok(g.events.every((e, i) => e.seq === g.eventSeq - 199 + i && Number.isFinite(e.at)));
  console.log('✓ off 兼容、伤害明细、私密事件隔离、递增序号和 200 条上限');
}
{
  const g = battle([[], [{ name: '还击', body: '[自由]<1MP>对目标进行一次红色攻击。' }]]);
  const b = g.battles[0];
  attack(g);
  assert.throws(() => use(g, 1, 1, 0, { attack: { targets: ['g2:s'] } }), /对手/);
  use(g, 1, 1, 0, { attack: { targets: ['g0:s'] } });
  pass(g, 'g0'); pass(g, 'g1');
  assert.equal(b.chain.frames.at(-1).srcGroup, 'g1');
  pass(g, 'g0'); pass(g, 'g1');
  assert.equal(b.pending.from, 'g1:s');
  assert.equal(b.chain.frames.length, 1);
  assert.equal(b.actionsLeft, 4);
  act(g, 'g0', { type: 'respond', take: true });
  assert.equal(b.pending.from, 'g0:s');
  assert.equal(b.chain.frames.length, 0);
  assert.equal(g.groups[0].units.s.hp, 14);
  act(g, 'g1', { type: 'respond', take: true });
  assert.equal(g.groups[1].units.s.hp, 14);
  console.log('✓ 自由能力追加攻击先响应，再恢复原攻击，不多扣动作');
}

{
  const g = battle([[], []], 'auto'), b = g.battles[0];
  const t = g.groups[1].units.s;
  t.hp = 2;
  act(g, 'g0', { type: 'attack', unit: 'u', source: 'style', targets: [t.ref] });
  assert.equal(events(g, 'CHAIN_PUSH')[0].kind, 'style');
  act(g, 'g1', { type: 'respond', take: true });
  assert.equal(events(g, 'UNIT_DYING').at(-1).unit, t.ref);
  act(g, 'g1', { type: 'death', useKey: false });
  assert.equal(events(g, 'UNIT_DEFEATED')[0].unit, t.ref);
  const end = events(g, 'BATTLE_END').at(-1);
  assert.ok(end.why && end.endRound === b.round && end.summary.groups.find(y => y.id === 'g1').s.dead);
  assert.equal(events(Gm.viewFor(g, 'g2'), 'BATTLE_END').length, 0);
  console.log('✓ 战术风格、濒死、随之退场及战斗摘要按视角记录');
}

{
  const sword = R.classes.find(c => c.id === 'Saber').abilities.find(a => a.name === '辉煌之剑');
  const g = battle([[{ name: sword.name, body: sword.text, type: 'class' }], []]);
  card(g, 0, 'g'); card(g, 0, 'b');
  g.groups[1].units.u.style = 'b';
  attack(g);
  passAll(g, ['g1', 'g0']);
  act(g, 'g1', { type: 'respond', style: true });
  const ask = events(Gm.viewFor(g, 'g0'), 'ASK_OPEN').at(-1);
  assert.equal(ask.name, sword.name);
  assert.equal(events(Gm.viewFor(g, 'g1'), 'ASK_OPEN').length, 0);
  act(g, 'g0', { type: 'choose', id: ask.id, pick: [] });
  assert.equal(g.battles[0].pending, null);
  console.log('✓ 原有反制询问可继续结算，ASK_OPEN 只发给选择方');
}

{
  const g = battle([[heal], [free]], 'auto'), b = g.battles[0];
  use(g, 0);
  assert.equal(b.chain.window.priorityGroup, 'g1');
  use(g, 1, 1);
  assert.equal(b.chain.window, null, '已用的自由能力不能再触发自动等待');
  assert.deepEqual(events(g, 'CHAIN_RESOLVE').map(e => e.name), ['护身', '疗愈']);
  const seq = g.eventSeq;
  Gm.act(g, GM, { type: 'undo' });
  assert.equal(g.battles[0].chain.window.priorityGroup, 'g1');
  pass(g, 'g1');
  assert.ok(events(g, 'CHAIN_RESOLVE').length === 1 && g.events.at(-1).seq > seq);
  console.log('✓ 自动模式排除本时点已用能力，撤销后恢复优先权且不复用事件序号');
}

{
  const g = Gm.newGame({ seed: 9, groups: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] });
  Gm.act(g, GM, { type: 'start' });
  if (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  const [x, y, z] = g.groups;
  const to = Gm.adjMoves(g, x.loc, x)[0].to;
  act(g, x.id, { type: 'submit', action: { kind: 'move', mode: 'adj', to } });
  act(g, y.id, { type: 'submit', action: { kind: 'scout', target: y.loc } });
  act(g, z.id, { type: 'submit', action: { kind: 'pass' } });
  assert.equal(events(Gm.viewFor(g, x.id), 'MOVE').at(-1).to, to);
  assert.equal(events(Gm.viewFor(g, y.id), 'SCOUT').at(-1).loc, y.loc);
  assert.ok(!Gm.viewFor(g, z.id).events.some(e => ['SCOUT', 'MOVE'].includes(e.type)));
  console.log('✓ 实际移动和侦查结果只对本组及 GM 可见');
}

console.log('全部通过');
