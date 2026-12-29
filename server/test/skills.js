'use strict';
/* 技能自动结算的测试：库洛牌替换、蝎毒层数与加伤、白层数改MP上限并到期、常驻行动点、检索、衍生牌加入手牌 */
const path = require('node:path');
const assert = require('node:assert');
const { loadEngines } = require('../engines.js');
const { Gm } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));

const SK = {
  clow: { name: '库洛之书', body: '[被动]本技能不可替换。\n[被动]游戏开始时，将6张库洛牌依次随机替换你的牌堆中的六张牌。\n》》库洛牌·X\n[卡牌6][万色]\n以下效果在其对应时机使用时额外生效：\n[风]攻击命中后，目标本轮动作-1。\n[跳]响应成功后，你本轮和下一轮获得1点[临时]动作。\n[剑]攻击使用时，伤害基准+2。\n[飞]行动阶段消耗1行动点使用：移动至任一相邻地点，无视单向与无法通行。\n[水]攻击使用后，目标下一次响应需额外支付1张牌。\n[镜]响应成功后，消耗1MP立刻对攻击者进行一次与此次攻击同色的普通攻击。' },
  fang: { name: '房宿', body: '[卡牌2][红色]\n攻击命中后令目标获得3层[蝎毒]。\n[蝎毒]：上限9层。持有者受到你造成的攻击伤害时，每有1层，该次伤害+1，然后移除所有层数。回合结束时移除所有层数。' },
  white: { name: '终章创世纪', body: '[被动]每当你使用消耗不小于3点MP 的能力\n时，你获得1层[白]；每当你使用消耗不小于3张牌的能力时，你获得一层[黑]\n[白]：每层白使你的MP上限+1，上限3层，持续3回合。\n[黑]：每层黑使你的手牌上限+1，上限3层，持续3回合。\n*每层[白]/[黑]单独计算持续时间，超出上限时失去最先获得的层数。' },
  wesker: { name: '超人类体能', type: 'noble', body: '[被动]行动点+4。' },
  key: { name: '封印解除', type: 'noble', body: '[CD3]<2MP> 备战环节或战斗阶段使用，从牌堆中检索一张特殊牌加入手牌（若牌堆中没有，则改为摸一张牌）。' },
  ld: { name: '库洛牌转换', type: 'noble', body: '[自由][充能5]战斗阶段，将一张[光与暗（Light & Dark）加入手牌。\n》》光与暗（Light & Dark）\n[卡牌1][万色][临时][抹消]\n攻击使用时，响应难度+1；响应使用时可无视响应难度自动成功。\n[被动] 每当你使用一张特殊牌后，该宝具获得1点充能。' },
};
const sv = abilities => ({ trueName: 'x', cls: 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities });
const g = Gm.newGame({ seed: 7, mapId: 'chains', groups: [
  { name: 'A', start: '', servant: sv([SK.clow, SK.white, SK.key, SK.ld]), usurper: { name: 'u' } },
  { name: 'B', start: '', servant: sv([SK.fang, SK.wesker]), usurper: { name: 'u' } },
] });
const GM = { gm: true };
Gm.act(g, GM, { type: 'start' });
const A = g.groups[0], B = g.groups[1];
const sA = A.units.s, sB = B.units.s;
const all = u => [...u.deck, ...u.hand, ...u.discard].map(id => g.cards[id]);

// 库洛牌：6张不同的，替换掉6张普通牌
const clow = all(sA).filter(c => c.kind === 'token');
assert.strictEqual(clow.length, 6, '6张库洛牌');
assert.strictEqual(new Set(clow.map(c => c.name)).size, 6, '六张各不相同');
assert.strictEqual(all(sA).filter(c => c.kind === 'base').length, 24 - 6, '替换掉了6张普通牌');
const sword = clow.find(c => c.name === '库洛牌·剑');
assert.match(sword.text, /伤害基准\+2/, '剑：伤害基准+2（效果在脚本里，scripts.js 有用例）');
assert.strictEqual(sword.color, 'rainbow');
console.log('✓ 库洛之书：', clow.map(c => c.name).join(' '));

// 常驻：行动点+4
assert.strictEqual(B.apMax, 8, '超人类体能 行动点+4');
console.log('✓ 常驻行动点+4');

// 白：MP上限+1，3回合后到期
const mp0 = sA.mpMax;
Gm.poke(g, sA, 'used', { ab: sA.abilities[0], useMp: 3 }); // 用了一项消耗3MP的能力，自动获得1层
assert.strictEqual(sA.statuses['白'].n, 1);
assert.strictEqual(sA.mpMax, mp0 + 1, '白 MP上限+1');
console.log('✓ [白] 1层 MP上限', mp0, '→', sA.mpMax);

// 检索特殊牌
const before = sA.hand.length;
Gm.act(g, GM, { type: 'advance' }); // 结束准备阶段的弃牌（如有）
const keyAb = sA.abilities.find(a => a.name === '封印解除');
const inPhase = (ph, f) => { const old = g.phase, gr = g.groups[0], w = gr.battle, engaged = gr.engaged; if (ph === 'preparation') gr.engaged = true; if (ph === 'battle') { g.battles.push({ id: 'T', loc: gr.loc, groups: ['g0', 'g1'], order: ['g0', 'g1'], cur: 0, round: 1, started: true, over: false, pending: null, actionsLeft: 5 }); gr.battle = 'T'; } g.phase = ph; try { f(); } finally { g.phase = old; gr.engaged = engaged; if (ph === 'battle') { g.battles.pop(); gr.battle = w; } } };
const useKey = () => Gm.act(g, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: keyAb.id, free: true, mp: 2, seg: 0 });
assert.throws(useKey, /只能在备战环节或战斗阶段使用/); // 原文写明的时机，行动阶段用不了
inPhase('preparation', useKey);
const got = sA.hand.slice(before).map(id => g.cards[id]);
assert.ok(sA.hand.length === before + 1 && ['token', 'ability'].includes(got[0].kind), '检索到特殊牌');
assert.strictEqual(keyAb.cdLeft, 3);
console.log('✓ 检索：', got[0].name);

// 光与暗：充能不足时拒绝；充能够了加入手牌（临时、抹消）
const ldAb = sA.abilities.find(a => a.name === '库洛牌转换');
assert.throws(() => inPhase('battle', () => Gm.act(g, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: ldAb.id, free: true, seg: 0 })), /充能不足/);
ldAb.charge = 5;
inPhase('battle', () => Gm.act(g, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: ldAb.id, free: true, seg: 0 }));
const ld = g.cards[sA.hand[sA.hand.length - 1]];
assert.ok(ld.name.startsWith('光与暗') && ld.temp && ld.erase && ldAb.charge === 0, '光与暗加入手牌');
console.log('✓ 光与暗加入手牌，充能清零');

// 蝎毒：命中后3层；下一次受到攻击伤害时每层+1，然后清空
g.phase = 'battle';
const b = { id: 'bt', loc: A.loc, groups: ['g0', 'g1'], declarer: 'g1', started: true, over: false, round: 1, order: ['g1', 'g0'], cur: 0, actionsLeft: 5, damaged: false, pending: null, rolls: {}, post: {}, log: [] };
g.battles.push(b); A.engaged = B.engaged = true; A.battle = B.battle = 'bt'; A.loc = B.loc;
const fang = all(sB).find(c => c.name === '房宿');
for (const z of ['deck', 'discard']) sB[z] = sB[z].filter(id => id !== fang.id);
if (!sB.hand.includes(fang.id)) sB.hand.push(fang.id);
sB.mp = 9; sA.ac = 0; sA.dr = 0;
const hp0 = sA.hp;
Gm.act(g, { group: 'g1', role: 's' }, { type: 'attack', unit: 's', card: fang.id, targets: ['g0:s'] });
Gm.act(g, { group: 'g0', role: 's' }, { type: 'respond', take: true });
assert.strictEqual(sA.statuses['蝎毒'].n, 3, '命中后3层蝎毒');
assert.strictEqual(hp0 - sA.hp, sB.dmg, '第一下正常伤害');
const card2 = sB.hand.find(id => g.cards[id].kind === 'base');
const hp1 = sA.hp;
Gm.act(g, { group: 'g1', role: 's' }, { type: 'attack', unit: 's', card: card2, declared: 'r', targets: ['g0:s'] });
Gm.act(g, { group: 'g0', role: 's' }, { type: 'respond', take: true });
assert.strictEqual(hp1 - sA.hp, sB.dmg + 3, '蝎毒×3 加3伤害');
assert.ok(!sA.statuses['蝎毒'], '蝎毒清空');
console.log('✓ 蝎毒：3层，下一击 +3 后清空');

// 回合结束：白在第 1+3 回合开始时到期；临时牌消失
g.battles = []; A.engaged = B.engaged = false; A.battle = B.battle = null;
for (let i = 0; i < 3; i++) { g.phase = 'end'; Gm.act(g, GM, { type: 'advance' }); }
assert.ok(!sA.statuses['白'], '白3回合后到期');
assert.strictEqual(sA.mpMax, mp0, 'MP上限恢复');
assert.ok(!sA.hand.concat(sA.deck, sA.discard).some(id => g.cards[id].name.startsWith('光与暗')), '临时牌回合结束消失');
console.log('✓ [白] 到期、MP上限恢复；[临时]光与暗消失');
// 战斗外攻击：备战环节对当前地点所有其他组角色的范围攻击，目标逐个响应/承受，结算完才能推进阶段
{
  const IL = { name: '多元重奏饱和炮击', type: 'noble', body: '[CD4]<3MP+3牌>备战环节使用，对当前地点所有其他组角色进行一次红色攻击，造成[伤害基准*2]点伤害，响应难度为你本回合已使用的技能/宝具数量（至多为3）。\n*若你同时持有[魔法☆红宝石]与[魔法☆蓝宝石]，此次攻击视为[红蓝双色]。' };
  const RUBY = { name: '魔法☆红宝石', body: '[被动]无。' }, SAPH = { name: '魔法☆蓝宝石', body: '[被动]无。' };
  const g2 = Gm.newGame({ seed: 11, mapId: 'chains', groups: [
    { name: 'I', start: '', servant: sv([IL, RUBY, SAPH]), usurper: { name: 'u' } },
    { name: 'J', start: '', servant: sv([SK.fang]), usurper: { name: 'u' } },
    { name: 'K', start: '', servant: sv([SK.fang]), usurper: { name: 'u' } },
  ] });
  Gm.act(g2, GM, { type: 'start' });
  const [I, J, K] = g2.groups; J.loc = I.loc; K.loc = '深渊' === I.loc ? '海底' : '深渊';
  const atkFx = g2.groups[0].units.s.abilities.find(a => a.name === IL.name).fx.segs[0].parts.flatMap(p => p.fx).find(e => e.k === 'attack');
  assert.ok(atkFx.aoe && atkFx.where === 'here' && atkFx.diffDyn === 'used' && atkFx.diffMax === 3 && atkFx.alt.color === 'rb', '解析：范围、当前地点、动态难度、改色');
  g2.phase = 'preparation'; I.engaged = J.engaged = true;
  const sI = I.units.s; sI.mp = 9; sI.usedRound = 1; // 本回合已经用过一个技能
  const ab = sI.abilities.find(a => a.name === IL.name);
  const cards = sI.hand.slice(0, 3);
  const jS = J.units.s, jU = J.units.u; jS.ac = 0; jU.ac = 0; jS.dr = 0; jU.dr = 0;
  const hpS = jS.hp, hpU = jU.hp;
  Gm.act(g2, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: ab.id, seg: 0, mp: 3, cards, attack: { loc: I.loc } });
  const st = g2.strikes[0];
  assert.ok(st && st.pending.type === 'respond', '战斗外攻击在等响应');
  assert.strictEqual(st.pending.queue.map(r => r.split(':')[0]).sort().join(), 'g1,g1','只打到同地点的其他组（K不在这里）');
  assert.strictEqual(st.pending.difficulty, 2, '响应难度=本回合已用技能数（含这次）');
  assert.strictEqual(st.pending.color, 'rb', '同时持有红宝石与蓝宝石：红蓝双色');
  assert.throws(() => Gm.act(g2, GM, { type: 'advance' }), /没结算完/);
  assert.throws(() => Gm.act(g2, { group: 'g1', role: 's' }, { type: 'ready' }), /先处理/);
  // 范围攻击：同组只响应一次——幻身承受，篡者随之一起承受
  assert.strictEqual(st.pending.queue[0], 'g1:s', '同组幻身排在篡者前面');
  Gm.act(g2, { group: 'g1', role: 's' }, { type: 'respond', take: true });
  assert.ok(!g2.strikes.length, '结算完攻击移除');
  assert.strictEqual(hpS - jS.hp, Math.max(0, sI.dmg * 2), '幻身受到 伤害基准×2');
  assert.ok(hpU - jU.hp > 0, '篡者也受到伤害');
  Gm.act(g2, { group: 'g1', role: 's' }, { type: 'ready' });
  console.log('✓ 战斗外范围攻击：只打同地点、动态响应难度2、红蓝双色、同组只响应一次、结算前不能推进');
  // AI 被战斗外攻击时自己响应/承受，不会卡住
  J.bot = { s: true, u: true }; ab.cdLeft = 0; sI.mp = 9;
  g2.round++; Gm.draw(g2, sI, 3);
  Gm.act(g2, { group: 'g0', role: 's' }, { type: 'useAbility', unit: 's', abilityId: ab.id, seg: 0, mp: 3, cards: sI.hand.slice(0, 3), attack: { loc: I.loc } });
  for (let i = 0; i < 10 && g2.strikes.length; i++) Gm.botAct(g2);
  assert.ok(!g2.strikes.length, 'AI处理完了战斗外攻击');
  console.log('✓ AI 目标自动响应战斗外攻击');
}
// 侦查：看到目标地点整个行动点里的进出（不是行动前那一刻）
{
  const g3 = Gm.newGame({ seed: 5, mapId: 'chains', groups: ['S', 'X', 'Y', 'Z'].map(n => ({ name: n, start: '', servant: sv([]), usurper: { name: 'u' } })) });
  Gm.act(g3, GM, { type: 'start' });
  const [S, X, Y, Z] = g3.groups;
  g3.phase = 'action';
  const nodes = Gm.MAPS.chains.nodes.map(n => n.id);
  // 找一个能侦查的目标T，T有两个不同的相邻地点给X离开、Y进入
  let T, sLoc, out, inn;
  for (const l of nodes) {
    for (const t of Gm.scoutTargets(g3, l).main) {
      const adj = Gm.adjMoves(g3, t).map(m => m.to).filter(x => x !== l && x !== t);
      const into = adj.find(a => Gm.adjMoves(g3, a).some(m => m.to === t));
      const away = adj.find(a => a !== into);
      if (into && away) { T = t; sLoc = l; out = away; inn = into; break; }
    }
    if (T) break;
  }
  assert.ok(T, '找到测试地点');
  const far = nodes.find(n => ![T, sLoc, out, inn].includes(n));
  S.loc = sLoc; X.loc = T; Y.loc = inn; Z.loc = far;
  [S, X, Y, Z].forEach(o => { o.adjMoved = false; o.engaged = false; });
  Gm.act(g3, { group: S.id, role: 'u' }, { type: 'submit', action: { kind: 'scout', target: T } });
  Gm.act(g3, { group: Z.id, role: 'u' }, { type: 'submit', action: { kind: 'pass' } });
  Gm.act(g3, { group: X.id, role: 'u' }, { type: 'submit', action: { kind: 'move', mode: 'adj', to: out } });
  Gm.act(g3, { group: Y.id, role: 'u' }, { type: 'submit', action: { kind: 'move', mode: 'adj', to: T } });
  const it = S.intel.find(i => i.loc === T);
  assert.ok(it, '有侦查记录');
  assert.ok(it.units.length === 1 && it.units[0].id === X.id && it.units[0].left && /移动/.test(it.units[0].action), '看到原本在T的X、它的行动和它离开了');
  assert.ok(it.entered.length === 1 && it.entered[0].id === Y.id, '看到这个行动点进入T的Y');
  assert.ok(g3.log.some(l => /侦查/.test(l.text) && /进入：Y/.test(l.text) && /已离开/.test(l.text)), '日志写明离开与进入');
  console.log('✓ 侦查：同一行动点里离开、进入目标地点的组都能看到');
}
// 令咒（秘钥）：开局两枚，主动使用一划要写明用途，只有自己组和GM看到
{
  const g4 = Gm.newGame({ seed: 3, mapId: 'chains', groups: ['P', 'Q'].map(n => ({ name: n, start: '', servant: sv([]), usurper: { name: 'u' } })) });
  Gm.act(g4, GM, { type: 'start' });
  const P = g4.groups[0]; const us = P.units.u;
  assert.strictEqual(us.keys, 2, '篡者开局两枚秘钥（规则书1.6）');
  assert.throws(() => Gm.act(g4, { group: P.id, role: 'u' }, { type: 'useKey', note: '  ' }), /用来做什么/);
  Gm.act(g4, { group: P.id, role: 'u' }, { type: 'useKey', note: '命令幻身全力攻击' });
  assert.strictEqual(us.keys, 1, '用掉一枚');
  const vq = Gm.viewFor(g4, g4.groups[1].id);
  assert.ok(!vq.log.some(l => /命令幻身全力攻击/.test(l.text)), '其他组看不到令咒用途');
  const vp = Gm.viewFor(g4, P.id);
  assert.ok(vp.log.some(l => /命令幻身全力攻击/.test(l.text)), '自己组看得到');
  us.keys = 0;
  assert.throws(() => Gm.act(g4, { group: P.id, role: 'u' }, { type: 'useKey', note: 'x' }), /没有秘钥/);
  console.log('✓ 令咒：开局两枚、写明用途才能用、用途不外泄、用完不能再用');
}
// 职介志愿：按志愿顺序逐轮分配，撞车roll点，没中顺延
{
  const { E } = require('../engines.js').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
  const all = E.RULES.classes.map(c => c.id);
  const N = E.wishCount();
  assert.strictEqual(N, 7, '7个志愿');
  const W = (...first) => first.concat(all.filter(c => !first.includes(c))).slice(0, N);
  const seat = (name, wishes, bot) => ({ name, bot: !!bot, build: { submitted: true, wishes, attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 } } });
  for (let seed = 1; seed <= 40; seed++) {
    const st = { rngSeed: seed, events: [], log: [], seats: [
      seat('A', W('Lancer', 'Archer')), seat('B', W('Lancer', 'Archer')), seat('C', W('Lancer', 'Rider')),
      seat('D', W('Caster')), seat('E', W('Archer', 'Caster', 'Assassin')), seat('F', W('Saber'), true), seat('G', W('Saber', 'Lancer')),
    ] };
    E.resolveClasses(st);
    const got = st.seats.map(s => s.build.cls);
    assert.strictEqual(new Set(got).size, 7, '每人一个不同的职介');
    assert.ok(st.seats.every(s => s.build.clsFixed), '都分配好了');
    const lancer = st.seats.filter(s => s.build.cls === 'Lancer');
    assert.ok(lancer.length === 1 && ['A', 'B', 'C'].includes(lancer[0].name) && lancer[0].build.clsWish === 1, 'Lancer给第一志愿撞车里roll点最大的');
    assert.strictEqual(st.seats[3].build.cls, 'Caster', 'D 第一志愿没人撞，直接拿到');
    assert.strictEqual(st.seats[4].build.cls, 'Archer', 'E 第一志愿Archer没人撞（A、B是第二志愿），直接拿到');
    const lost = st.seats.slice(0, 3).filter(s => s.build.cls !== 'Lancer');
    assert.ok(lost.every(s => s.build.clsWish >= 2), 'Lancer没抢到的顺延到后面的志愿');
    const c = st.seats[2]; if (c.build.cls !== 'Lancer') assert.strictEqual(c.build.cls, 'Rider', 'C 顺延到第二志愿Rider');
    const ev = st.events.find(e => e.type === 'classDraft');
    const fight = ev.rounds.find(r => r.k === 1 && r.cls === 'Lancer');
    assert.ok(fight && fight.rolls.length === 3 && fight.rolls[0].r > fight.rolls[1].r && fight.rolls[0].seat === fight.win, 'roll点记录：3人、最大者获得、没有平点');
    const saber = st.seats.find(s => s.build.cls === 'Saber');
    if (saber.name === 'G') assert.ok(saber.build.saberBonus && !saber.build.submitted, '玩家分到Saber：回去分配+2点');
    else assert.ok(Object.values(saber.build.attrs).reduce((a, b) => a + b, 0) === 12, 'AI分到Saber：自动加2点');
  }
  // 志愿校验
  const bad = E.validateBuild({ seats: [{ kept: [] }], cards: {} }, 0, { wishes: ['Saber', 'Saber'], attrs: {}, tactic: {} });
  assert.ok(bad.some(e => /志愿/.test(e)), '志愿不满7个会报错');
  console.log('✓ 职介志愿：7个志愿逐轮分配、撞车roll点、没中顺延、Saber加点');
}
console.log('全部通过');
