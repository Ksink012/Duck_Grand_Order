'use strict';
/* 规则书1.7 / 御主1.5：击杀奖励、阿克夏之钥（降落、秘钥补给、输入魔力、携带）、秘钥①②、战术风格（万色、代付） */
const path = require('node:path');
const assert = require('node:assert');
const { loadEngines } = require('../engines.js');
const { Gm, R, AN, seed } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));

const GM = { gm: true };
const sv = abilities => ({ trueName: 'x', cls: 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities: abilities || [] });
const mk = (names, us) => {
  const g = Gm.newGame({ seed: 11, mapId: 'chains', groups: names.map((n, i) => ({ name: n, start: '', servant: sv(), usurper: Object.assign({ name: 'u' + n }, (us || {})[n] || {}) })) });
  Gm.act(g, GM, { type: 'start' });
  while (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  return g;
};
const P = (g, i) => ({ group: g.groups[i].id, role: 'u' });
// 把对局推进到下一回合的行动阶段（所有人放弃行动）
function nextRound(g) {
  const r = g.round;
  for (let i = 0; i < 40 && !(g.round > r && g.phase === 'action'); i++) Gm.act(g, GM, { type: 'advance' });
  assert.ok(g.round > r && g.phase === 'action', '进入下一回合行动阶段');
}

// ---------- 时缝之战 V1.7 / 御主 V1.5 ----------
const skill = name => {
  const cls = R.classes.flatMap(c => c.abilities).find(a => a.name === name);
  if (cls) return { name, body: cls.text, type: 'class' };
  const c = Object.values(seed.cards).find(a => a.name === name);
  assert.ok(c, name);
  return { name, body: c.body, type: c.type };
};
const give = (g, u, color, extra) => {
  const id = 'test' + g.nextId++;
  g.cards[id] = { id, kind: 'base', name: color, color, ...extra };
  u.hand.push(id);
  return id;
};
const submit = (g, i, action = { kind: 'pass' }) => Gm.act(g, P(g, i), { type: 'submit', action });
const take = (g, i = 1) => Gm.act(g, P(g, i), { type: 'respond', take: true });
function duel(left = [], right = []) {
  const g = Gm.newGame({ seed: 9, mapId: 'chains', groups: [left, right, []].map((l, i) => ({
    name: 'PQR'[i], start: '', servant: sv(l.map(a => typeof a === 'string' ? skill(a) : a)), usurper: { name: 'u' + i }
  })) });
  Gm.act(g, GM, { type: 'start' });
  const [p, q, r] = g.groups;
  q.loc = p.loc;
  const b = { id: 'test', groups: [p.id, q.id], order: [p.id, q.id], loc: p.loc, cur: 0, started: true, over: false, round: 3, actionsLeft: 9, damaged: false, post: {}, rolls: {} };
  g.phase = 'battle'; g.battles = [b];
  for (const y of [p, q]) {
    y.engaged = true; y.battle = b.id;
    for (const u of Object.values(y.units)) Object.assign(u, { hp: 30, hpMax: 40, dmg: 4, hand: [], ac: 0, dr: 0, mp: 8, mpMax: 8, extraMp: 0 });
  }
  const s = p.units.s, t = q.units.s;
  const attack = (color = 'r', opts) => Gm.act(g, P(g, 0), { type: 'attack', unit: 's', card: give(g, s, color), targets: [t.ref], ...opts });
  const use = (opts, i = 0) => Gm.act(g, P(g, 0), { type: 'useAbility', unit: 's', abilityId: s.abilities[i].id, ...opts });
  return { g, b, p, q, r, s, t, attack, use };
}

for (const [real, guess, ok] of [
  ['迅龙（怪物猎人）', '迅龙', true],
  ['哈特·沃尔特克斯（大逆转裁判）', '哈特·沃尔特克斯', true],
  ['迅龙(猎人(旧版))', '迅龙（别名（甲））', true],
  ['迅龙（怪物猎人）', '火龙', false],
  ['（甲）', '(乙)', false],
]) {
  const { g, p, q, t } = duel();
  t.name = real;
  Gm.act(g, P(g, 0), { type: 'trueName', target: q.id, name: guess });
  assert.strictEqual(p.tn[q.id].ok, ok);
  const events = g.events.filter(e => e.type === 'TRUE_NAME');
  assert.strictEqual(events.length, 1);
  const { payload, vis } = events[0];
  assert.deepStrictEqual([...vis], [p.id]);
  assert.strictEqual(payload.ok, ok);
  assert.strictEqual(payload.guess, guess);
  assert.strictEqual(payload.real, ok ? real : undefined);
  assert.strictEqual(payload.targetUnit, t.ref);
  assert.strictEqual(payload.targetName, q.name);
  assert.ok(!('loc' in payload), '看破事件不能带对方地点');
}

{
  const analyzed = Object.values(seed.cards)
    .filter(c => ['超深空视场', '圆环之理'].includes(c.name))
    .map(c => AN.analyze(c.name, c.body));
  const field = analyzed.find(a => a.name === '超深空视场');
  const ring = analyzed.find(a => a.script === '圆环之理#1pnkahs');
  assert.deepStrictEqual(Array.from(field.segs, s => s.passive), [false, true]);
  assert.deepStrictEqual(Array.from(ring.segs.slice(1), s => s.passive), [true, false, true, false]);
}

for (const name of ['战鬼形态', '酒']) {
  const { g, s, use } = duel([name]);
  const opts = name === '酒' ? { mp: 1, actions: 1 } : {};
  const activate = () => use({ ...opts });
  give(g, s, 'r', { kind: 'ability', abilityId: 'other' });
  assert.throws(activate, /手里没有对应的能力牌/);
  const card = { kind: 'ability', abilityId: s.abilities[0].id, name };
  const blocked = give(g, s, 'none', { ...card, lockedRound: g.round });
  assert.throws(activate, /手里没有对应的能力牌/);
  const id = give(g, s, 'none', card);
  activate();
  assert.ok(s.hand.includes(blocked));
  assert.ok(!s.hand.includes(id) && s.discard.includes(id));
}
// ---------- 击杀奖励 ----------
{
  const g = mk(['P', 'Q', 'R']);
  const [p, q] = g.groups;
  q.units.s.lastHitBy = p.id;
  Gm.act(g, GM, { type: 'kill', unit: q.units.s.ref });
  assert.strictEqual(p.reward.length, 1, '击杀者获得一份待领取的奖励');
  assert.strictEqual(p.kills, 1);
  const s = p.units.s;
  s.mp = 0; s.hp = 5; s.discard.push(...s.hand.splice(0, 3));
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'killReward', unit: 's', bonus: 'cd', cds: [] }), /CD/);
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'killReward', unit: 's', bonus: 'cd', cds: ['x', 'x'] }), /重复/);
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'killReward', unit: 's', bonus: 'attrs', attrs: { str: 2 } }), /非法参战者/);
  Gm.act(g, P(g, 0), { type: 'killReward', unit: 's', bonus: 'heal' });
  assert.strictEqual(s.mp, s.mpMax, '回满MP');
  assert.strictEqual(s.hand.length, s.handLimit, '抽到手牌上限');
  assert.strictEqual(s.hp, s.hpMax, '③回满HP');
  assert.strictEqual(p.reward.length, 0, '领完了');
  assert.ok(!Gm.viewFor(g, g.groups[2].id, 's').log.some(l => /击杀奖励（/.test(l.text)), '奖励内容不外泄');
  // ④ 非法参战者：幻身2点属性提升
  const g2 = mk(['P', 'Q', 'R'], { P: { arch: '非法参战者' } });
  const [p2, q2] = g2.groups; q2.units.s.lastHitBy = p2.id; Gm.act(g2, GM, { type: 'kill', unit: q2.units.s.ref });
  const s2 = p2.units.s; const hp0 = s2.hpMax, dmg0 = s2.dmg;
  Gm.act(g2, P(g2, 0), { type: 'killReward', unit: 's', bonus: 'attrs', attrs: { str: 1, end: 1 } });
  assert.ok(s2.dmg > dmg0 && s2.hpMax > hp0, '④筋力、耐久各+1');
  assert.strictEqual(s2.attrs.str, 3);
  console.log('✓ 击杀奖励：回满MP、补满手牌、①~④选一项，非法参战者才能选④');
}

// ---------- 阿克夏之钥 ----------
{
  const g = mk(['P', 'Q', 'R', 'S', 'T']);
  const [p, q, r, s, t] = g.groups;
  [r, s, t].forEach(x => Gm.act(g, GM, { type: 'kill', unit: x.units.s.ref }));
  assert.strictEqual(g.akasha.loc, null, '本回合不降落');
  p.dealt = 12; q.units.u.keys = 1;
  nextRound(g);
  assert.ok(g.akasha.loc && g.akasha.landed, '三位幻身退场后的下个回合开始时降落');
  assert.strictEqual(p.units.u.keys, 3, '对其他组造成12点伤害：+1秘钥');
  assert.strictEqual(q.units.u.keys, 1, '不满足条件：不加');
  const v = Gm.viewFor(g, q.id, 's');
  assert.strictEqual(v.akasha.loc, g.akasha.loc, '地点公开');
  assert.strictEqual(v.akasha.need, 8, '剩2位幻身：需要8个行动点');
  // 两组分开，P 到阿克夏之钥那里
  Gm.act(g, GM, { type: 'group', group: p.id, field: 'loc', value: g.akasha.loc });
  const other = Gm.mapOf(g).nodes.map(n => n.id).find(l => l !== g.akasha.loc && Gm.adjMoves(g, l).every(m => m.to !== g.akasha.loc));
  Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: other });
  assert.throws(() => Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'akasha', op: 'channel' } }), /才能输入魔力/);
  // 输入1点后中断 → 清零
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'akasha', op: 'channel' } });
  Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.strictEqual(g.akasha.progress[p.id], 1);
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'pass' } });
  Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.ok(!g.akasha.progress[p.id], '不连续：进度清零');
  // 携带 → 不能输魔；放置后可以
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'akasha', op: 'carry' } });
  Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.strictEqual(g.akasha.carrier, p.id, '携带');
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'akasha', op: 'channel' } }), /携带中/);
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'akasha', op: 'place' } });
  Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.strictEqual(g.akasha.carrier, null, '放置');
  // 连续8个行动点 → 获胜
  for (let i = 0; i < 30 && g.phase !== 'over'; i++) {
    if (g.phase !== 'action') { Gm.act(g, GM, { type: 'advance' }); continue; }
    Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'akasha', op: 'channel' } });
    if (g.phase === 'action' && !q.submitted && q.ap > 0) Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  }
  assert.strictEqual(g.phase, 'over', '输魔完成，游戏结束');
  assert.strictEqual(g.winner, p.id, 'P 获胜');
  console.log('✓ 阿克夏之钥：自动降落、秘钥补给、输入魔力（连续/中断/携带/放置）、完成即获胜');
}

// ---------- 秘钥①②与战术风格 ----------
{
  const g = mk(['P', 'Q', 'R'], { P: { style: 'rainbow' } });
  const [p, q] = g.groups;
  const us = p.units.u; us.mp = 0;
  Gm.act(g, P(g, 0), { type: 'useKey', use: 'mp', unit: 'u' });
  assert.strictEqual(us.mp, us.mpMax, '①回复所有MP'); assert.strictEqual(us.keys, 1);
  const before = p.units.s.hand.slice(0, 2);
  Gm.act(g, P(g, 0), { type: 'useKey', use: 'redraw', unit: 's', cards: before });
  assert.ok(before.every(id => !p.units.s.hand.includes(id)) && p.units.s.hand.length === p.units.s.handLimit, '①弃抽：弃掉选的牌、补满手牌');
  assert.strictEqual(us.keys, 0);
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'useKey', use: 'mp' }), /没有秘钥/);
  us.keys = 1;
  const dest = Gm.viewFor(g, p.id, 'u').keyDests[0];
  Gm.act(g, P(g, 0), { type: 'useKey', use: 'move', to: dest });
  assert.strictEqual(p.loc, dest, '②整组立即移动一次');
  // 万色风格：宣言颜色攻击
  Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: p.loc });
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'attack', unit: 'u', source: 'style', targets: [q.units.s.ref] }), /宣言/);
  Gm.act(g, P(g, 0), { type: 'attack', unit: 'u', source: 'style', declared: 'g', targets: [q.units.s.ref] });
  assert.strictEqual(g.strikes[0].pending.color, 'g', '视为宣言颜色的击');
  assert.ok(us.styleUsed);
  Gm.act(g, P(g, 1), { type: 'respond', take: true });
  // 代付：下回合替幻身付色卡
  us.styleUsed = false;
  const g2 = mk(['P', 'Q'], { P: { style: 'r' } });
  const p2 = g2.groups[0];
  p2.units.s.abilities.push({ id: 'tst', name: '测试', body: '', cd: 0, cdLeft: 0 });
  Gm.act(g2, P(g2, 0), { type: 'useAbility', unit: 's', abilityId: 'tst', free: true, stylePay: { n: 2 } });
  assert.ok(p2.units.u.styleUsed, '代付后本回合风格已用');
  assert.ok(g2.log.some(l => /战术风格代付红红色卡2张/.test(l.text)));
  assert.throws(() => Gm.act(g2, P(g2, 0), { type: 'useAbility', unit: 's', abilityId: 'tst', free: true, stylePay: { n: 1 } }), /用过战术风格/);
  console.log('✓ 秘钥①回满MP/弃抽、②立即移动；战术风格万色宣言攻击、替幻身代付色卡');
}
// ---------- 篡者范型 ----------
{
  const base = (g, i) => g.groups[i].units.u;
  const g0 = mk(['N', 'X']); const ref = base(g0, 0);
  const g = mk(['武', '法', '现', '异', '魔', '地', '非', '圣', '人', '伽'], {
    武: { arch: '武术家' }, 法: { arch: '法师', style: 'rainbow' }, 现: { arch: '现代人' }, 异: { arch: '异化者' }, 魔: { arch: '魔眼使', style: 'none' },
    地: { arch: '地脉守护者' }, 非: { arch: '非法参战者' }, 圣: { arch: '圣堂代行者' }, 人: { arch: '人理救世者' }, 伽: { arch: '伽蓝人偶师' },
  });
  const [W, F, X, Y, M, D, I, S, R, Gl] = g.groups;
  assert.ok(g.log.some(l => l.vis === 'all' && /本局篡者范型：.*武术家×1/.test(l.text)), '开局公开范型数量');
  assert.strictEqual(W.units.u.dmg, ref.dmg + 1, '武术家伤害+1'); assert.strictEqual(W.units.u.styleMax, 2);
  assert.strictEqual(F.units.u.mpMax, ref.mpMax + 1, '法师MP+1');
  assert.strictEqual(X.units.u.handLimit, ref.handLimit + 1, '现代人手牌+1'); assert.strictEqual(X.adjMax, 2); assert.strictEqual(X.freeMove, 1);
  assert.strictEqual(Y.apMax, 5, '异化者行动点+1'); assert.strictEqual(Y.ap, 5);
  assert.strictEqual(M.scoutRange, 2); assert.strictEqual(M.units.u.ownActions, 2);
  assert.ok(Gm.scoutTargets(g, M.loc, 2).main.length > Gm.scoutTargets(g, M.loc).main.length, '魔眼使侦查范围更大');
  assert.strictEqual(D.replacements, 3, '地脉守护者替换+1'); assert.ok(D.units.u.extraMp >= 1, '准备阶段+1额外MP');
  assert.strictEqual(I.units.u.keys, 0, '非法参战者没有秘钥');
  assert.strictEqual(R.adjMax, 0); assert.ok(R.adjMoved, '人理救世者不能相邻移动');
  const burden = [...R.units.u.deck, ...R.units.u.hand].filter(id => g.cards[id].kind === 'burden');
  assert.strictEqual(burden.length, 1, '一张人理的重压');
  assert.strictEqual(Gl.shMax, 4); assert.strictEqual(Gl.units.u.handLimit, ref.handLimit + 2);
  const threads = [...Gl.units.u.deck, ...Gl.units.u.hand, ...Gl.units.u.discard].filter(id => g.cards[id].thread);
  assert.strictEqual(threads.length, 2, '起始地点两张牌变为伽蓝的丝线');
  // 现代人：两次相邻移动 + 无视路径
  const who = i => ({ group: g.groups[i].id, role: 'u' });
  const others = g.groups.filter((_, i) => i !== 2);
  const passAll = () => others.forEach(o => { if (o.ap > 0 && !o.engaged && !o.submitted && g.phase === 'action') Gm.act(g, { group: o.id, role: 'u' }, { type: 'submit', action: { kind: 'pass' } }); });
  // 把大家分散开免得遭遇
  g.groups.forEach((o, i) => Gm.act(g, GM, { type: 'group', group: o.id, field: 'loc', value: Gm.mapOf(g).nodes[i % Gm.mapOf(g).nodes.length].id }));
  const a1 = Gm.adjMoves(g, X.loc)[0];
  if (a1) {
    Gm.act(g, who(2), { type: 'submit', action: { kind: 'move', mode: 'adj', to: a1.to } }); passAll();
    assert.ok(!X.adjMoved, '现代人第一次相邻移动后还能再走');
  }
  // 人理的重压：不能用来响应/消耗，离开手牌流失5HP
  const us = R.units.u; const bid = burden[0];
  if (!us.hand.includes(bid)) { us.deck = us.deck.filter(x => x !== bid); us.hand.push(bid); }
  const hp0 = us.hp;
  Gm.act(g, { group: R.id, role: 'u' }, { type: 'discard', unit: 'u', card: bid });
  assert.strictEqual(us.hp, hp0 - 5, '重压离开手牌流失5HP');
  // 圣堂代行者：反制一次攻击
  Gm.act(g, GM, { type: 'group', group: W.id, field: 'loc', value: S.loc });
  Gm.act(g, { group: W.id, role: 'u' }, { type: 'attack', unit: 'u', source: 'style', targets: [S.units.s.ref] });
  Gm.act(g, { group: S.id, role: 'u' }, { type: 'respond', counter: true });
  assert.strictEqual(S.units.u.keys, 1); assert.strictEqual(S.counterKey, 0, '反制只有一次');
  // 武术家：风格每回合两次
  assert.ok(!W.units.u.styleUsed, '武术家用了一次风格后还能再用');
  console.log('✓ 篡者范型：数值、移动次数、侦查范围、独立动作、据点上限、秘钥、人理的重压、伽蓝的丝线、圣堂反制');
}
// ---------- 第三档：范围攻击同组只响应一次、逃离后追击、拆除已知据点、能力先于据点移动结算 ----------
{
  // 范围攻击：幻身响应成功，篡者跟着成功
  const g = mk(['P', 'Q', 'R']);
  const [p, q] = g.groups;
  Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: p.loc });
  const atkCard = p.units.s.hand.find(id => g.cards[id].kind === 'base');
  Gm.act(g, { group: p.id, role: 's' }, { type: 'attack', unit: 's', card: atkCard, loc: p.loc, mpCost: 0 });
  const st = g.strikes[0];
  assert.ok(st.pending.aoe && st.pending.queue.length === 2, '指定地点的攻击是范围攻击，打到幻身和篡者');
  const rc = q.units.s.hand.find(id => g.cards[id].kind === 'base'); g.cards[rc].color = Gm.BEATEN_BY[st.pending.color];
  const hpU = q.units.u.hp;
  Gm.act(g, { group: q.id, role: 's' }, { type: 'respond', unit: 's', cards: [rc] });
  assert.ok(!g.strikes.length, '一次响应结算完整个范围攻击');
  assert.strictEqual(q.units.u.hp, hpU, '篡者随幻身一起响应成功');
  // 单独分开指定不算：逐个响应
  const atk2 = give(g, p.units.u, 'r');
  Gm.act(g, { group: p.id, role: 'u' }, { type: 'attack', unit: 'u', card: atk2, targets: [q.units.s.ref, q.units.u.ref], mpCost: 0 });
  Gm.act(g, { group: q.id, role: 's' }, { type: 'respond', take: true });
  assert.ok(g.strikes.length && g.strikes[0].pending.queue[g.strikes[0].pending.idx] === q.units.u.ref, '分开指定：篡者还要自己响应');
  Gm.act(g, { group: q.id, role: 'u' }, { type: 'respond', take: true });
  console.log('✓ 范围攻击：同组幻身和篡者只响应一次（分开指定的不算）');
}
{
  // 逃离后追击：宣战方移动一次，对新地点的组宣战，对方不能逃
  const g = mk(['P', 'Q', 'R']);
  const [p, q, r] = g.groups;
  const nodes = Gm.mapOf(g).nodes.map(n => n.id);
  const L = nodes.find(l => Gm.adjMoves(g, l).length); const dest = Gm.adjMoves(g, L)[0].to;
  const far = nodes.find(l => l !== L && l !== dest);
  [p, q].forEach(x => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: L }));
  Gm.act(g, GM, { type: 'group', group: r.id, field: 'loc', value: dest });
  // Q 手里只留一张 far 的地点牌，用来逃
  const fc = q.units.u.deck.concat(q.units.u.hand).find(id => g.cards[id].kind === 'loc' && g.cards[id].loc === far);
  q.units.u.deck = q.units.u.deck.filter(x => x !== fc); q.units.u.hand = q.units.u.hand.filter(id => g.cards[id].kind !== 'loc').concat(fc);
  // 结算一个行动点 → 遭遇
  [p, q, r].forEach((x, i) => Gm.act(g, P(g, i), { type: 'submit', action: { kind: 'pass' } }));
  assert.strictEqual(g.phase, 'encounter');
  Gm.act(g, P(g, 0), { type: 'declare', targets: [q.id] }); Gm.act(g, P(g, 1), { type: 'declare', targets: [] });
  assert.strictEqual(g.phase, 'answer');
  Gm.act(g, P(g, 1), { type: 'answer', choice: 'flee', to: far });
  assert.strictEqual(g.phase, 'answer', '等宣战方决定是否追击');
  const vp = Gm.viewFor(g, p.id, 'u');
  assert.ok(vp.pursuit && vp.pursueWays.some(w => w.to === dest), '可以追击');
  Gm.act(g, P(g, 0), { type: 'pursue', to: dest });
  assert.strictEqual(p.loc, dest); assert.ok(p.adjMoved, '追击用掉了相邻移动');
  Gm.act(g, P(g, 0), { type: 'pursue', targets: [r.id] });
  assert.ok(p.engaged && r.engaged, '追击宣战直接进入战斗（对方不能逃）');
  assert.notStrictEqual(g.phase, 'answer');
  const sees = o => Gm.viewFor(g, o.id, 'u').log.some(x => x.text.includes('弃置') && x.text.includes(g.cards[fc].name));
  assert.ok(sees(p) && sees(q), '宣战的组看得到逃离弃了哪些牌'); assert.ok(!sees(r), '不在那个地点的组看不到');
  Object.assign(g.battles[0], { started: true, round: 3, order: [p.id, r.id] }); g.phase = 'battle';
  assert.throws(() => Gm.act(g, P(g, 2), { type: 'useKey', use: 'move', to: L }), /不能用秘钥撤离/);
  console.log('✓ 逃离后追击：宣战方移动一次、对新地点宣战、对方不能逃离');
}
{
  // 建据点 → 走开 → 回据点；界面靠 sh 知道上限和能不能建
  const g = mk(['P', 'Q']), [p, q] = g.groups;
  const nodes = Gm.mapOf(g).nodes.map(n => n.id), sh = () => { const s = Gm.viewFor(g, p.id, 'u').groups.find(o => o.id === p.id).sh; return [s.used, s.cap, s.back, s.any]; };
  const go = action => { Gm.act(g, P(g, 0), { type: 'submit', action }); Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } }); };
  Gm.act(g, GM, { type: 'group', group: p.id, field: 'loc', value: nodes[3] }); Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: nodes[7] });
  assert.deepStrictEqual(sh(), [0, 2, true, false]);
  const card = give(g, p.units.u, 'none', { kind: 'loc', loc: nodes[3] });
  go({ kind: 'build', card });
  assert.ok(p.strongholds.join() === nodes[3] && p.units.u.discard.includes(card));
  assert.deepStrictEqual(sh(), [1, 2, true, false]);
  Gm.act(g, GM, { type: 'group', group: p.id, field: 'loc', value: nodes[5] });
  go({ kind: 'move', mode: 'stronghold', to: nodes[3] });
  assert.strictEqual(p.loc, nodes[3]);
  assert.ok(!Gm.viewFor(g, q.id, 'u').groups.find(o => o.id === p.id).sh, '别组看不到你的据点数');
  console.log('✓ 建据点、回据点，据点数只有自己看得到');
}
{
  // 拆除已知据点 + 能力先于据点移动
  const g = mk(['P', 'Q']);
  const [p, q] = g.groups;
  const nodes = Gm.mapOf(g).nodes.map(n => n.id);
  q.strongholds = [nodes[3]]; p.strongholds = [nodes[5]];
  Gm.act(g, GM, { type: 'group', group: p.id, field: 'loc', value: nodes[3] });
  Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: nodes[7] });
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'destroy', targets: [q.id] } }), /侦查到过/);
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'scout', target: nodes[3] } }); Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.ok(p.known[q.id + '@' + nodes[3]], '侦查到了据点');
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'destroy', targets: [q.id] } }); Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  assert.deepStrictEqual(q.strongholds, [], '拆掉了已知据点');
  console.log('✓ 拆除已知据点：要先侦查到；拆除后从已知信息里移除');
}
{
  // 见面信息：人造物范型组合见过面后一直展示；人理的重压在手里时对见到的组明牌
  const g = mk(['A', 'B', 'C'], { A: { arch: '人造物', artPick: [6, 8] }, B: { arch: '人理救世者' } });
  const [a, b, c] = g.groups;
  const nodes = Gm.mapOf(g).nodes.map(n => n.id);
  const pub = (me, o) => Gm.viewFor(g, me.id, 'u').groups.find(x => x.id === o.id);
  [a, b].forEach(x => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: nodes[0] }));
  Gm.act(g, GM, { type: 'group', group: c.id, field: 'loc', value: nodes[1] });
  assert.ok(!pub(c, a).art, '没见过面看不到人造物范型');
  const bu = b.units.u; const bid = [...bu.deck, ...bu.hand].find(id => g.cards[id].kind === 'burden');
  bu.deck = bu.deck.filter(x => x !== bid); if (!bu.hand.includes(bid)) bu.hand.push(bid);
  assert.ok(!pub(c, b).revealed, '不在同一地点看不到揭示牌');
  assert.ok(pub(a, b).revealed.some(x => x.name === '人理的重压'), '同一地点看得到揭示的人理的重压');
  [0, 1, 2].forEach(i => Gm.act(g, P(g, i), { type: 'submit', action: { kind: 'pass' } }));
  assert.strictEqual(g.phase, 'encounter');
  assert.ok(pub(b, a).art && pub(b, a).art.length === 2, '遭遇时看到人造物范型');
  Gm.act(g, GM, { type: 'group', group: b.id, field: 'loc', value: nodes[2] });
  assert.ok(pub(b, a).art, '见过面之后一直看得到');
  assert.ok(!pub(c, a).art, '没见过的组还是看不到');
  console.log('✓ 见面信息：人造物范型组合持续展示、人理的重压明牌');
}
{
  // 地点大奖：战斗中在大奖地点击杀 → 替换时多出大奖；持有者死亡后回到奖池；战斗外击杀 → 回合结束多一次只能选大奖的替换
  const nodes0 = Gm.mapOf({ mapId: 'chains' }).nodes.map(n => n.id);
  const L = nodes0[0], L2 = nodes0[5];
  const g = Gm.newGame({ seed: 7, mapId: 'chains', groups: ['P', 'Q', 'R', 'S'].map(n => ({ name: n, start: '', servant: sv([{ name: '普通' + n, body: '[被动]无', type: 'skill' }]), usurper: { name: 'u' + n } })),
    prizes: [{ name: '大奖甲', body: '[被动]测试', type: 'skill', location: L }, { name: '大奖乙', body: '[被动]测试', type: 'skill', location: L2 }] });
  Gm.act(g, GM, { type: 'start' }); while (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  const [p, q, r, s] = g.groups;
  assert.strictEqual(g.prizes.length, 2); assert.ok(!g.pool.some(x => x.name === '大奖甲'), '大奖不进普通替换池');
  const vq = Gm.viewFor(g, q.id, 'u'); assert.ok(vq.prizes.some(z => z.name === '大奖甲' && !z.taken), '大奖奖池公开');
  [p, q].forEach(x => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: L }));
  [r, s].forEach(x => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: nodes0[9] }));
  [0, 1, 2, 3].forEach(i => Gm.act(g, P(g, i), { type: 'submit', action: { kind: 'pass' } }));
  assert.strictEqual(g.phase, 'encounter');
  Gm.act(g, P(g, 0), { type: 'declare', targets: [q.id] }); Gm.act(g, P(g, 1), { type: 'declare', targets: [] });
  if (g.phase === 'encounter') { Gm.act(g, P(g, 2), { type: 'declare', targets: [] }); Gm.act(g, P(g, 3), { type: 'declare', targets: [] }); }
  Gm.act(g, P(g, 1), { type: 'answer', choice: 'fight' });
  assert.ok(p.engaged && q.engaged, '进入交战');
  q.units.s.lastHitBy = p.id;
  Gm.act(g, GM, { type: 'kill', unit: q.units.s.ref });
  const b = g.battles.find(x => x.groups.includes(p.id));
  assert.strictEqual((b.prizeFor || {})[p.id], L, '记下了在大奖地点的击杀');
  Gm.act(g, GM, { type: 'endBattle', battle: b.id });
  const post = b.post[p.id];
  const zp = g.prizes.find(z => z.name === '大奖甲');
  assert.ok(post.offer.includes(zp.pid), '替换选项里有这个地点的大奖');
  assert.ok(Gm.viewFor(g, p.id, 'u').offers[zp.pid], '自己能看到大奖选项');
  const old = p.units.s.abilities.find(x => x.type !== 'class');
  const rep0 = p.replacements;
  Gm.act(g, P(g, 0), { type: 'replace', pick: zp.pid, replace: old.id });
  assert.strictEqual(zp.holder, p.id); assert.strictEqual(p.replacements, rep0 - 1);
  assert.ok(p.units.s.abilities.some(x => x.name === '大奖甲'), '获得大奖');
  assert.ok(g.log.some(l => l.vis === 'all' && /有人获得了.*大奖甲/.test(l.text)), '全屏公示（不写是谁）');
  assert.ok(Gm.viewFor(g, r.id, 'u').prizes.find(z => z.pid === zp.pid).taken, '其他人看到已被拿走');
  assert.ok(!g.pool.some(x => x.name === '大奖甲'), '大奖不进普通池');
  // 战斗外击杀：P 移到 L2，GM 判定 R（也在 L2）死亡，P 本回合进过战斗 → 不给；下回合再来一次
  nextRound(g);
  [p, r].forEach(x => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: L2 }));
  r.units.s.lastHitBy = p.id;
  Gm.act(g, GM, { type: 'kill', unit: r.units.s.ref });
  assert.ok(p.prizeLate && p.prizeLate.loc === L2, '战斗外的大奖地点击杀');
  nextRound(g);
  assert.ok(p.prizeOffer && p.prizeOffer.loc === L2, '回合结束时获得大奖替换机会');
  const zb = g.prizes.find(z => z.name === '大奖乙');
  const rep1 = p.replacements;
  const old2 = p.units.s.abilities.find(x => x.name === '大奖甲');
  Gm.act(g, P(g, 0), { type: 'prizeReplace', pick: zb.pid, replace: old2.id });
  assert.strictEqual(zb.holder, p.id); assert.strictEqual(p.replacements, rep1, '大奖额外替换不消耗次数'); assert.ok(!p.prizeOffer);
  assert.ok(!zp.holder && !g.pool.some(x => x.name === '大奖甲'), '换下来的大奖回到地点奖池，不进普通池');
  // 持有者死亡 → 大奖回到奖池
  p.units.s.lastHitBy = s.id;
  Gm.act(g, GM, { type: 'kill', unit: p.units.s.ref });
  assert.ok(!zp.holder && !zb.holder, '持有者死亡后大奖回到奖池');
  console.log('✓ 地点大奖：大奖地点击杀可选、公示、持有者死亡回池、战斗外击杀回合结束额外替换');
}
{
  // 轮抓：地点大奖不进卡包，单独留作奖池
  const { loadEngines: le } = require('../engines.js');
  const { E } = le(path.join(__dirname, '..', '..', 'index.html'));
  const cards = [];
  for (let i = 0; i < 80; i++) cards.push({ id: 'c' + i, name: '技能' + i, body: '[被动]x', type: 'skill', character: '角色' + (i % 20), pool: 'dark' });
  cards.push({ id: 'z1', name: '大奖一', body: '[被动]x', type: 'skill', location: '时雨台', pool: 'dark' });
  const d = E.newDraft({ cards, config: { seats: 3, picks: 3, keep: 2, packSize: 8 } });
  E.start(d);
  assert.strictEqual(JSON.stringify(d.prizes), '["z1"]', '大奖单独留下');
  assert.ok(!d.packs.some(pk => pk.includes('z1')), '大奖不在卡包里');
  console.log('✓ 轮抓：地点大奖不进卡包');
}
{
  // 职阶被动：混沌量化、灵格压制、初萌之芽
  const abil = id => require('../engines.js').loadEngines(path.join(__dirname, '..', '..', 'index.html')).R.classes.find(c => c.id === id).abilities.map(a => ({ name: a.name, body: a.text, type: 'class' }));
  const svc = cls => Object.assign(sv(abil(cls)), { cls });
  const g = Gm.newGame({ seed: 5, mapId: 'chains', groups: ['Chaos', 'Another', 'Missflower', 'Saber'].map(c => ({ name: c, start: '', servant: svc(c), usurper: { name: 'u' } })) });
  Gm.act(g, GM, { type: 'start' }); while (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  const [c, an, mf, sa] = g.groups;
  assert.strictEqual(c.units.s.bonus, 0, '混沌量化开局不加增伤');
  assert.ok(!(an.units.s.statuses || {})['伤害免疫'], '灵格压制开局没有伤害免疫');
  assert.strictEqual(mf.units.s.dr, 1); assert.strictEqual(mf.units.s.bonus, 1, '初萌之芽：1减伤1增伤');
  sa.units.s.lastHitBy = c.id; Gm.act(g, GM, { type: 'kill', unit: sa.units.s.ref });
  assert.strictEqual(mf.units.s.dr, 0, '首名幻身离场：减伤-1'); assert.strictEqual(mf.units.s.bonus, 1);
  // 实际打一场：Chaos 用红绿蓝各攻击一次 → 增伤+2；Another 第二次受到伤害 → 2层伤害免疫，第三次被防止
  g.phase = 'battle';
  const b = { id: 'bt', loc: c.loc, groups: [c.id, an.id], declarer: c.id, started: true, over: false, round: 1, order: [c.id, an.id], cur: 0, actionsLeft: 9, damaged: false, pending: null, rolls: {}, post: {}, log: [] };
  g.battles.push(b); c.engaged = an.engaged = true; c.battle = an.battle = 'bt'; an.loc = c.loc;
  const cs = c.units.s, as = an.units.s; cs.mp = cs.mpMax = 20; as.hp = as.hpMax = 99; as.ac = 0; as.dr = 0;
  const mkc = (id, color) => { g.cards[id] = { id, kind: 'base', color, name: color }; cs.hand.push(id); return id; };
  const hit = (id) => { Gm.act(g, { group: c.id, role: 's' }, { type: 'attack', unit: 's', card: id, targets: [as.ref] }); Gm.act(g, { group: an.id, role: 's' }, { type: 'respond', take: true }); };
  hit(mkc('t1', 'r')); assert.ok(!(as.statuses || {})['伤害免疫']); assert.strictEqual(cs.bonus, 0);
  hit(mkc('t2', 'r')); assert.strictEqual(as.statuses['伤害免疫'].n, 2, '第二次受到伤害后获得2层伤害免疫'); assert.strictEqual(cs.bonus, 0, '同色不算');
  const hp = as.hp; hit(mkc('t3', 'g')); assert.strictEqual(as.hp, hp, '伤害免疫防止了伤害'); assert.strictEqual(as.statuses['伤害免疫'].n, 1);
  assert.strictEqual(cs.bonus, 0, '两种颜色还不够');
  hit(mkc('t4', 'b')); assert.strictEqual(cs.bonus, 2, '三种不同颜色攻击后增伤+2');
  assert.ok(cs.tmpStats.some(t => t.src === '混沌量化' && t.until === 'roundEnd'), '到回合结束');
  console.log('✓ 职阶被动：混沌量化/灵格压制按条件生效，初萌之芽随幻身离场递减');
}

{
  // 残灵吸收：连续3个行动点 → 三项不同属性各+1；Beast【兽之权能】2个行动点、任意分配；被宣战打断后进度留下可被接手
  const g = Gm.newGame({ seed: 9, mapId: 'chains', groups: ['P', 'Q', 'R', 'S'].map(n => ({ name: n, start: '', servant: sv(n === 'Q' ? [{ name: '兽之权能', body: '[被动]测试', type: 'class' }] : []), usurper: { name: 'u' + n } })) });
  Gm.act(g, GM, { type: 'start' }); while (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  const nodes = Gm.mapOf({ mapId: 'chains' }).nodes.map(n => n.id);
  const [p, q, r, s] = g.groups;
  [p, q, r, s].forEach((x, i) => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: nodes[i * 3] }));
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'absorb' } }), /没有残灵/);
  Gm.act(g, GM, { type: 'spirit', loc: nodes[0], delta: 1 });
  Gm.act(g, GM, { type: 'spirit', loc: nodes[3], delta: 1 });
  const step = kinds => { kinds.forEach((k, i) => { if (g.groups[i].alive && !g.groups[i].engaged) Gm.act(g, P(g, i), { type: 'submit', action: { kind: k } }); }); };
  step(['absorb', 'absorb', 'pass', 'pass']);
  assert.strictEqual(p.absorb, 1); assert.strictEqual(q.absorb, 1);
  const drank = (gid, of) => (gid ? Gm.viewFor(g, gid) : g).events.filter(e => e.type === 'SPIRIT_ABSORB' && e.payload.group === of).map(e => [e.payload.n, e.payload.need, e.payload.done]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(drank(p.id, p.id))), [[1, 3, false]]);
  assert.strictEqual(drank(q.id, p.id).length, 0, '别的组不知道谁在吸收');
  step(['absorb', 'absorb', 'pass', 'pass']);
  assert.strictEqual(p.absorb, 2); assert.ok(q.absorbPick && q.absorbPick.free, 'Beast 两个行动点就完成，可任意分配');
  assert.strictEqual(g.spirits[nodes[3]] || 0, 0, 'Beast 吸完后残灵消失');
  step(['absorb', 'pass', 'pass', 'pass']);
  assert.ok(p.absorbPick && !p.absorbPick.free, '三个行动点完成');
  assert.strictEqual(JSON.stringify(drank(p.id, p.id).at(-1)), '[3,3,true]');
  assert.strictEqual(g.spirits[nodes[0]] || 0, 0, '吸完后残灵消失');
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'absorb' } }), /没有残灵/);
  const ps = p.units.s; const dmg0 = ps.dmg, hp0 = ps.hpMax;
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'absorbPick', attrs: { str: 2, end: 1 } }), /不同/);
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'absorbPick', attrs: { str: 1, end: 1 } }), /正好/);
  Gm.act(g, P(g, 0), { type: 'absorbPick', attrs: { str: 1, end: 1, agi: 1 } });
  assert.strictEqual(JSON.stringify([ps.attrs.str, ps.attrs.end, ps.attrs.agi, ps.attrs.mag]), JSON.stringify([3, 3, 3, 2]));
  assert.ok(ps.dmg > dmg0 && ps.hpMax > hp0, '属性提升同步数值'); assert.ok(!p.absorbPick);
  Gm.act(g, P(g, 1), { type: 'absorbPick', attrs: { mag: 3 } });
  assert.strictEqual(q.units.s.attrs.mag, 5, '兽之权能：3级全给魔力');
  console.log('✓ 残灵吸收：无残灵禁吸、3点完成吸完消失、三项不同属性、Beast 2点完成且任意分配');
}
{
  // 打断与接手：P 吸收到 2/3 时被 Q 宣战 → 进度留在原地；R 来到这里从 0 开始吸收，接手为 2/3，再一步完成
  const g = Gm.newGame({ seed: 4, mapId: 'chains', spirits: ['时雨台'], groups: ['P', 'Q', 'R', 'S'].map(n => ({ name: n, start: '', servant: sv(), usurper: { name: 'u' + n } })) });
  assert.strictEqual(g.spirits['时雨台'], 1, '开局预设残灵');
  Gm.act(g, GM, { type: 'start' }); while (g.phase === 'prep') Gm.act(g, GM, { type: 'advance' });
  const nodes = Gm.mapOf({ mapId: 'chains' }).nodes.map(n => n.id);
  const [p, q, r, s] = g.groups; const L = nodes[0];
  [p, q, r, s].forEach((x, i) => Gm.act(g, GM, { type: 'group', group: x.id, field: 'loc', value: nodes[i * 3] }));
  Gm.act(g, GM, { type: 'spirit', loc: L, count: 1 });
  p.absorb = 1;
  Gm.act(g, GM, { type: 'group', group: q.id, field: 'loc', value: L });
  [0, 1, 2, 3].forEach(i => Gm.act(g, P(g, i), { type: 'submit', action: { kind: i ? 'pass' : 'absorb' } }));
  assert.strictEqual(p.absorb, 2);
  assert.strictEqual(g.phase, 'encounter');
  Gm.act(g, P(g, 1), { type: 'declare', targets: [p.id] });
  ['P', 'R', 'S'].forEach(n => { const i = g.groups.findIndex(x => x.name === n); if (g.phase === 'encounter' && !g.decls.some(d => d.from.includes(g.groups[i].id))) try { Gm.act(g, P(g, i), { type: 'declare', targets: [] }); } catch (e) { /* 已经声明过 */ } });
  assert.strictEqual(p.absorb, 0, '被宣战打断'); assert.ok(g.absorbLeft && g.absorbLeft[L] && g.absorbLeft[L].n === 2, '进度留在原地');
  Gm.act(g, P(g, 0), { type: 'answer', choice: 'fight' });
  assert.ok(p.engaged);
  Gm.act(g, GM, { type: 'group', group: r.id, field: 'loc', value: L });
  r.submitted = null; if (g.phase === 'action') Gm.act(g, P(g, 2), { type: 'submit', action: { kind: 'absorb' } });
  g.groups.forEach((x, i) => { if (x.alive && !x.engaged && !x.submitted && g.phase === 'action') Gm.act(g, P(g, i), { type: 'submit', action: { kind: 'pass' } }); });
  assert.ok(r.absorbPick, '接手 2/3 后一步完成');
  assert.strictEqual(g.spirits[L] || 0, 0, '接手完成后残灵消失');
  assert.ok(g.log.some(l => /进度被其他组夺走/.test(l.text) && l.vis.includes(p.id)), '原主收到提示');
  // 从者阵亡在地点生成残灵
  Gm.act(g, GM, { type: 'kill', unit: s.units.s.ref });
  assert.strictEqual(g.spirits[s.loc], 1, '从者阵亡在地点生成残灵');
  assert.strictEqual(JSON.stringify(Gm.viewFor(g, p.id).spiritOf[s.loc]), JSON.stringify([s.id]), '看得到是谁留下的');
  Gm.act(g, GM, { type: 'spirit', loc: s.loc, delta: 1 }); Gm.act(g, GM, { type: 'spirit', loc: s.loc, delta: -1 });
  assert.strictEqual(g.spiritOf[s.loc].length, 1); Gm.act(g, GM, { type: 'spirit', loc: s.loc, count: 0 });
  assert.ok(!g.spiritOf[s.loc], '清空后归属也清掉');
  console.log('✓ 残灵吸收：被宣战打断后进度留下、可被其他组接手、阵亡生成残灵与开局预设');
}
{
  // 迷途之叶：有色攻击造成的伤害虽转为体力流失，但在战斗轮规则判定中仍视为伤害（不自动休战）
  const g = Gm.newGame({ seed: 11, mapId: 'chains', groups: [
    { name: 'Leaf', start: '医院', servant: sv([{ name: '迷途之叶', body: '[被动]你造成和受到的伤害均视为体力流失，但特殊地，在战斗轮规则的判定中额外视为伤害，且仍会如常产生击杀者。', type: 'skill' }]), usurper: { name: 'uL' } },
    { name: 'Foe', start: '医院', servant: sv(), usurper: { name: 'uF' } },
  ] });
  Gm.act(g, GM, { type: 'start' });
  while (g.phase !== 'action') Gm.act(g, GM, { type: 'advance' });
  Gm.act(g, P(g, 0), { type: 'submit', action: { kind: 'pass' } });
  Gm.act(g, P(g, 1), { type: 'submit', action: { kind: 'pass' } });
  Gm.act(g, P(g, 0), { type: 'declare', targets: [g.groups[1].id] });
  Gm.act(g, P(g, 1), { type: 'declare', targets: [] });
  Gm.act(g, P(g, 1), { type: 'answer', choice: 'fight' });
  if (g.phase === 'preparation') Gm.act(g, GM, { type: 'advance' });
  const b = g.battles[0];
  const card = 'c_test_leaf_b';
  g.cards[card] = { id: card, kind: 'base', name: '技击', color: 'b' };
  const attIdx = b.order[0] === g.groups[0].id ? 0 : 1;
  const att = g.groups[attIdx].units.s;
  const defIdx = 1 - attIdx;
  const def = g.groups[defIdx].units.s;
  att.hand.push(card); att.mp = att.mpMax;
  const hp0 = def.hp;
  Gm.act(g, P(g, attIdx), { type: 'attack', unit: 's', card, target: def.ref });
  Gm.act(g, P(g, defIdx), { type: 'respond', take: true });
  assert.ok(def.hp < hp0, '蓝卡造成体力流失');
  assert.strictEqual(b.damaged, true, '迷途之叶：战斗轮规则判定中额外视为伤害');
  Gm.act(g, P(g, attIdx), { type: 'endTurn' });
  Gm.act(g, P(g, defIdx), { type: 'endTurn' });
  assert.strictEqual(b.over, false, '有色攻击命中后不应自动休战');
  assert.strictEqual(b.round, 2, '进入第2战斗轮');
  console.log('✓ 迷途之叶：有色攻击转体力流失后仍计入战斗轮伤害判定');
}
{
  // 卡包：内置素材已移除「魔法少女」与「027-超圣杯杀九人组（特殊包）」；
  // 剩下 72 个卡包全部是 4 角色×6 技能；不同卡包的同名条目不合并
  const { seed, E } = loadEngines(path.join(__dirname, '..', '..', 'index.html'));
  const cs = Object.values(seed.cards);
  assert.ok(seed.version >= 5 && !seed.packs.includes('魔法少女'), '魔法少女已退役');
  assert.ok(!seed.packs.includes('027-超圣杯杀九人组（特殊包）'), '超圣杯杀九人组已退役');
  const p002 = cs.filter(c => E.cardPack(c) === '002-飞鸟无声落地');
  assert.strictEqual(p002.length, 24); assert.strictEqual(new Set(p002.map(c => c.character)).size, 4);
  assert.ok(seed.packs.length >= 72, `内置 72 个时缝杯卡包（现有 ${seed.packs.length}）`);
  for (const pack of seed.packs) {
    if (pack === '074-魔女杯·完整91池') continue;
    const cards = cs.filter(c => E.cardPack(c) === pack && !c.location);
    assert.strictEqual(new Set(cards.map(c => c.character)).size, 4, `${pack} 必须是 4 个角色`);
  }
  const w91 = cs.filter(c => E.cardPack(c) === '074-魔女杯·完整91池');
  assert.strictEqual(w91.length, 91, '魔女杯完整池 91 条');
  assert.strictEqual(w91.filter(c => c.pool === 'dark').length, 42, '魔女杯完整池暗池 42 条');
  assert.strictEqual(w91.filter(c => c.pool === 'open' || c.witchSlot === 'plus').length, 49, '魔女杯完整池公开 49 条');
  assert.strictEqual(new Set(w91.filter(c => c.pool === 'dark').map(c => c.character)).size, 7, '魔女杯暗池 7 角色');
  assert.strictEqual(new Set(w91.map(c => c.character)).size, 16, '魔女杯 15 角色×6 + 独立 +1');
  const ming = cs.filter(c => E.cardPack(c) === '072-魔女杯·明池');
  assert.ok(ming.length >= 24 && ming.every(c => c.pool === 'open'), '明池包进明池');
  assert.ok(cs.filter(c => E.cardPack(c) === '073-魔女杯·暗池').every(c => c.pool === 'dark'), '暗池包进暗池');
  const lib = JSON.parse(JSON.stringify(seed));
  const r = E.mergeLibrary(lib, [{ name: p002[0].name, character: p002[0].character, body: 'x', pack: '别的包' }]);
  assert.strictEqual(r.added, 1, '另一个卡包里的同名条目单独保存');
  console.log('✓ 卡包：72 包全部 4 角色；两个非 4 人包已移除，卡包之间互不合并');
}

{
  const { g, q, t, attack, use } = duel(['团结的黑色国度', '花园的回忆']);
  const master = q.units.u;
  assert.throws(() => attack('r', { targets: [master.ref] }), /御主/);
  assert.throws(() => use({ target: master.ref }), /御主/);
  use({ target: master.ref, mp: 4 }, 1);
  assert.strictEqual(master.hp, 26);
  t.dead = true;
  attack('r', { targets: [master.ref] }); take(g);
  assert.strictEqual(master.hp, 22);
  console.log('✓ C01 保护御主、明确指定御主的能力、从者退场后解除保护');
}
{
  const { g, b, t, attack } = duel();
  const reply = (cards, opts) => Gm.act(g, P(g, 1), { type: 'respond', unit: 's', cards, ...opts });
  attack('black');
  assert.strictEqual(b.pending.difficulty, 2);
  const [red, red2, rb, none, unknown] = ['r', 'r', 'rb', 'none', 'unknown'].map(c => give(g, t, c));
  assert.throws(() => reply([red, red]), /重复/);
  assert.throws(() => reply([red, red2]), /颜色各异/);
  assert.throws(() => reply([red, none]), /不能响应/);
  assert.throws(() => reply([red, unknown]), /不能响应/);
  assert.throws(() => reply([red, none], { override: true }), /GM/);
  reply([rb, red]);
  attack('black', { difficulty: 2 });
  const w = give(g, t, 'rainbow'), green = give(g, t, 'g');
  assert.throws(() => reply([w, red2, green], { declared: ['black'] }), /不能响应/);
  reply([w, red2, green]);
  assert.ok(!b.pending);
  attack('black'); give(g, t, 'r'); give(g, t, 'r'); give(g, t, 'b');
  g.groups[1].bot = { s: true, u: true }; Gm.botAct(g); assert.strictEqual(t.hp, 30); assert.ok(!b.pending);
  console.log('✓ C02/B05/B20 黑色难度、异色匹配、万色宣言、机器人、重复牌和GM权限');
}
{
  const { g, t, attack } = duel(['射翼之箭']);
  t.mp = 1; t.extraMp = 1;
  for (const c of ['r', 'b']) give(g, t, c, { respMp: 1 });
  attack('black'); g.battles[0].pending.xResp = 1;
  take(g); assert.strictEqual(t.hp, 26);
  t.mp = 2; attack('black'); g.battles[0].pending.xResp = 1;
  assert.throws(() => take(g), /必须响应/);
  console.log('✓ H7 射翼之箭按整组响应牌和额外MP的合计费用判定');
}
{
  const g = mk(['P', 'Q'], { P: { arch: '法师' }, Q: { arch: '魔眼使' } });
  const [p, q] = g.groups;
  assert.strictEqual(p.units.u.style, 'rainbow'); assert.strictEqual(q.units.u.style, 'none');
  const dest = Gm.mapOf(g).nodes.find(n => n.id !== q.loc && n.id !== p.loc).id;
  q.strongholds = [dest];
  const ab = { id: 'observe', name: '观测', cd: 0, cdLeft: 0, fx: { segs: [{ cost: { cards: 1, colorCards: { b: 1 } }, parts: [] }] } };
  p.units.s.abilities.push(ab);
  const action = { kind: 'ability', abilityId: ab.id, stylePay: { n: 1, colors: ['b'] } };
  assert.throws(() => submit(g, 0, { ...action, stylePay: { n: 1, colors: ['r'] } }), /蓝/);
  submit(g, 0, action); submit(g, 1, { kind: 'move', mode: 'stronghold', to: dest });
  const i = g.log.findIndex(x => x.text.includes('使用【观测】'));
  assert.ok(i >= 0 && i < g.log.findIndex(x => x.text.includes('（回据点）')));
  assert.ok(p.units.u.styleUsed);
  console.log('✓ C03/C10 先使用能力后据点移动，行动点校验计入战术风格代付');
}
{
  const { g, t, q, attack } = duel();
  q.acPool = { r: g.round, n: 9 }; t.ac = 2;
  attack(); take(g);
  assert.deepStrictEqual([t.hp, t.ac, q.acPool.n], [29, 0, 8]);
  t.ac = 8; t.dr = 1; attack(); take(g);
  assert.deepStrictEqual([t.hp, t.ac, q.acPool.n], [29, 5, 8]);
  t.ac = t.dr = q.acPool.n = 0;
  attack('r', { dmgType: 'blunt', bonus: 7 }); take(g);
  assert.strictEqual(t.hp, 25); assert.strictEqual(Gm.DMG_TYPES.blunt.bonus, false);
  console.log('✓ C04/C05 个人和共享AC合计至少留1点，减伤可归零，钝性不受增伤');
}
{
  const { g, b, t, p, q, attack } = duel([], ['无害的伪装', '灵格压制']);
  t.statuses = { 伤害免疫: { n: 2, exp: [] } }; t.dr = 8; t.ac = 9;
  attack('r', { dmgType: 'loss', bonus: 4 }); take(g);
  assert.strictEqual(t.hp, 26); assert.ok(!t.lgHits && !b.damaged && !p.dealt && !q.taken && !t.trk?.hurt);
  attack('b', { dmgType: 'true' }); take(g);
  assert.deepStrictEqual([t.hp, t.ac, t.statuses.伤害免疫.n, t.lgHits.n, p.dealt, q.taken], [22, 9, 2, 1, 4, 4]);
  b.damaged = false; t.hp = 3;
  const taken = t.trk.taken;
  attack('r', { dmgType: 'true' }); take(g);
  Gm.act(g, P(g, 1), { type: 'death', useKey: true });
  assert.strictEqual(t.trk.taken, taken);
  assert.deepStrictEqual([t.hp, p.dealt, q.taken, b.damaged], [3, 4, 4, false]);
  console.log('✓ C05/B11 体力流失不计伤害，真实伤害穿透免疫，令咒救命不累计');
}

{
  const g = mk(['P', 'Q', 'R']), [p, q, r] = g.groups;
  q.loc = r.loc = p.loc; p.co[q.id] = q.co[p.id] = 1;
  for (const i of [0, 1, 2]) submit(g, i);
  for (const [i, targets] of [[0, [r.id]], [1, []], [2, [p.id, q.id]]]) Gm.act(g, P(g, i), { type: 'declare', targets });
  const b = g.battles[0];
  assert.strictEqual(g.battles.length, 1); assert.strictEqual(b.groups.length, 3);
  assert.ok(!g.decls.some(d => d.status === 'await') && g.phase !== 'answer');
  assert.ok(b.declarers.includes(p.id) && b.declarers.includes(r.id));
  p.units.u.keys = q.units.u.keys = r.units.u.keys = 1;
  assert.ok(!Gm.keyCan(g, p, 1) && !Gm.keyCan(g, q, 1) && Gm.keyCan(g, r, 1));
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'useKey', use: 'mp' }), /秘钥/);
  Gm.act(g, P(g, 2), { type: 'useKey', use: 'mp' });
  g.phase = 'battle'; Object.assign(b, { started: true, round: 3, order: [p.id, q.id, r.id], actionsLeft: 2 });
  p.units.u.keys = 2;
  p.units.s.abilities.push({ id: 'keys', name: '消耗令咒', fx: { segs: [{ cost: { keys: 2 }, parts: [] }] } });
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'useAbility', unit: 's', abilityId: 'keys' }), /秘钥/);
  q.counterKey = 1; q.units.s.hp = 1;
  Gm.act(g, P(g, 0), { type: 'attack', unit: 's', card: give(g, p.units.s, 'r'), targets: [q.units.s.ref] });
  assert.throws(() => Gm.act(g, P(g, 1), { type: 'respond', counter: true }), /秘钥/);
  take(g);
  assert.throws(() => Gm.act(g, P(g, 1), { type: 'death', useKey: true }), /秘钥/);
  console.log('✓ C06/B01/B15 强迫战斗合并已有互宣，清掉待回应，第三方保留最后一枚令咒的使用权');
}
{
  const { g, b, p, t } = duel();
  p.units.u.style = 'rainbow'; b.actionsLeft = 0; b.uLeft = 1;
  const style = declared => Gm.act(g, P(g, 0), { type: 'attack', unit: 'u', source: 'style', declared, targets: [t.ref] });
  assert.throws(() => style('black'), /万色/);
  style('b');
  assert.deepStrictEqual([b.actionsLeft, b.uLeft, b.pending.fromRainbow], [0, 1, true]);
  console.log('✓ C10 万色战术风格按迅捷攻击处理');
}
{
  const { g, s, attack } = duel();
  const cap = Gm.xCap(g, s); s.mp = 0;
  Gm.gainX(g, s, cap - 2); Gm.gainX(g, s, 9, true);
  assert.deepStrictEqual([s.extraMp, s.tmpExtraMp], [cap, 2]);
  attack();
  assert.deepStrictEqual([s.extraMp, s.tmpExtraMp], [cap - 1, 1]);
  console.log('✓ C13 额外MP封顶并优先消耗临时部分');
}
{
  const { g, b, p, s, use } = duel(['人型之龙']);
  s.abilities[0].charge = 10;
  const initial = b.actionsLeft;
  use({ actions: 0 });
  assert.strictEqual(b.actionsLeft, initial + 2);
  Gm.revertTmp(g, s, 'roundEnd');
  assert.strictEqual(b.actionsLeft, initial);
  p.absorbPick = { n: 3, free: true };
  const old = s.actions;
  Gm.act(g, P(g, 0), { type: 'absorbPick', attrs: { agi: 3 } });
  assert.ok(s.actions > old); assert.strictEqual(b.actionsLeft, initial + s.actions - old);
  console.log('✓ C15 本轮动作随属性变化和临时增益的取得、失去同步增减');
}
{
  const g = mk(['P', 'Q']), [p, q] = g.groups;
  q.loc = p.loc;
  Object.assign(g.akasha, { loc: p.loc, landed: true, carrier: null, progress: { [p.id]: 7 } });
  submit(g, 0, { kind: 'akasha', op: 'channel' }); submit(g, 1, { kind: 'akasha', op: 'carry' });
  assert.strictEqual(g.akasha.carrier, q.id); assert.ok(!g.akasha.progress[p.id] && g.phase !== 'over');
  console.log('✓ B02 同步携带先于最后一点输入魔力结算');
}
{
  const { g, b, p, s, use } = duel([{ name: '复合消耗', body: '[CD1]<2MP+2牌>你摸一张牌。', type: 'skill' }]);
  const ab = s.abilities[0]; delete ab.fx.script;
  ab.fx.segs[0].cost = { mp: 2, hp: 1, extraMp: 1, cards: 2 };
  const cards = ['r', 'b'].map(c => give(g, s, c)), pay = { mp: 2, hp: 1, extraMp: 1, cards };
  for (const seg of [-1, 1, NaN, 0.5]) assert.throws(() => use({ seg }), /段落/);
  for (const [k, v] of Object.entries({ mp: -1, ap: NaN, actions: -1, extraMp: Infinity, hp: -5, hpMax: -1 })) {
    assert.throws(() => use({ ...pay, [k]: v }), /非负/);
  }
  for (const wrong of [{ mp: 0 }, { hp: 0 }, { extraMp: 0 }, { cards: cards.slice(1) }]) {
    assert.throws(() => use({ ...pay, ...wrong }), /要消耗/);
  }
  assert.throws(() => use({ ...pay, cards: [cards[0], cards[0]] }), /重复/);
  b.cur = 1; assert.throws(() => use({ ...pay, actions: 0 }), /轮到/); b.cur = 0;
  p.noCardsUntil = g.round; assert.throws(() => use(pay), /逃离/); delete p.noCardsUntil;
  // 最后支付额外MP时才失败，前面已扣的MP、HP、卡牌和撤销记录都应复原。
  for (const headless of [false, true]) {
    g.headless = headless;
    const before = JSON.stringify(g);
    assert.throws(() => use(pay), /额外MP不足/);
    assert.ok(JSON.stringify(g) === before);
    assert.deepStrictEqual([s.mp, s.hp, s.hand.length], [8, 30, 2]);
  }
  const z = duel(['花园的回忆']);
  assert.throws(() => z.use({ target: z.q.units.u.ref, mp: 1 }), /4MP/);
  console.log('✓ B03/B04/B05/C08/H1 含脚本与无脚本的固定费用、非法参数、时机、禁卡及中途失败回滚');
}
{
  // 回归：人类 Saber 触发【辉煌之剑】待选询问期间，botAct 必须返回 null 不空转闪屏
  const { g, b, p, q, s } = duel(['辉煌之剑']);
  q.bot = { s: true, u: true };
  q.units.u.style = 'b'; q.units.u.styleUsed = false; q.units.u.styleMax = 1;
  q.units.s.hand = []; q.units.u.hand = [];
  const rc = give(g, s, 'r');
  give(g, s, 'g'); give(g, s, 'b');
  Gm.act(g, { group: p.id, role: 's' }, { type: 'attack', unit: 's', card: rc, targets: [q.units.s.ref], mpCost: 0 });
  const r1 = Gm.botAct(g);
  assert.ok(r1 && r1.type === 'respond', 'AI 使用战术风格响应');
  assert.ok((g.asks || []).some(k => k.name === '辉煌之剑' && k.unit === p.units.s.ref), '生成玩家【辉煌之剑】询问');
  assert.strictEqual(Gm.botAct(g), null, '玩家待选期间 botAct 必须返回 null，不能空转刷屏');
  const ask = g.asks.find(k => k.name === '辉煌之剑');
  Gm.act(g, { group: p.id, role: 's' }, { type: 'choose', id: ask.id, pick: [] });
  assert.ok(!b.pending, '玩家取消【辉煌之剑】后攻击正常结算');
  console.log('✓ 回归：【辉煌之剑】待选询问期间 botAct 返回 null，不再反复闪烁');
}
{
  const { g, s } = duel(['无尽之力']);
  const ab = s.abilities[0];
  const trigger = () => Gm.act(g, P(g, 0), { type: 'trigger', unit: 's', abilityId: ab.id, part: 0 });
  assert.throws(trigger, /常驻/);
  assert.throws(() => Gm.act(g, P(g, 0), { type: 'useAbility', unit: 's', abilityId: ab.id }), /常驻/);
  ab.off = [{ until: 'game' }];
  assert.throws(trigger, /失效/);
  console.log('✓ H2 常驻增益和失效被动不能手动触发');
}
{
  const g = mk(['P', 'Q'], { P: { arch: '人理救世者' } }), u = g.groups[0].units.u;
  const id = u.hand.concat(u.deck).find(c => g.cards[c].kind === 'burden');
  if (!u.hand.includes(id)) { u.deck.splice(u.deck.indexOf(id), 1); u.hand.push(id); }
  u.hp = 4; u.keys = 2;
  Gm.act(g, P(g, 0), { type: 'useKey', use: 'redraw', unit: 'u', cards: [id] });
  assert.strictEqual(g.strikes[0].pending.unit, u.ref);
  Gm.act(g, P(g, 0), { type: 'death', useKey: true });
  assert.strictEqual(u.hp, 4);
  console.log('✓ B19 人理的重压流失5HP触发濒死处理');
}
{
  const g = mk(['P', 'Q', 'R']), [p, q, r] = g.groups, t = q.units.s;
  t.hp = 1; q.units.u.keys = 0;
  for (const y of [p, r]) Gm.act(g, { group: y.id, role: 's' }, { type: 'attack', unit: 's', card: give(g, y.units.s, 'r'), targets: [t.ref] });
  assert.strictEqual(g.strikes.length, 2);
  take(g);
  Gm.act(g, P(g, 1), { type: 'death', useKey: false });
  assert.ok(t.dead && !g.strikes.length);
  console.log('✓ H6 同一目标遭遇两次场外攻击，死亡后两次结算都能结束');
}
{
  const { g, s, t, q } = duel(['崩坏境界'], ['崩坏境界']);
  for (let i = 0; i < 5; i++) {
    Gm.offSync(g);
    assert.ok(s.abilities[0].off?.length && t.abilities[0].off?.length);
  }
  q.loc = '别处'; Gm.offSync(g);
  assert.ok(!s.abilities[0].off?.length && !t.abilities[0].off?.length);
  console.log('✓ H8 崩坏境界互相压制稳定，分开立即恢复');
}
{
  const { g, s } = duel(['隐匿于时间间隙的杀戮']);
  s.abilities[0].tempAb = 1;
  assert.ok(s.abilities.some(a => a.name === '气息遮断'));
  const plain = give(g, s, 'b', { temp: true }), erase = give(g, s, 'r', { temp: true, erase: true });
  const end = give(g, s, 'g', { tempR: g.round, erase: true });
  s.noPrepDraw = 1;
  g.phase = 'end'; Gm.act(g, GM, { type: 'advance' });
  assert.ok(!s.abilities.some(a => ['隐匿于时间间隙的杀戮', '气息遮断'].includes(a.name)));
  assert.ok(s.discard.includes(plain));
  for (const id of [erase, end]) assert.ok(![...s.hand, ...s.deck, ...s.discard].includes(id));
  console.log('✓ C14/H9 临时牌进弃牌或抹消，临时能力到期同时移除继承技能');
}
{
  const { g, t, attack } = duel([], ['背水一战']);
  t.hp = 4; attack(); take(g);
  assert.strictEqual(t.hp, 0);
  Gm.act(g, P(g, 1), { type: 'death', useKey: true });
  attack('r', { bonus: 1 }); take(g);
  assert.strictEqual(t.hp, 8);
  console.log('✓ Lancer 背水一战恰好0HP不触发，负数才触发');
}
const convert = g => Gm.act(g, P(g, 1), { type: 'choose', id: g.asks.find(k => k.name === '降临之神性').id, pick: ['mp'] });
{
  const { g, t, s, attack } = duel(['数维的感知'], ['降临之神性', '殉道者']);
  s.dmg = 5; t.ac = 8;
  attack('r', { bonus: 2 }); take(g); convert(g);
  assert.deepStrictEqual([t.hp, t.ac], [29, 4]);
  const d = duel(['团结的黑色国度'], ['降临之神性', '灵格压制']);
  d.t.ac = 8;
  d.use({ target: d.t.ref, cards: [give(d.g, d.s, 'r')] });
  convert(d.g);
  assert.deepStrictEqual([d.t.hp, d.t.ac, d.t.lgHits.n, d.p.dealt, d.q.taken], [29, 5, 1, 1, 1]);
  const z = duel(['团结的黑色国度'], ['迷途之叶', '灵格压制']);
  z.use({ target: z.t.ref, cards: [give(z.g, z.s, 'r')] });
  assert.ok(z.t.hp === 26 && !z.t.lgHits && !z.p.dealt && !z.q.taken);
  console.log('✓ H4/H5/B12 降临之神性优先于殉道者和质数转化，直伤计入战绩和灵格压制，流失不计');
}
{
  const { g, p, q, t } = duel([], ['决意之盾', '降临之神性']);
  t.statuses = { 伤害免疫: { n: 1, exp: [] } };
  Gm.act(g, P(g, 0), { type: 'attack', unit: 'u', card: give(g, p.units.u, 'r'), targets: [q.units.u.ref] });
  take(g); convert(g);
  assert.deepStrictEqual([q.units.u.hp, t.hp, t.statuses.伤害免疫?.n || 0], [28, 30, 0]);
  console.log('✓ H4/H5 决意之盾代承时可发动降临之神性并消耗自身伤害免疫');
}
{
  const { g, p, use } = duel([{ name: '备战', body: '备战环节，你摸一张牌。', type: 'skill' }]);
  g.phase = 'preparation'; p.engaged = false;
  assert.throws(() => use({}), /参战/);
  p.engaged = true; p.skipPrep = g.round;
  assert.throws(() => use({}), /跳过/);
  delete p.skipPrep; use({});
  assert.throws(() => use({}), /已经用过/);
  console.log('✓ C16 未参战、跳过备战及重复发动同段均被拦截');
}
{
  const { g, s } = duel(['花火一瞬', '浩淼剑势']);
  const cards = Object.values(g.cards).filter(c => c.name === '花火一瞬');
  assert.ok(cards.length && cards.every(c => c.erase));
  assert.strictEqual(s.abilities[1].cdLeft, 3);
  console.log('✓ 抹消牌头和自动被动冷却按原文生效');
}
{
  const g = mk(['P', 'Q']), [p] = g.groups;
  const card = give(g, p.units.s, 'g', { anyLoc: true });
  const sites = Gm.mapOf(g).nodes.map(n => n.id).filter(l => l !== p.loc);
  p.shMax = 2; p.strongholds = sites.slice(0, p.shMax);
  assert.throws(() => submit(g, 0, { kind: 'build', card, remove: '不存在' }), /据点已满/);
  for (const mode of ['anywhere', 'card']) assert.throws(() => submit(g, 0, { kind: 'move', mode, card, to: '不存在' }), /没有这个地点/);
  g.phase = 'answer'; g.pursuits = [{ from: p.id, status: 'await' }];
  p.units.u.hand = []; p.strongholds = [];
  const way = Gm.viewFor(g, p.id, 'u').pursueWays.find(w => w.card === card);
  Gm.act(g, P(g, 0), { type: 'pursue', to: way.to });
  assert.ok(p.units.s.discard.includes(card) && !p.units.u.discard.includes(card));
  console.log('✓ B07/B08/B09 据点替换和目的地校验，追击消耗实际持有者的牌');
}
{
  const { g, b, p, q, t } = duel([], ['气息遮断']);
  b.post[q.id] = { retreat: '目的地' };
  const white = give(g, t, 'white');
  const view = Gm.viewFor(g, p.id, 's');
  assert.strictEqual(view.groups[1].here, null);
  assert.ok(!view.battles[0].post[q.id].retreat && view.groups[1].revealed.some(c => c.id === white));
  assert.strictEqual(Gm.viewFor(g, q.id, 's').battles[0].post[q.id].retreat, '目的地');
  console.log('✓ B10 气息遮断隐藏位置和撤离目的地，白牌自动揭示');
}
{
  const { g, p, s } = duel();
  s.handLimit = 1; p.pendingDiscard = { s: 1 }; p.noCardsUntil = g.round;
  const shield = give(g, s, 'g', { shield: true }), red = give(g, s, 'r');
  give(g, s, 'b');
  const discard = card => Gm.act(g, P(g, 0), { type: 'discardDown', unit: 's', cards: [card] });
  assert.throws(() => discard(shield), /上限/);
  discard(red);
  Gm.act(g, P(g, 0), { type: 'useKey', use: 'redraw', unit: 's', cards: s.hand.slice(-1) });
  assert.strictEqual(s.hand.length, 2);
  console.log('✓ B13/B18 必须弃牌不受禁卡影响，弃至上限和令咒补牌按手牌占用计算');
}
{
  const { g, s, t, use, b } = duel(['神圣梦魇']);
  const cards = ['b', 'rainbow', 'b'].map(c => give(g, s, c));
  use({ actions: 1, mp: 3, cards, attack: { targets: [t.ref] } });
  for (const n of [1, 2, 3]) { assert.strictEqual(b.pending.difficulty, n); take(g); }
  assert.ok(!b.pending);
  console.log('✓ 神圣梦魇可用万色代蓝，三次攻击依次结算');
}
{
  const g = mk(['P', 'Q'], { P: { arch: '现代人' } }), [p, q] = g.groups;
  q.strongholds = [q.loc]; q.units.u.hand = [];
  assert.ok(!Gm.canFlee(g, q).ok);
  g.phase = 'answer'; g.pursuits = [{ from: p.id, status: 'await' }];
  p.units.u.hand = [];
  const sites = Gm.mapOf(g).nodes;
  const ways = () => Gm.viewFor(g, p.id, 'u').pursueWays;
  const site = sites.find(n => { p.loc = n.id; return ways().some(w => w.mode === 'free'); });
  assert.ok(site);
  Gm.act(g, P(g, 0), { type: 'pursue', to: ways().find(w => w.mode === 'free').to });
  assert.strictEqual(p.freeMove, 0); assert.strictEqual(p.adjUsed, 1);
  console.log('✓ B16/B17 原地不能逃离，现代人追击可消耗无视路径移动');
}
{
  const { g, q, s, t, attack } = duel();
  const id = s.deck[0]; g.cards[id].color = 'rg';
  attack('yellow');
  assert.ok(!s.hand.includes(id) && s.discard.includes(id));
  take(g);
  q.noCardsUntil = g.round; q.units.u.styleOne = true; q.units.u.style = Gm.BEATEN_BY.r;
  attack('r', { difficulty: 2 });
  const card = give(g, t, q.units.u.style);
  assert.throws(() => Gm.act(g, P(g, 1), { type: 'respond', unit: 's', style: true, cards: [card] }), /逃离/);
  console.log('✓ 黄色攻击弃置展示的多色牌，逃离禁卡覆盖武术家补牌');
}
{
  const g = mk(['P', 'Q']), [p, q] = g.groups;
  q.loc = p.loc;
  p.units.s.abilities.push({ id: 'shot', name: '行动射击', fx: { segs: [{ parts: [{ fx: [{ k: 'attack', color: 'r' }], gm: [] }] }] } });
  submit(g, 0, { kind: 'ability', abilityId: 'shot', attack: { targets: [q.units.s.ref] } }); submit(g, 1);
  assert.strictEqual(g.wait, 'step'); assert.strictEqual(g.strikes.length, 1);
  take(g);
  assert.ok(!g.wait && !g.strikes.length); assert.strictEqual(g.phase, 'encounter');
  console.log('✓ 行动点内的场外攻击响应完成后自动进入遭遇');
}
{
  const { g, b, p, q, s, t } = duel(['天灾乐章·天地合']);
  const id = s.hand.find(x => g.cards[x]?.name === '天灾乐章·天地合') || s.deck.find(x => g.cards[x]?.name === '天灾乐章·天地合') || (() => { const nid = 'c' + (g.nextId++); g.cards[nid] = { id: nid, name: '天灾乐章·天地合', color: 'none', kind: 'ability', abilityId: s.abilities[0].id }; return nid; })();
  s.hand = s.hand.filter(x => x !== id); s.deck = [id, ...s.deck.filter(x => x !== id)];
  Gm.draw(g, s, 1);
  Gm.act(g, P(g, 0), { type: 'choose', id: g.asks[0].id, pick: ['b'] });
  assert.ok(b.pending && Array.isArray(b.pending.queue), '只有1个合法目标时应直接发起攻击');
  assert.strictEqual(b.pending.queue.join(','), t.ref, '敌方幻身存活时天灾乐章不能指定受保护的篡者');
  take(g);
  t.dead = true; t.hp = 0;
  s.discard = s.discard.filter(x => x !== id);
  s.deck = [id, ...s.deck.filter(x => x !== id)];
  Gm.draw(g, s, 1);
  Gm.act(g, P(g, 0), { type: 'choose', id: g.asks[0].id, pick: ['b'] });
  assert.ok(b.pending && Array.isArray(b.pending.queue), '敌方幻身退场后应直接对篡者发起攻击');
  assert.strictEqual(b.pending.queue.join(','), q.units.u.ref, '敌方幻身退场后应允许指定敌方篡者');
  console.log('✓ 天灾乐章·天地合遵守御主保护（敌方幻身退场后解除）');
}
{
  const { g, b, p, q, t } = duel();
  t.abilities.push({ id: 'swift1', name: '迅捷技', fx: { segs: [{ swift: true, parts: [] }] } });
  t.abilities.push({ id: 'free1', name: '自由技', fx: { segs: [{ free: true, parts: [] }] } });
  b.cur = 0;
  assert.throws(() => Gm.act(g, P(g, 1), { type: 'useAbility', unit: 's', abilityId: 'swift1', actions: 0 }), /还没轮到你们/);
  Gm.act(g, P(g, 1), { type: 'useAbility', unit: 's', abilityId: 'free1', actions: 0 });
  console.log('✓ 战斗阶段仅[自由]能力可在对手回合使用，[迅捷]仍须轮到自己');
}
{
  const { g, b, q } = duel();
  b.round = 3; b.started = true; q.units.u.keys = 1;
  const dest = Gm.viewFor(g, q.id, 'u').keyDests[0];
  Gm.act(g, P(g, 1), { type: 'useKey', use: 'move', to: dest });
  assert.ok(b.over && b.endRound === 3 && /消耗秘钥强制撤退/.test(b.why), '记录战斗结束原因和轮次');
  assert.ok(b.summary && b.summary.leavers.length === 1 && b.summary.leavers[0].how === '消耗秘钥强制撤退', '记录秘钥撤退方');
  assert.ok(!('to' in b.summary.leavers[0]), '结算摘要不泄露撤退目的地');
  console.log('✓ 战斗结束记录原因、轮次与参战摘要（秘钥撤退不泄露目的地）');
}
{
  const rsDef = R.classes.find(x => x.id === 'Archer').abilities.find(x => x.name === '远距射击');
  const g = Gm.newGame({ seed: 7, mapId: 'chains', pool: [], groups: ['Archer', 'Target'].map((n, i) => ({ name: n, start: '', servant: { trueName: n, cls: i === 0 ? 'Archer' : 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities: i === 0 ? [{ name: rsDef.name, body: rsDef.text, type: 'class' }] : [] }, usurper: { name: 'u' } })) });
  Gm.act(g, { gm: true }, { type: 'start' });
  g.groups.forEach(x => { x.pendingDiscard = {}; });
  Gm.act(g, { gm: true }, { type: 'advance' });
  const [p, q] = g.groups;
  const near = Gm.adjMoves(g, p.loc, p)[0].to;
  q.loc = near;
  const c = give(g, p.units.s, 'r');
  submit(g, 0, { kind: 'scout', target: near }); submit(g, 1);
  assert.ok((g.asks || []).length === 1 && g.asks[0].name === '远距射击', '侦查命中后触发远距射击');
  assert.strictEqual(g.asks[0].data.join(','), q.units.s.ref, '远距射击目标列表应排除受保护的敌方篡者');
  Gm.act(g, P(g, 0), { type: 'choose', id: g.asks[0].id, pick: [c + '|r'] });
  assert.strictEqual(g.wait, 'step', '场外攻击挂起行动点');
  const v = Gm.viewFor(g, q.id, 's');
  assert.ok(v.askHold && v.strikes.length === 1 && v.strikes[0].pending.queue.join(',') === q.units.s.ref, '目标视角同时有 askHold 和来袭场外攻击且排除受保护御主');
  take(g);
  assert.ok(!g.wait && !(g.strikes || []).length, '响应承受后清空 g.wait 与 g.strikes，正常推进');
  console.log('✓ 远距射击：遵守御主保护、askHold 下保留来袭信息并可正常结算推进');
}
{
  const mk = () => {
    const g = Gm.newGame({ seed: 3, mapId: 'chains', pool: [], groups: ['P', 'Q', 'R', 'S'].map(n => ({ name: n, start: '', servant: { trueName: n, cls: 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, abilities: [] }, usurper: { name: 'u' + n } })) });
    Gm.act(g, { gm: true }, { type: 'start' });
    g.groups.forEach(x => { x.pendingDiscard = {}; });
    Gm.act(g, { gm: true }, { type: 'advance' });
    return g;
  };
  const kill = (g, i) => Gm.act(g, { gm: true }, { type: 'kill', unit: g.groups[i].units.s.ref });
  const stuck = (g, step) => g.phase === 'action' && g.step === step;
  let g = mk(); const s0 = g.step;
  submit(g, 1); submit(g, 2);
  kill(g, 0);
  assert.ok(stuck(g, s0) && g.groups[1].submitted, '还有组没提交时，有人阵亡不提前结算');
  kill(g, 3);
  assert.ok(!stuck(g, s0), '最后没提交的组阵亡后，行动点照常结算');
  const ap = g.groups[1].ap;
  assert.strictEqual(ap, g.groups[2].ap); assert.ok(!g.groups[1].submitted, '结算后清掉已提交的行动');
  assert.strictEqual(g.log.filter(l => (l.text || l.t || '').includes(`第${s0}行动点结算完毕`)).length, 1, '只结算一次');
  Gm.act(g, { gm: true }, { type: 'undo' });
  assert.ok(stuck(g, s0) && g.groups[3].alive, '撤销后回到阵亡前，不会又自动结算');
  g = mk(); const s1 = g.step; [1, 2, 3].forEach(i => { g.groups[i].ap = 0; });
  kill(g, 0);
  assert.ok(!stuck(g, s1), '唯一还能行动的组阵亡后，进入下一阶段');
  g = mk(); const s2 = g.step; [1, 2, 3].forEach(i => submit(g, i));
  const ref = g.groups[1].units.s.ref;
  g.asks = [{ id: 'k999', unit: ref, src: ref, ab: 'x', keep: { id: 'x', name: '测试', body: '', sv: {} }, name: '测试', opts: [['x', 'x']], min: 1, max: 1 }];
  kill(g, 0);
  assert.ok(g.asks.length === 1 && stuck(g, s2), '还有选择没做完时不结算');
  Gm.act(g, P(g, 1), { type: 'choose', id: 'k999', pick: ['x'] });
  assert.ok(!stuck(g, s2), '选完后接着结算');
  console.log('✓ 最后没提交的组阵亡后行动点不会卡住，也不会提前或重复结算');
}
console.log('全部通过');
