'use strict';
/* 自动结算第二批：事件触发的被动（响应/普通攻击/特殊牌/掉血/击杀）、充能、形态切换牌、
 * “直至该次战斗阶段结束”的临时数值、“且”连接的复合效果 */
const path = require('node:path');
const assert = require('node:assert');
const { loadEngines } = require('../engines.js');
const { Gm, AN } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));

// 解析
{
  const r = AN.analyze('收服', '[自由][充能12/24]选择一张你的手牌替换为库洛牌。\n[被动]每当你成功响应一次攻击，本技能充能+1；每当你所在组击杀一名其他组角色，本技能充能+12。');  // 少写两个字：收服已有脚本，这里测的是解析
  const ps = r.segs[1].parts;
  assert.strictEqual(JSON.stringify(ps.map(p => p.evt)), JSON.stringify(['respond', 'kill']));
  assert.strictEqual(JSON.stringify(ps.map(p => p.fx[0])), JSON.stringify([{ k: 'charge', n: 1 }, { k: 'charge', n: 12 }]));
  assert.ok(ps.every(p => !p.gm.length));
  const r2 = AN.analyze('肉身成圣', '[被动]每当你进行一次响应后，本技能获得1点充能且你获得1点[临时]AC。');
  assert.strictEqual(r2.segs[0].parts[0].fx[0].k, 'multi');
  const r3 = AN.analyze('满开', '[CD3]战斗阶段使用，直至该次战斗阶段结束，你的伤害基准+3，动作+1。');
  assert.strictEqual(JSON.stringify(r3.segs[0].parts[0].fx.map(e => e.until)), JSON.stringify(['battleEnd', 'battleEnd']));
  assert.strictEqual(r3.segs[0].parts[0].gm.length, 0);
  console.log('✓ 解析：每当…充能+N、且连接、直至战斗阶段结束');
}

const IMPACT = { name: '双叶·Impact', body: '[被动]游戏开始时/替换上此技能时，将[Naked Impact]洗入牌堆；被替换下时移除这张牌。\n[充能3]充能满时，[Naked Impact]变为[Vivid Impact]；[Vivid Impact]使用后变回[Naked Impact]，充能清零。\n》》[Naked Impact][卡牌1][蓝色] 响应成功后，你抽一张牌。\n》》[Vivid Impact][卡牌1][红蓝双色] 攻击使用时，响应难度+1，具有2点增伤。' };
const BLACK = { name: '连续黑闪', body: '[被动][充能5]当你使用手牌进行攻击时，触发以下效果——该次攻击无法被卡牌响应且造成固定伤害。\n[被动]每当你进行一次普通攻击后，本基础技能获得1点充能。' };
const RING = { name: '无明幽环', type: 'noble', body: '[充能3/4]战斗阶段使用，对一名其他组角色进行一次响应难度为2的[无色]攻击。\n[被动]每当你的HP减少时，该宝具获得1点充能。' };
const BLOOM = { name: '满开', type: 'noble', body: '[CD3]战斗阶段使用，直至该次战斗阶段结束，你的伤害基准+3，动作+1。' };
const sv = abilities => ({ trueName: 'x', cls: 'Saber', attrs: { str: 2, end: 5, agi: 2, mag: 5, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities });
const g = Gm.newGame({ seed: 5, mapId: 'chains', groups: [
  { name: 'A', servant: sv([IMPACT, BLACK, BLOOM]), usurper: { name: 'u' } },
  { name: 'B', servant: sv([RING]), usurper: { name: 'u' } },
] });
const GM = { gm: true };
Gm.act(g, GM, { type: 'start' });
const A = g.groups[0], B = g.groups[1], sA = A.units.s, sB = B.units.s;
const all = u => [...u.deck, ...u.hand, ...u.discard];
const ab = (u, n) => u.abilities.find(a => a.name === n);

g.phase = 'battle';
const b = { id: 'bt', loc: A.loc, groups: ['g0', 'g1'], declarer: 'g0', started: true, over: false, round: 1, order: ['g0', 'g1'], cur: 0, actionsLeft: 9, damaged: false, pending: null, rolls: {}, post: {}, log: [] };
g.battles.push(b); A.engaged = B.engaged = true; A.battle = B.battle = 'bt'; B.loc = A.loc;
sA.mp = sA.mpMax = 20; sB.ac = 0; sB.dr = 0;

// 普通攻击 → 连续黑闪充能；被打掉血 → 无明幽环充能
const base = sA.hand.find(id => g.cards[id].kind === 'base');
const col = g.cards[base].color;
Gm.act(g, { group: 'g0', role: 's' }, { type: 'attack', unit: 's', card: base, declared: col === 'rainbow' ? 'r' : undefined, targets: ['g1:s'] });
assert.strictEqual(ab(sA, '连续黑闪').charge, 1, '普通攻击后充能+1');
Gm.act(g, { group: 'g1', role: 's' }, { type: 'respond', take: true });
assert.strictEqual(ab(sB, '无明幽环').charge, 1, 'HP减少后宝具充能+1');
console.log('✓ 事件充能：普通攻击后、HP减少时');

// 形态切换：充能满时 Naked → Vivid；Vivid 用掉后变回，充能清零
const impact = ab(sA, '双叶·Impact');
const nakedId = all(sA).find(id => g.cards[id].name === 'Naked Impact');
assert.ok(nakedId, 'Naked Impact 洗入牌堆');
// 合体充能要玩家自己选给哪项能力，所以走手动+1；手动加满同样会换牌
impact.charge = 2;
Gm.act(g, { group: 'g0', role: 's' }, { type: 'self', unit: 's', field: 'charge:' + impact.id, delta: 1 });
assert.strictEqual(g.cards[nakedId].name, 'Vivid Impact', '充能满时变为 Vivid');
assert.strictEqual(g.cards[nakedId].color, 'rb');
for (const z of ['deck', 'discard']) sA[z] = sA[z].filter(id => id !== nakedId);
if (!sA.hand.includes(nakedId)) sA.hand.push(nakedId);
Gm.act(g, { group: 'g0', role: 's' }, { type: 'attack', unit: 's', card: nakedId, declared: 'r', targets: ['g1:s'] });
assert.strictEqual(g.cards[nakedId].name, 'Naked Impact', '用掉后变回 Naked');
assert.strictEqual(impact.charge, 0, '充能清零');
Gm.act(g, { group: 'g1', role: 's' }, { type: 'respond', take: true });
console.log('✓ 形态切换牌：Naked ⇄ Vivid，充能清零');

// 满开：直至该次战斗阶段结束伤害基准+3，战斗结束收回
const dmg0 = sA.dmg, act0 = sA.actions;
Gm.act(g, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: ab(sA, '满开').id, free: true, seg: 0 });
assert.strictEqual(sA.dmg, dmg0 + 3);
assert.strictEqual(sA.actions, act0 + 1);
Gm.act(g, GM, { type: 'endBattle', battle: 'bt' });
assert.strictEqual(sA.dmg, dmg0, '战斗结束伤害基准恢复');
assert.strictEqual(sA.actions, act0);
console.log('✓ 临时数值：战斗阶段结束时收回');
console.log('全部通过');
