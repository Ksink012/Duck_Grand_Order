/* 圣杯杀·时缝之战 对局引擎（GM辅助）
 * 规则硬性部分由系统结算；技能效果由玩家点“使用”扣消耗、进CD，GM手动结算效果。
 * 状态是纯JSON；所有操作走 act(game, who, action)，who = {gm:true} 或 {group:'g0'}。
 */
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const RULES = isNode ? require('./rules.js') : root.SGRules;
  const MAPS = (isNode ? require('./maps.js') : root.SGMaps).MAPS;
  let AN = root.SGAnalyze || null;
  if (!AN && isNode) { try { AN = require('./analyze.js'); } catch (e) { AN = null; } }
  const SC = root.SGScripts || null; // 技能脚本
  const Chain = isNode ? require('./chain.js') : root.SGChain;
  const { emitEvent, filterEvents } = Chain;

  // ---------- 小工具 ----------
  function rngNext(g) {
    let a = (g.seed = (g.seed + 0x6D2B79F5) >>> 0);
    a = Math.imul(a ^ (a >>> 15), a | 1); a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
    return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
  }
  function shuffle(g, arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rngNext(g) * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
  const clone = o => JSON.parse(JSON.stringify(o));
  const COLOR_NAME = { r: '红', g: '绿', b: '蓝', none: '无色', rainbow: '万色', black: '黑', white: '白', yellow: '黄', unknown: '颜色不明' };
  const BEATEN_REV = { r: 'g', g: 'b', b: 'r' }, beats = p => (p && p.rev ? BEATEN_REV : BEATEN_BY); // 【来自未来的“信条”】：基础颜色响应规则逆转
  const BEATEN_BY = { r: 'b', g: 'r', b: 'g' }; // 攻击色 → 能响应它的颜色（蓝响应红、红响应绿、绿响应蓝）
  const PHASE_NAME = { lobby: '准备开局', prep: '准备阶段', action: '行动阶段', encounter: '遭遇', answer: '迎战/逃离', preparation: '备战阶段', battle: '战斗阶段', end: '结束阶段', over: '游戏结束' };
  const DMG_TYPES = {
    normal: { n: '伤害', bonus: true, ac: true, dr: true },
    true: { n: '真实伤害', bonus: true, ac: false, dr: false },
    fixed: { n: '固定伤害', bonus: false, ac: true, dr: false },
    blunt: { n: '钝性伤害', bonus: false, ac: true, dr: true },
    pierce: { n: '贯穿伤害', bonus: true, ac: false, dr: true },
    loss: { n: 'HP流失', bonus: false, ac: false, dr: false },
  };

  // 从能力正文读出卡牌颜色
  function parseColor(body) {
    const head = (body || '').split('\n').slice(0, 2).join(' ');
    const m = head.match(/[\[【](红蓝双色|红绿双色|蓝绿双色|万色|虹色|红色|蓝色|绿色|黑色|白色|黄色|无色|颜色不明)[\]】]/);
    if (!m) return 'none';
    const t = m[1];
    if (/万色|虹色/.test(t)) return 'rainbow';
    if (t === '红蓝双色') return 'rb'; if (t === '红绿双色') return 'rg'; if (t === '蓝绿双色') return 'gb';
    return { 红色: 'r', 蓝色: 'b', 绿色: 'g', 黑色: 'black', 白色: 'white', 黄色: 'yellow', 无色: 'none', 颜色不明: 'unknown' }[t] || 'none';
  }
  function cardCopies(body) { const m = (body || '').match(/\[卡牌(\d+)\]/); return m ? +m[1] : 0; }
  function parseCD(body) { const m = (body || '').match(/\[CD(\d+)\]/); return m ? +m[1] : 0; }
  const VOIDC = { r0: ['r', 'none'], g0: ['g', 'none'], b0: ['b', 'none'], rb0: ['r', 'b', 'none'], rg0: ['r', 'g', 'none'], gb0: ['g', 'b', 'none'], w0: ['r', 'g', 'b', 'none'] }; // 虚色牌：颜色 + 无色
  const MIX2 = { yk: ['yellow', 'black'], kw: ['black', 'white'], yw: ['yellow', 'white'], ykw: ['yellow', 'black', 'white'] }; // 【锯剑突斩】：黄黑白的多色牌
  function colorSet(c) { if (VOIDC[c]) return VOIDC[c]; if (MIX2[c]) return MIX2[c]; if (c === 'rb') return ['r', 'b']; if (c === 'rg') return ['r', 'g']; if (c === 'gb') return ['g', 'b']; return [c]; }
  function colorLabel(c) { return VOIDC[c] ? `虚${c === 'w0' ? '万色' : VOIDC[c].slice(0, -1).map(x => COLOR_NAME[x]).join('')}` : colorSet(c).map(x => COLOR_NAME[x] || x).join(''); }

  const RGB = ['r', 'g', 'b'];
  const RESPONSE_COLORS = [...RGB, 'black', 'white', 'yellow'];
  const blackColors = (p, c) => (c.color === 'rainbow' ? RGB : colorSet(c.color)).concat(c.plusW ? ['white'] : [])
    .filter(k => RESPONSE_COLORS.includes(k) && !p.notCols?.includes(k) && (!p.onlyCols || p.onlyCols.includes(k)));
  /**
   * 能否用某张牌响应某次攻击
   * att: {color, declared?}  attack.color 为有效色；万色攻击时 fromRainbow=true
   * card: 响应牌颜色；declared: 万色牌宣言的颜色
   */
  function canRespond(att, cardColor, declared) {
    if (cardColor === 'rainbow' && declared && !RGB.includes(declared)) return { ok: false };
    if (att.color === 'black' && !blackColors(att, { color: cardColor }).length) return { ok: false };
    const aC = att.color; if (att.anyCol && att.queue && att.anyCol === att.queue[att.idx]) return { ok: true }; // 目标可以用任意颜色响应
    if (MIX2[aC]) { const l = MIX2[aC].map(k => canRespond(Object.assign({}, att, { color: k }), cardColor, declared)); return l.find(z => z.ok) || l[0]; } // 能响应其中一种颜色就行
    const rgbC = cardColor === 'rainbow' ? ['r', 'g', 'b'] : colorSet(cardColor); // notCols 不能用含这些颜色的牌、onlyCols 只能用含这些颜色的牌
    if (att.notCols && (cardColor === 'rainbow' ? rgbC.every(c => att.notCols.includes(c)) : rgbC.some(c => att.notCols.includes(c)))) return { ok: false };
    if (att.alsoCols && rgbC.some(c => att.alsoCols.includes(c))) return { ok: true }; // 能力写明这些颜色也能响应
    if (att.blueAny && att.queue && att.blueAny === att.queue[att.idx] && rgbC.includes('b') && cardColor !== 'rainbow') return { ok: ['r', 'g', 'b'].some(d => canRespond(Object.assign({}, att, { blueAny: null }), 'rainbow', d).ok) }; // 蓝牌当万色
    if (att.onlyCols) return { ok: rgbC.some(c => att.onlyCols.includes(c)) };
    const fromRainbow = !!att.fromRainbow;
    if (att.noRainbow && cardColor === 'rainbow') return { ok: false };
    if (att.pureRgb && !rgbC.every(c => ['r', 'g', 'b'].includes(c))) return { ok: false }; // 不能用虚色牌和含红蓝绿以外颜色的牌
    let cs = cardColor === 'rainbow' ? [declared || 'r'] : colorSet(cardColor);
    if (aC === 'yellow' && att.banCol) return { ok: cs.some(c => c !== 'none' && !att.banCol.includes(c)) };
    if (VOIDC[aC]) return { ok: true }; // 虚色攻击带无色：任一颜色都能响应
    if (aC === 'unknown' || aC === 'yellow') return { ok: true, warn: '颜色不明/黄色攻击需按特殊规则响应，由GM判定' };
    for (const c of cs) {
      if (aC === 'none') { return { ok: true }; } // 无色攻击：任一颜色可响应
      if (c === 'none') continue;                 // 无色只能响应无色
      if (aC === 'black') return { ok: true };
      if (c === 'black') { if (aC === 'black' || fromRainbow) return { ok: true }; continue; }
      if (c === 'white') { if (aC !== 'black' && !fromRainbow) return { ok: true }; continue; }
      if (aC === 'white') { if (c !== 'black' && c !== 'none') return { ok: true }; continue; }
      for (const a of colorSet(aC)) if (beats(att)[a] === c) return { ok: true };
    }
    return { ok: false };
  }

  // 用一张具体的牌响应：plusW = 这张牌本回合额外具有白色
  function respCard(att, c, declared, g = CUR_G) { let r = canRespond(att, c.color, declared); if (!r.ok && c.plusW) r = canRespond(att, 'white'); // same：牌上写明可以响应同色
    if (!r.ok && c.same && !(g && isOff(abilityOfCard(g, c))) && !att.onlyCols && !colorSet(c.color).some(k => (att.notCols || []).includes(k)) && colorSet(c.color).some(k => colorSet(att.color).includes(k))) r = { ok: true }; return r; }
  // 响应用的牌要颜色一致时，挑出能凑成同色的最多的一组
  function sameSet(l, col) { return ['r', 'g', 'b', 'black', 'white', 'none'].map(k => l.filter(y => colHas(col(y), k))).sort((x, y) => y.length - x.length)[0]; }

  // ---------- 地图 ----------
  const XNC = new WeakMap(); // g.xn：能力新建的地点；closed 的只画出来，不能走进去
  function mapOf(g, all) { const m = MAPS[g.mapId] || MAPS.chains, x = g.xn; if (!x || !x.length) return m; let z = XNC.get(x); if (!z || z.n !== x.length || z.m !== m) { z = { n: x.length, m, a: Object.assign({}, m, { nodes: m.nodes.concat(x.filter(y => !y.closed)) }), b: Object.assign({}, m, { nodes: m.nodes.concat(x) }) }; XNC.set(x, z); } return all ? z.b : z.a; }
  const cutsOf = g => (g.cutR && g.cutR.r === g.round ? (g.cuts || []).concat(g.cutR.l) : g.cuts || []); // cutR：只断开这一回合
  const absorbFor = (g, grp) => { grp.souls = (grp.souls || 0) + 1; emitEvent(g, 'SPIRIT_ABSORB', { group: grp.id, unit: grp.units.s.ref, done: true, direct: true }, [grp.id]); if (grp.absorbPick) grp.absorbMore = (grp.absorbMore || 0) + 1; else grp.absorbPick = { n: 3, free: hasAb(grp.units.s, '兽之权能') }; acuOpen(g, grp); };
  const ARENA = '决斗场', MIX = '共通地点', XY = { 决斗场: [110, 150], 拉莱耶: [1030, 150] };
  const addNode = (g, id, closed) => { if (!(g.xn || []).some(n => n.id === id)) g.xn = (g.xn || []).concat({ id, layer: 9, ext: 1, closed: closed ? 1 : 0, x: (XY[id] || [1030, 330])[0], y: (XY[id] || [1030, 330])[1] }); };
  const zoneLoc = (g, grp) => (g.mix && g.mix.r === g.round && g.mix.l.includes(grp.loc) ? MIX : grp.loc); // 【乱象孽生】：几个地点算同一个
  const inDuo = (g, loc) => !!g.duo && g.duo.r === g.round && g.duo.loc === loc; // 【真赝相爱】
  const forceHook = (g, u, h, b, d) => { for (const a of u.abilities.slice()) { const z = scriptOf(a); if (z && z[h] && !isOff(a)) runHook(g, u, a, h, b, d, z[h], true); } }; // 死了也触发
  // 准备阶段的补给：抽到手牌上限、回满MP（已满则+1额外MP）
  function supplyOne(g, u) { if (u.dead) return; fillHand(g, u); if (u.mp < u.mpMax) u.mp = u.mpMax; else { const cap = xCap(g, u); if (u.extraMp >= cap) xOver(g, u); u.extraMp = Math.min(cap, u.extraMp + 1 + xUp(u)); } }
  function arenaOver(g, b) { // 决斗场结束：剩下的组吸收残灵，再选一处地点进入
    const live = b.groups.map(id => G(g, id)).filter(y => y.alive), dead = b.groups.length - live.length, h = U(g, b.arena);
    if (live.length === 1) for (let i = 0; i < dead; i++) { absorbFor(g, live[0]); log(g, `${live[0].name} 吸收了死亡组的残灵`, [live[0].id]); }
    live.forEach(y => { y.loc = pickR(g, mapOf(g).nodes.map(n => n.id)); }); g.xn = (g.xn || []).filter(n => n.id !== ARENA); akashaSync(g); log(g, '【决斗场】消失了', 'all');
    if (h && SC) live.forEach(y => forceHook(g, h, 'arenaEnd', null, { won: y }));
  }
  const shunOn = (g, z) => { const b = g.battles.find(y => y.id === z.b && !y.over); return !!b && b.round <= z.r; };
  const forestBar = (g, grp, to) => aliveGroups(g).some(o => o !== grp && o.forest && o.strongholds.includes(to));
  const shadowAt = (g, y) => (g.round >= 3 && y.loc0 && gflag(y, 'shadow') ? y.loc0 : null); // 【追逐我的影子】：侦查和公开只能看到上回合最后的地点
  const maskOf = (g, me, y) => { if (!gflag(y, 'mask')) return y; const l = aliveGroups(g).filter(z => z !== me && z !== y); return l.length ? l[Math.floor(rngNext(g) * l.length)] : y; }; // 【欺伪双身】：侦查时显示成随便一个别的组
  function edgesOf(g) { const l = mapOf(g).edges, cs = cutsOf(g); return cs.length ? l.map(e => (cs.includes(e.a + '|' + e.b) ? Object.assign({}, e, { type: 'block' }) : e)) : l; } // g.cuts：被能力变成无法通行的路
  function openChain(g) {
    const m = mapOf(g);
    if (!m.chains.length) return -1;
    return Math.floor(Math.max(0, g.round - 1) / (m.chainPeriod || 3)) % m.chains.length;
  }
  function chainSegments(g) {
    const i = openChain(g); if (i < 0) return [];
    return mapOf(g).chains[i].segments;
  }
  function layerOf(g, loc) { const n = mapOf(g).nodes.find(x => x.id === loc); return n ? n.layer : 0; }
  // 相邻移动目标（含下坠）
  // ringSh（【护宗秘法】）：相邻地点全是某组据点的地点。对那一组来说处处相邻；对困在里面的别组来说没有路
  const ringBy = (g, loc) => { if (!SC || !g.groups) return []; const l = freeMoves(g, loc); return l.length ? aliveGroups(g).filter(o => o.strongholds.length >= l.length && l.every(x => o.strongholds.includes(x)) && gflag(o, 'ringSh')) : []; };
  const ringOut = (g, from, grp) => { if (!grp || !SC || !grp.units || !grp.units.s || !grp.units.s.abilities || !gflag(grp, 'ringSh')) return []; const me = grp; return mapOf(g).nodes.map(n => n.id).filter(n => { const l = freeMoves(g, n); return n !== from && l.length && l.every(x => me.strongholds.includes(x)); }); };
  function adjMoves(g, from, grp) {
    const out = [], tw = !!grp && gflag(grp, 'twoWay'); if (grp && grp.noMoveR === g.round && g.phase === 'action') return out; // 本回合不能移动
    if (grp && ringBy(g, from).some(o => o !== grp)) return out;
    for (const e of edgesOf(g)) {
      if (tw && (e.type === 'one' || e.type === 'block')) { if (e.a === from) out.push({ to: e.b, via: '双向' }); if (e.b === from) out.push({ to: e.a, via: '双向' }); continue; }
      if (e.type === 'two') { if (e.a === from) out.push({ to: e.b, via: '双向' }); if (e.b === from) out.push({ to: e.a, via: '双向' }); }
      if (e.type === 'one' && e.a === from) out.push({ to: e.b, via: '单向' });
      if (e.type === 'fall' && e.a === from) out.push({ to: e.b, via: '下坠' });
    }
    ringOut(g, from, grp).forEach(to => { if (!out.some(z => z.to === to)) out.push({ to, via: '据点环绕' }); });
    return out;
  }
  function chainMoves(g, from, grp) {
    const out = []; if (grp && ringBy(g, from).some(o => o !== grp)) return out;
    for (const [a, b] of chainSegments(g)) { if (a === from) out.push(b); if (b === from) out.push(a); }
    return out;
  }
  // 可侦查：当前地点 + 同层相连地点（两个方向都算） + 开放锁链两端；高处另可额外选一个下坠目标
  // 无视通行路径的相邻地点：任何一条连线（单向反着走、下坠往上、无法通行都算）
  function freeMoves(g, from) {
    const set = new Set();
    for (const e of edgesOf(g)) { if (e.a === from) set.add(e.b); if (e.b === from) set.add(e.a); }
    set.delete(from); return Array.from(set);
  }
  // range>1（魔眼使）：从可侦查的地点再往外扩一圈
  function scoutTargets(g, from, range, grp) {
    if (range > 1) {
      const base = scoutTargets(g, from, 1, grp); const set = new Set(base.main);
      base.main.forEach(l => scoutTargets(g, l, range - 1, grp).main.forEach(x => set.add(x)));
      return { main: Array.from(set), extra: base.extra.filter(x => !set.has(x)) };
    }
    const set = new Set([from]), bs = !!mapOf(g).blockScout; // blockScout：这张图的无法通行路「仅侦查相邻」
    for (const e of edgesOf(g)) {
      if (e.type === 'two' || e.type === 'one' || (e.type === 'block' && (bs || (grp && gflag(grp, 'twoWay'))))) { if (e.a === from) set.add(e.b); if (e.b === from) set.add(e.a); }
    }
    chainMoves(g, from).forEach(x => set.add(x));
    const falls = edgesOf(g).filter(e => e.type === 'fall' && e.a === from).map(e => e.b);
    return { main: Array.from(set), extra: falls };
  }

  // ---------- 创建 ----------
  const lv = (tbl, i) => tbl[Math.max(0, Math.min(tbl.length - 1, i || 0))];
  function mkServant(g, gid, s) {
    const A = RULES.servantAttrs.attrs, a = s.attrs || {};
    const val = k => lv(A.find(x => x.k === k).v, a[k]);
    const u = {
      ref: gid + ':s', role: 'servant', name: s.trueName || s.name || '幻身', cls: s.cls || '', player: s.player || '',
      attrs: Object.assign({ str: 0, end: 0, agi: 0, mag: 0, luk: 0 }, a),
      dmg: val('str'), hpMax: val('end'), hp: val('end'), actions: val('agi'), mpMax: val('mag'), mp: val('mag'), extraMp: 0, handLimit: val('luk'),
      ac: 0, dr: 0, bonus: 0, status: '', dead: false,
      deck: [], hand: [], discard: [], abilities: [],
    };
    // 基本牌（战术分布）
    const t = s.tactic || { r: 8, g: 8, b: 8 };
    u.tactic = { r: t.r || 0, g: t.g || 0, b: t.b || 0 }; // 色卡分布（真名看破后对手可见）
    for (const c of ['r', 'g', 'b']) for (let i = 0; i < (t[c] || 0); i++) u.deck.push(mkCard(g, { kind: 'base', color: c, name: COLOR_NAME[c] + ({ r: '·猛击', g: '·迅击', b: '·技击' }[c]) }));
    // 能力（职阶技能 + 保留的7项）
    for (const ab of (s.abilities || [])) addAbility(g, u, ab);
    shuffle(g, u.deck);
    return u;
  }
  function addAbility(g, u, ab) {
    const id = 'a' + (g.nextId++);
    const fx = AN ? AN.analyze(ab.name, ab.body || '', ab.fx || '') : null;
    const a = { id, name: ab.name, body: ab.body || '', fxExtra: ab.fx || '', type: ab.type || 'skill', hr: !!ab.hr, character: ab.character || '', cd: parseCD(ab.body), cdLeft: 0, charge: 0, cardColor: fx && fx.copies ? fx.color : parseColor(ab.body), slot: ab.slot || '', fx };
    for (const k of ['opt', 'rnd', 'via']) if (ab[k]) a[k] = ab[k]; // 车卡时选的选项 / 随机获得的第几项 / 由哪项能力带来的
    u.abilities.push(a);
    if (fx) {
      g.statusDefs = g.statusDefs || {};
      fx.statuses.forEach(d => { if (/^该牌|^地点效果/.test(d.text || '') || /^奇穴/.test(d.name)) return; const o = g.statusDefs[d.name]; if (!o || (!o.auto && d.auto)) g.statusDefs[d.name] = d; });
    }
    const n = (fx ? fx.copies : cardCopies(ab.body)) || (ab.slot === 'item' ? 1 : 0);
    const cseg = fx && fx.segs.find(s => s.card);
    for (let i = 0; i < n; i++) u.deck.push(mkCard(g, { kind: 'ability', abilityId: id, name: ab.name, color: fx && fx.each ? fx.each[i % fx.each.length] : a.cardColor, cfx: cseg ? cseg.cardFx : undefined, temp: fx && fx.temp || undefined, erase: fx && fx.erase || undefined, shield: fx && fx.shield || undefined, reveal: fx && fx.reveal || undefined }));
    if (g.phase && g.phase !== 'lobby') onGain(g, u, a);
    return a;
  }

  // ---------- 技能效果（由技能解析自动结算的部分） ----------
  const STAT_CN = { apMax: '行动点', dmg: '伤害基准', actions: '动作', handLimit: '手牌上限', mpMax: 'MP上限', hpMax: 'HP上限', dr: '减伤', bonus: '增伤', ac: 'AC', adjMax: '相邻移动次数', scout: '侦查距离', shMax: '据点上限', styleMax: '战术风格次数' };
  function grpOfUnit(g, u) { return G(g, u.ref.split(':')[0]); }
  const capShut = u => { const y = u.abilities.find(z => !isOff(z) && (scriptOf(z) || {}).noHpMax); return `${y ? `持有【${y.name}】` : ''}时不能增加HP上限`; };
  // 被动里无条件的常驻数值：获得能力时加上，换掉能力时减回去
  function onGain(g, u, a) {
    const def = scriptOf(a);
    const mate = grpOfUnit(g, u).units[u.role === 'servant' ? 'u' : 's'];
    if (def && def.mateStat && !mate.dead && !flag(mate, 'aloof')) for (const [stat, n] of Object.entries(def.mateStat)) { (a.mateApplied ||= []).push({ stat, n }); applyStat(g, grpOfUnit(g, u), mate, stat, n, 0); }
    if (def && a.fx && a.fx.announce) announceAb(g, a);
    if (def && def.gain) runHook(g, u, a, 'gain', null, { start: g.phase === 'starting' });
    if (def && def.stat) {
      const all = Object.entries(def.stat).map(([stat, n]) => ({ stat, n })), st = all.filter(e => !(e.stat === 'hpMax' && e.n > 0 && flag(u, 'noHpMax')));
      a.statApplied = (a.statApplied || []).concat(st);
      st.forEach(e => applyStat(g, grpOfUnit(g, u), u, e.stat, e.n, 0));
      log(g, `${unitLabel(g, u)}【${a.name}】常驻：${all.map(e => `${STAT_CN[e.stat]}${e.n > 0 ? '+' : ''}${e.n}${st.includes(e) ? '' : `没有加上，${capShut(u)}`}`).join('，')}`, [grpOfUnit(g, u).id]);
    }
    if (!a.fx) { if (a.name === '初萌之芽') sproutApply(g, u, a); return; }
    const grp = grpOfUnit(g, u);
    for (const s of a.fx.segs) {
      const passiveLike = s.passive || (!s.cd && !s.cost && !s.free && !s.charge && !s.counter && !s.card);
      s.parts.forEach(p => {
        if (p.trig === 'gain') { runPart(g, grp, u, a, p, {}); return; }
        if (passiveLike && !p.trig && !p.when && !p.gm.length) {
          const st = p.fx.filter(e => e.k === 'stat' && !e.until);
          if (!st.length) return;
          a.statApplied = (a.statApplied || []).concat(st.map(e => ({ stat: e.stat, n: e.n })));
          st.forEach(e => applyStat(g, grp, u, e.stat, e.n, e.heal));
          log(g, `${unitLabel(g, u)}【${a.name}】常驻：${st.map(AN.fxText).join('，')}`, [grp.id]);
        }
      });
    }
    if (a.name === '初萌之芽') sproutApply(g, u, a);
  }
  const pubAb = (g, a) => showAb(g, null, a, aliveGroups(g).filter(y => !Object.values(y.units).some(z => z.abilities.includes(a))).map(y => y.id), 'pub');
  const announceAb = (g, a) => { if (a) pubAb(g, a); if (a) for (const y of aliveGroups(g)) for (const z of Object.values(y.units)) if (z.abilities.includes(a)) annMark(g, z, a); if (a) log(g, `公屏展示：【${a.name}】${String(a.body || '').replace(/\s*\n\s*/g, ' ')}`, 'all'); };
  // 失去能力：收回数值，并移除它的牌
  function lostHook(g, u, ab, now) {
    const d = rawScript(ab);
    if (d && d.lost) runHook(g, u, ab, 'lost', null, { now }, d.lost, true);
  }
  function dropAb(g, u, a) {
    onLose(g, u, a); u.abilities = u.abilities.filter(y => y !== a);
    for (const z of ['deck', 'hand', 'discard']) u[z] = u[z].filter(id => g.cards[id].abilityId !== a.id);
    const oz = a.prizePid && (g.prizes || []).find(z => z.pid === a.prizePid); if (oz) oz.holder = null; return oz;
  }
  function onLose(g, u, a) {
    const grp = grpOfUnit(g, u);
    (a.statApplied || []).forEach(e => applyStat(g, grp, u, e.stat, -e.n));
    a.statApplied = [];
    (a.mateApplied || []).forEach(e => applyStat(g, grp, grp.units[u.role === 'servant' ? 'u' : 's'], e.stat, -e.n));
    a.mateApplied = [];
    // 被替换下时移除这项能力产生的牌
    if (a.fx && a.fx.removeOnLose) {
      let n = 0;
      for (const k of ['s', 'u']) { const uu = grp.units[k]; for (const pile of ['hand', 'deck', 'discard']) uu[pile] = uu[pile].filter(id => { const c = g.cards[id]; if (c && c.abilityId === a.id && c.kind === 'token') { delete g.cards[id]; n++; return false; } return true; }); }
      if (n) log(g, `【${a.name}】被替换下，移除了${n}张衍生牌`, [grp.id]);
    }
  }
  // ---- 带条件的职阶被动（文字解析不出条件，单独结算） ----
  const hasAb = (u, name) => !!u && !u.dead && (u.abilities || []).some(a => a.name === name && !isOff(a));
  // 【初萌之芽】1点减伤与1点增伤，首名/第二名幻身离场后减伤/增伤各减1
  function sproutApply(g, u, a) {
    const grp = grpOfUnit(g, u); const d = g.servantGone || 0;
    const st = [{ stat: 'dr', n: d >= 1 ? 0 : 1 }, { stat: 'bonus', n: d >= 2 ? 0 : 1 }].filter(e => e.n);
    a.statApplied = (a.statApplied || []).concat(st);
    st.forEach(e => applyStat(g, grp, u, e.stat, e.n));
    if (st.length) log(g, `${unitLabel(g, u)}【初萌之芽】：${st.map(e => STAT_CN[e.stat] + '+1').join('，')}`, [grp.id]);
  }
  function sproutDecay(g) {
    const d = g.servantGone; const stat = d === 1 ? 'dr' : d === 2 ? 'bonus' : null; if (!stat) return;
    for (const grp of aliveGroups(g)) for (const k of ['s', 'u']) {
      const u = grp.units[k]; if (u.dead) continue;
      const a = u.abilities.find(x => x.name === '初萌之芽'); if (!a) continue;
      const arr = isOff(a) ? (a.held || [[]])[0] : a.statApplied || [], i = arr.findIndex(e => e.stat === stat); if (i < 0) continue;
      arr.splice(i, 1); if (isOff(a)) continue; applyStat(g, grp, u, stat, -1);
      log(g, `${unitLabel(g, u)}【初萌之芽】第${d}名幻身离场：${STAT_CN[stat]}-1`, [grp.id]);
    }
  }
  // 【混沌量化】本回合进行过至少三次不同颜色的攻击后，本回合内具有2点增伤
  function chaosTrack(g, u, color) {
    if (!hasAb(u, '混沌量化') || ['none', 'unknown', '', null, undefined].includes(color)) return;
    if (!u.atkColors || u.atkColors.r !== g.round) u.atkColors = { r: g.round, c: [], done: false };
    if (!u.atkColors.c.includes(color)) u.atkColors.c.push(color);
    if (u.atkColors.c.length >= 3 && !u.atkColors.done) {
      u.atkColors.done = true;
      const grp = grpOfUnit(g, u);
      applyStat(g, grp, u, 'bonus', 2); (u.tmpStats = u.tmpStats || []).push({ stat: 'bonus', n: 2, until: 'roundEnd', src: '混沌量化' });
      log(g, `${unitLabel(g, u)}【混沌量化】本回合已用三种不同颜色攻击：增伤+2（到回合结束）`, [grp.id]);
    }
  }
  // 【灵格压制】每个战斗阶段内，第二次受到伤害后获得2层[临时][伤害免疫]
  function soulPress(g, b, u) {
    if (!b || b.field || !hasAb(u, '灵格压制')) return;
    if (!u.lgHits || u.lgHits.b !== b.id) u.lgHits = { b: b.id, n: 0 };
    if (++u.lgHits.n !== 2) return;
    g.statusDefs = g.statusDefs || {};
    if (!g.statusDefs['伤害免疫'] || !g.statusDefs['伤害免疫'].prevent) g.statusDefs['伤害免疫'] = Object.assign({ name: '伤害免疫', text: '每1层可防止你受到的一次伤害（包括0点伤害），上限3层。受到伤害时若有层数，则强制触发。' }, g.statusDefs['伤害免疫'] || {}, { prevent: true, max: 3 });
    const got = addStatus(g, u, '伤害免疫', 2, grpOfUnit(g, u).id);
    (u.tmpSt = u.tmpSt || []).push({ name: '伤害免疫', n: got });
    log(g, `${unitLabel(g, u)}【灵格压制】本次战斗第二次受到伤害：获得${got}层[临时][伤害免疫]`, b.groups);
  }
  function adjustActions(g, grp, u, delta) {
    const b = g.phase === 'battle' && liveBattle(g, grp);
    if (!b || !delta || u.dead || b.order[b.cur] !== grp.id) return;
    if (u === grp.units.u && !u.ownActions && !grp.units.s.dead) return;
    const pool = u.ownActions ? 'uLeft' : 'actionsLeft';
    b[pool] = Math.max(0, (b[pool] || 0) + delta);
  }
  function applyStat(g, grp, u, stat, n, heal) {
    if (stat === 'apMax') { grp.apMax = (grp.apMax == null ? 4 : grp.apMax) + n; return; }
    if (stat === 'adjMax') { grp.adjMax = (grp.adjMax == null ? 1 : grp.adjMax) + n; grp.adjMoved = (grp.adjUsed || 0) >= grp.adjMax; return; }
    if (stat === 'scout') { grp.scoutRange = (grp.scoutRange || 1) + n; return; }
    if (stat === 'shMax') { grp.shMax = (grp.shMax || 2) + n; return; }
    if (stat === 'styleMax') { u.styleMax = (u.styleMax || 1) + n; u.styleUsed = (u.styleCount || 0) >= u.styleMax; return; }
    if (stat === 'hpMax' && g.phase === 'starting') heal = Math.max(heal || 0, n); // 开局时HP是满的
    u[stat] = (u[stat] || 0) + n;
    if (stat === 'actions') adjustActions(g, grp, u, n);
    if (stat === 'hpMax') u.hp = Math.min(u.hpMax, u.hp + Math.max(0, heal || 0));
    if (stat === 'mpMax') u.mp = Math.min(u.mp, u.mpMax);
  }
  // ---- 层数状态 ----
  function statusDef(g, name) { const z = SC && SC.status && SC.status(name); if (z && z.noCap) return Object.assign({ name, text: '' }, (g.statusDefs || {})[name], { max: 0 }); return (g.statusDefs || {})[name] || { name, text: (z && z.text) || '', max: z && z.max }; }
  // 层数上限：0 = 没有。持有者的能力可以取消或提高，给出状态的一方也可以取消（奇穴）
  function stCap(g, u, name, d, src) {
    if (!d.max || !SC) return d.max || 0; const defs = u.abilities.map(a => { const z = scriptOf(a) || {}; return z.uncapOn && !z.uncapOn(g, u, a) ? Object.assign({}, z, { uncap: null }) : z; }); if (defs.some(z => z.uncap === name)) return 0;
    const y = src && G(g, src); if (y && [y.units.s, y.units.u].some(t => t.abilities.some(a => a.acu && (scriptOf(a) || {}).uncapOut === name))) return 0;
    return d.max + ((g.capAll || {})[name] || 0) + defs.reduce((n, z) => n + ((z.capUp || {})[name] || 0), 0);
  }
  function addStatus(g, u, name, n, src) {
    if (!n || (n > 0 && src && src !== u.ref.split(':')[0] && flag(u, 'noStatus'))) return 0;
    if (n > 0 && SC && u.abilities.some(a => { const k = (scriptOf(a) || {}).noSt; return k && name.includes(k); })) { log(g, `${unitLabel(g, u)} 免疫[${name}]`, [u.ref.split(':')[0]]); return 0; } // noSt：免疫名称包含这个字的状态
    if (n < 0 && name === '猩红腐败' && ((u.statuses || {})['猩红锁定'] || {}).n > 0) return 0; // [猩红锁定]：[猩红腐败]无法被移除
    if (n > 0 && src && src !== u.ref.split(':')[0] && name !== '层数状态抗性') { // [层数状态抗性]：移除几层，就少获得几层别人给的状态
      const z = (u.statuses || {})['层数状态抗性'], k = Math.min(z ? z.n : 0, n);
      if (k > 0) { addStatus(g, u, '层数状态抗性', -k); n -= k; log(g, `${unitLabel(g, u)} 用${k}层[层数状态抗性]抵消了${k}层[${name}]`, [src, u.ref.split(':')[0]]); if (!n) return 0; }
    }
    { const z = (u.statuses || {})['螯刺']; if (n > 0 && z && z.n > 0 && name !== '螯刺' && src && z.src === src && src !== u.ref.split(':')[0]) n++; } // [螯刺]：获得来源给的状态时多1层
    const d = statusDef(g, name);
    u.statuses = u.statuses || {};
    const st = u.statuses[name] || (u.statuses[name] = { n: 0, src: src || '', exp: [] });
    const before = st.n;
    if (n > 0) {
      let over = 0; const cap = stCap(g, u, name, d, src);
      for (let i = 0; i < n; i++) {
        if (cap && st.n >= cap) { over++; if (d.dropOld && d.dur && st.exp.length) { st.exp.shift(); st.exp.push(g.round + d.dur); } continue; }
        st.n++; if (d.dur) st.exp.push(g.round + d.dur);
      }
      if (over && SC) fireScript(g, u, 'stOver', null, { st: name, n: over });
      if (src) st.src = src;
    } else {
      const k = Math.min(st.n, -n); st.n -= k; st.exp.splice(0, k);
    }
    { let z = st.n - before; if (z < 0 && st.off) { const k = Math.min(st.off, -z); st.off -= k; z += k; } statusMods(u, d, z); }
    if (st.n <= 0) delete u.statuses[name];
    return st.n - before;
  }
  function statusMods(u, d, delta) {
    if (!delta || !d.mods) return;
    for (const k in d.mods) { u[k] = (u[k] || 0) + d.mods[k] * delta; if (k === 'mpMax') u.mp = Math.min(u.mp, u.mpMax); }
  }
  // 回合结束：[回合结束时移除] 清空；按回合计时的层数到期
  function expireStatuses(g, u) {
    if (!u.statuses) return;
    for (const name of Object.keys(u.statuses)) {
      const d = statusDef(g, name); const st = u.statuses[name];
      if (d.until === 'turnEnd') { addStatus(g, u, name, -st.n); continue; }
      if (d.dur) { const k = st.exp.filter(r => r <= g.round).length; if (k) addStatus(g, u, name, -k); }
    }
  }
  const stText = u => Object.entries(u.statuses || {}).map(([k, s]) => `[${k}]×${s.n}`).join(' ');
  // ---- 衍生牌 ----
  function tokenDef(a, name) { return a && a.fx && a.fx.tokens.find(t => t.name === name); }
  function mkToken(g, a, t, vi) {
    const v = vi != null ? t.variants[vi] : null;
    const name = v ? (/X$/.test(t.name) ? t.name.replace(/X$/, v.tag) : t.name + '·' + v.tag) : t.name;
    const cfx = v ? mergeCfx(t.fx, v.fx) : t.fx;
    return mkCard(g, { kind: 'token', abilityId: a.id, name, color: t.color, temp: !!t.temp, erase: !!t.erase, shield: t.shield || undefined, reveal: t.reveal || undefined, text: [t.text, v ? `[${v.tag}]${v.text}` : ''].filter(Boolean).join('\n'), cfx });
  }
  function mergeCfx(a, b) {
    const o = { atk: Object.assign({}, a.atk), onHit: a.onHit.concat(b.onHit), onAttack: (a.onAttack || []).concat(b.onAttack || []), onRespond: a.onRespond.concat(b.onRespond), onUse: (a.onUse || []).concat(b.onUse || []), gm: a.gm.concat(b.gm) };
    for (const k in b.atk) o.atk[k] = typeof b.atk[k] === 'number' ? (o.atk[k] || 0) + b.atk[k] : b.atk[k];
    return o;
  }
  // 跑一段效果。o.target = 目标角色ref；返回做了什么（文字）
  function runFx(g, grp, u, a, list, o) {
    const done = [];
    for (const e of list) {
      switch (e.k) {
        case 'announce': announceAb(g, a); break;
        case 'draw': { const n = draw(g, u, e.n); if (n) fx(g, { type: 'draw', unit: u.ref, cards: u.hand.slice(-n) }, [grp.id]); done.push(`抽了${n}张`); break; }
        case 'heal': { if (flag(u, 'rose') && !roseOk(a)) { roseBank(g, u, healAmt(g, u, e.n), done); break; } const b = u.hp; u.hp = Math.min(u.hpMax, u.hp + healAmt(g, u, e.n)); done.push(`回复${u.hp - b}HP`); healed(g, u, u.hp - b, u, a); break; }
        case 'mp': { if (u.noMpR === g.round) break; const b = u.mp; u.mp = Math.min(u.mpMax, u.mp + mpGain(g, u, e.n)); done.push(`回复${u.mp - b}MP`); break; }
        case 'extraMp': done.push(`额外MP+${gainX(g, u, e.n, e.temp)}`); break;
        case 'ac': if (flag(u, 'rose')) { roseBank(g, u, e.n, done); break; } u.ac += e.n; done.push(`AC+${e.n}`); break;
        case 'stat':
          applyStat(g, grp, u, e.stat, e.n, e.heal);
          if (e.until) (u.tmpStats = u.tmpStats || []).push({ stat: e.stat, n: e.n, until: e.until, src: a ? a.name : '' });
          done.push(`${STAT_CN[e.stat]}+${e.n}${e.until === 'battleEnd' ? '（到本次战斗阶段结束）' : e.until === 'roundEnd' ? '（到回合结束）' : ''}`); break;
        case 'charge': {
          if (!a) break;
          const segs = (a.fx && a.fx.segs.filter(s => s.charge)) || [];
          const max = Math.max(0, ...segs.map(s => chMax(u, s)));
          const need = Math.min(...segs.map(s => s.charge.need).concat(max || 99));
          const b = a.charge || 0;
          a.charge = max ? Math.min(max, b + e.n) : b + e.n;
          done.push(`【${a.name}】充能 ${b}→${a.charge}${max ? '/' + max : ''}`);
          if (b < need && a.charge >= need && a.fx.morph) { done.push(...morphCards(g, grp, a, a.fx.morph.from, a.fx.morph.to)); }
          else if (b < need && a.charge >= need) { done.push(`【${a.name}】充能已满，可以使用`); fx(g, { type: 'ability', unit: u.ref, name: a.name + ' 充能满' }, [grp.id]); }
          break;
        }
        case 'multi': done.push(...runFx(g, grp, u, a, e.list, o)); break;
        case 'status': {
          let tu = u;
          if (e.who !== 'self') { tu = o.target ? U(g, o.target) : null; if (!tu || tu.dead) { done.push(`（目标获得${e.n}层[${e.name}]：没选目标，请GM处理）`); break; } }
          const n = e.scale === 'dmg' ? Math.max(0, Math.floor(u.dmg)) : e.n;
          const got = n > 0 ? addStatus(g, tu, e.name, n, grp.id) : 0;
          done.push(`${tu === u ? '' : unitLabel(g, tu)}获得${got}层[${e.name}]`);
          if (tu !== u) log(g, `${unitLabel(g, tu)} 获得${got}层[${e.name}]（${stText(tu)}）`, [groupOfRef(g, tu.ref).id]);
          break;
        }
        case 'cards': {
          const ids = [];
          for (let i = 0; i < e.n; i++) { const c = e.random ? pickR(g, e.colors) : e.colors[0]; ids.push(mkCard(g, { kind: 'base', gen: true, color: c, name: (COLOR_NAME[c] || c) + (e.temp ? '·临时' : '·衍生'), temp: !!e.temp, erase: !!e.erase })); }
          u.hand.push(...ids); fx(g, { type: 'draw', unit: u.ref, cards: ids }, [grp.id]);
          done.push(`${ids.map(id => g.cards[id].name).join('、')}加入手牌`); break;
        }
        case 'token': {
          const t = tokenDef(a, e.name); if (!t) { done.push(`（找不到衍生牌【${e.name}】）`); break; }
          const vis = t.variants.length ? shuffle(g, t.variants.map((_, i) => i)) : [];
          const mk = i => mkToken(g, a, t, t.variants.length ? vis[i % vis.length] : null);
          if (e.to === 'hand') { const ids = []; for (let i = 0; i < e.n; i++) ids.push(mk(i)); u.hand.push(...ids); fx(g, { type: 'draw', unit: u.ref, cards: ids }, [grp.id]); done.push(`${ids.map(id => '【' + g.cards[id].name + '】').join('')}加入手牌`); }
          else if (e.to === 'deck') { for (let i = 0; i < e.n; i++) u.deck.push(mk(i)); shuffle(g, u.deck); done.push(`【${t.name}】洗入牌堆`); }
          else {
            const base = shuffle(g, u.deck.map((id, i) => i).filter(i => g.cards[u.deck[i]].kind === 'base'));
            const names = [];
            for (let i = 0; i < e.n; i++) {
              const nid = mk(i);
              if (i < base.length) { const old = u.deck[base[i]]; delete g.cards[old]; u.deck[base[i]] = nid; } else u.deck.push(nid);
              names.push(g.cards[nid].name);
            }
            done.push(`${names.join('、')} 替换了牌堆里的${e.n}张牌`);
          }
          break;
        }
        case 'search': {
          const i = u.deck.findIndex(id => ['ability', 'token'].includes(g.cards[id].kind));
          if (i >= 0) { const id = u.deck.splice(i, 1)[0]; u.hand.push(id); fx(g, { type: 'draw', unit: u.ref, cards: [id] }, [grp.id]); done.push(`检索到【${g.cards[id].name}】`); }
          else { const n = draw(g, u, 1); done.push(`牌堆没有特殊牌，改为摸${n}张`); }
          break;
        }
        case 'reshuffle': u.deck = shuffle(g, u.deck.concat(u.discard.splice(0))); done.push('重洗了牌堆'); break;
        default: break; // attack 另行处理
      }
    }
    return done;
  }
  // 一个句子（part）的效果；只自动跑“确定”的（句子里没有交给GM的条件）
  function runPart(g, grp, u, a, p, o) {
    const list = p.fx.filter(e => e.k !== 'attack' && (e.k !== 'stat' || p.trig));
    const done = list.length ? runFx(g, grp, u, a, list, o) : [];
    if (done.length) log(g, `${unitLabel(g, u)}【${a.name}】${p.trigLabel ? '（' + p.trigLabel + '）' : ''}：${done.join('，')}`, [grp.id]);
    if (p.gm.length) log(g, `GM请结算：${grp.name}【${a.name}】${p.gm.join('；')}`, 'gm');
    return done;
  }
  // 事件触发的被动（每当你成功响应一次攻击，本技能充能+1 …）。
  // 句子里全是认得的效果就直接结算；有交给GM的部分就在这个时点提醒GM。
  function emit(g, u, evt, o) {
    if (!u || u.dead) return;
    const grp = grpOfUnit(g, u);
    for (const a of u.abilities) {
      if (!a.fx || a.cdLeft > 0 || isOff(a)) continue;
      for (const s of a.fx.segs) for (const p of s.parts) {
        if (a.cdLeft > 0) break;
        if (p.evt !== evt && !(evt === 'useCard' && p.evt && p.evt.startsWith('use:') && o && String(o.card || '').includes(p.evt.slice(4)))) continue;
        const list = p.fx.filter(e => e.k !== 'attack');
        if (p.gm.length) { log(g, `GM请结算：${grp.name}【${a.name}】${p.when}：${p.gm.join('；')}${list.length ? `（可自动：${list.map(AN.fxText).join('，')}）` : ''}`, 'gm'); continue; }
        const done = runFx(g, grp, u, a, list, o || {});
        if (done.length && s.cd) a.cdLeft = s.cd;
        if (done.length) log(g, `${unitLabel(g, u)}【${a.name}】（${p.when}）：${done.join('，')}`, [grp.id]);
      }
    }
  }
  // 形态切换牌：把这项能力产生的 from 牌原地换成 to 牌（手牌/牌堆/弃牌堆都换）
  function morphCards(g, grp, a, from, to) {
    const t = tokenDef(a, to); if (!t) return [];
    let n = 0;
    for (const k of ['s', 'u']) { const uu = grp.units[k]; for (const id of [...uu.hand, ...uu.deck, ...uu.discard]) {
      const c = g.cards[id]; if (!c || c.abilityId !== a.id || c.name !== from) continue;
      const nid = mkToken(g, a, t, null); const nc = g.cards[nid]; delete g.cards[nid];
      g.cards[id] = Object.assign(nc, { id }); n++;
    } }
    return n ? [`【${from}】变为【${to}】`] : [];
  }
  // 用掉一张牌之后：按牌名触发的被动、形态牌变回
  function applyHappyCard(g, grp, u) {
    u.mp = Math.min(u.mpMax, u.mp + 1);
    grp.ap++;
    log(g, '【哈皮！】回复1点MP，当前回合行动点+1', [grp.id]);
  }
  function cardUsed(g, grp, u, id) {
    const c = g.cards[id]; if (!c) return;
    if (isSpecial(c)) emit(g, u, 'useSpecial');
    const wall = u.abilities.find(a => a.name === '誓之所祈乃三重高墙' && !isOff(a));
    if (wall?.cdLeft > 0 && !(u.statuses?.['伤害免疫']?.n > 0)) wall.cdLeft--;
    if (c.name === '哈皮！') applyHappyCard(g, grp, u);
    emit(g, u, 'useCard', { card: c.name });
    const a = abilityOfCard(g, c);
    if (a && a.fx && a.fx.morph && c.name === a.fx.morph.to) {
      const back = morphCards(g, grp, a, a.fx.morph.to, a.fx.morph.from);
      if (a.fx.morph.reset) a.charge = 0;
      log(g, `【${a.name}】${back.join('') || ''}${a.fx.morph.reset ? '，充能清零' : ''}`, [grp.id]);
    }
  }
  // 到期的临时数值（直至该次战斗阶段结束 / 回合结束）
  // 备战环节开始；twicePrep（【洗礼圣事】）：质数回合里，这时生效的其他技能再生效一次
  function firePrepare(g, grp, u) {
    const l = SC ? u.abilities.filter(a => { const d = scriptOf(a); return a.type === 'skill' && d && d.prepare && !(d.cd && a.cdLeft > 0); }) : [];
    fireScript(g, u, 'prepare', null); if (!SC || u.dead || !flag(u, 'twicePrep') || !primeFor(g, u)) return;
    const z = u.abilities.find(a => (scriptOf(a) || {}).twicePrep);
    for (const a of l) if (a !== z && !u.dead && u.abilities.includes(a) && !isOff(a)) runHook(g, u, a, 'prepare', null, {}, scriptOf(a).prepare, true);
    for (const a of u.abilities) if (a !== z && a.type === 'skill' && a.fx && !scriptOf(a) && !(a.cdLeft > 0) && !isOff(a)) for (const s of a.fx.segs) for (const p of s.parts) if (p.trig === 'preparation' && !p.when) runPart(g, grp, u, a, p, {});
  }
  function revertTmp(g, u, until) {
    if (!u.tmpStats || !u.tmpStats.length) return;
    const grp = grpOfUnit(g, u);
    const keep = [];
    for (const t of u.tmpStats) {
      if ((t.until !== until && !(until === 'roundEnd')) || t.upto >= g.round) { keep.push(t); continue; } // upto：持续到第几回合结束
      applyStat(g, grp, u, t.stat, -t.n);
      log(g, `${unitLabel(g, u)}【${t.src}】的${STAT_CN[t.stat]}+${t.n}到期`, [grp.id]);
    }
    u.tmpStats = keep;
  }
  // 时机触发：gain/roundStart/battleStart/preparation
  // ---------- 技能脚本 ----------
  // 脚本写在 SGScripts 里（纯函数，不进存档）；计数放在 a.sv，本回合 / 本战斗轮的受伤记录放在 u.trk / u.trkT，都是纯数据。
  const rawScript = a => { const id = SC && a && a.fx && a.fx.script; if (!id) return null; const d = SC.get(id); if (d || !AN || !a.fx.composed) return d; AN.analyze(a.name, a.body || ''); return SC.get(id); }; // 拼出来的脚本不存在存档里，读档后按正文重新拼一次
  const scriptOf = a => (isOff(a) ? null : rawScript(a)); // 失效中的能力当作没有脚本
  // ---------- 能力失效 ----------
  // a.off = [{until, r, b, …}]，有一条就是失效中：常驻数值收回，被动、触发和它的牌的效果都不生效，也不能使用；全部到期后恢复。
  // 已经结算完的效果（到回合结束的增伤、给出去的层数……）不受影响。u.offSt = 这个角色的增伤 / 减伤失效
  function isOff(a) { return !!(a && a.off && a.off.length); }
  const onAbs = u => (u.abilities || []).filter(a => !isOff(a));
  const OFF_TXT = { round: '到本回合结束', nextRound: '到下回合结束', battle: '到战斗阶段结束', phase: '到本阶段结束', turn: '到本轮结束', nextTurn: '到下一轮结束', strike: '到这次攻击结算完', game: '不会恢复', aura: '条件满足期间' };
  const PH = p => ({ encounter: 'action', answer: 'action' }[p] || p);
  // 写明“不会失效”的
  const offProof = (g, u, a, src) => onAbs(u).some(y => { const d = rawScript(y); return d && d.noOff && d.noOff(a, y, src, u); });
  function offEntry(g, t, until, ab) {
    const y = grpOfUnit(g, t), b = g.battles.find(z => z.id === y.battle && !z.over) || null, e = { until, r: g.round + (until === 'nextRound' ? 1 : 0), ab };
    if (until === 'phase') { if (g.phase === 'battle') e.until = 'battle'; else e.p = PH(g.phase); }
    if ((until === 'turn' || until === 'nextTurn' || until === 'strike') && !b) e.until = 'round';
    if (b) { e.b = b.id; if (until === 'turn' || until === 'nextTurn') { e.t = b.round + (until === 'turn' ? 0 : 1); e.until = 'turn'; } }
    return e;
  }
  function offOver(g, e) {
    if (e.until === 'game' || e.until === 'aura') return false;
    if (g.round > e.r) return true;
    const b = e.b && g.battles.find(x => x.id === e.b);
    if (e.until === 'battle') return e.b ? !b || b.over : g.phase === 'end';
    if (e.until === 'turn') return !b || b.over || b.round > e.t;
    if (e.until === 'phase') return PH(g.phase) !== e.p;
    if (e.until === 'strike') return !b || b.over || (!b.pending && !(b.queue || []).some(q => q.ab === e.ab));
    return false;
  }
  function offOn(g, u, a, e, src, force) {
    if (!a || u.dead || (!force && offProof(g, u, a, src))) return false;
    const was = isOff(a), grp = grpOfUnit(g, u), d = rawScript(a);
    if (!was && d && d.muted) runHook(g, u, a, 'muted', null, {}, d.muted, true);
    (a.off ||= []).push(e); if (was) return true;
    const mate = grp.units[u.role === 'servant' ? 'u' : 's']; a.held = [a.statApplied || [], a.mateApplied || []]; a.statApplied = []; a.mateApplied = [];
    a.held[0].forEach(z => applyStat(g, grp, u, z.stat, -z.n)); a.held[1].forEach(z => applyStat(g, grp, mate, z.stat, -z.n));
    return true;
  }
  function offDrop(g, u, a, f) {
    if (!isOff(a)) return; a.off = a.off.filter(e => !f(e)); if (a.off.length) return; delete a.off;
    const grp = grpOfUnit(g, u), mate = grp.units[u.role === 'servant' ? 'u' : 's'], [l, m] = a.held || [[], []], d = rawScript(a); delete a.held;
    l.forEach(z => applyStat(g, grp, u, z.stat, z.n)); m.forEach(z => applyStat(g, grp, mate, z.stat, z.n));
    a.statApplied = l.concat(a.statApplied || []); a.mateApplied = m.concat(a.mateApplied || []);
    if (d && d.unmuted) runHook(g, u, a, 'unmuted', null, {}, d.unmuted, true);
    if (!u.dead && g.phase !== 'over') log(g, `${unitLabel(g, u)}【${a.name}】不再失效`, [grp.id]);
  }
  function muteList(g, a, t, list, until, notes) {
    if (!t || t.dead) return [];
    const own = [], e = offEntry(g, t, until, a.id), l = [...new Set(list)].filter(y => t.abilities.includes(y) && offOn(g, t, y, Object.assign({}, e), a)), tid = t.ref.split(':')[0];
    if (!l.length) { if (list.length) notes.push(`${unitLabel(g, t)}的能力没有失效`); return own; }
    notes.push(`使${unitLabel(g, t)}的${l.length}项能力失效（${OFF_TXT[e.until]}）`);
    log(g, `${unitLabel(g, t)} 失效的能力：${l.map(y => `【${y.name}】`).join('')}（${OFF_TXT[e.until]}）`, [tid]);
    return l;
  }
  // 到期的恢复；“只要……就失效”这类持续效果按现在的局面重新算
  function offSync(g) {
    for (const y of aliveGroups(g)) for (const k of ['s', 'u']) for (const z of new Set((y.units[k].tmpStats || []).map(t => t.until))) if (/^ph:/.test(z) && z !== 'ph:' + PH(g.phase)) revertTmp(g, y.units[k], z); // “直至本阶段结束”
    if (!SC || g.phase === 'lobby' || g.phase === 'over') return;
    const all = g.groups.flatMap(y => [y.units.s, y.units.u]), want = new Map(), st = new Map();
    for (const b of g.battles) if (b.keyBan && (b.over || (!b.pending && !attackQueued(b, b.keyBan)))) delete b.keyBan;
    for (const u of all) {
      if (u.offSt) { u.offSt = u.offSt.filter(e => !offOver(g, e)); if (!u.offSt.length) delete u.offSt; }
      for (const a of u.abilities) if (a.off) offDrop(g, u, a, e => offOver(g, e));
    }
    const realms = new Set(all.flatMap(u => u.abilities.filter(a => a.name === '崩坏境界').map(a => a.id)));
    for (const u of all) if (!u.dead) for (const a of u.abilities) {
      // 互相覆盖的崩坏境界同时生效，其他来源的失效仍会关闭光环。
      if (isOff(a) && !(a.name === '崩坏境界' && a.off.every(e => e.until === 'aura' && realms.has(e.ab)))) continue;
      const d = rawScript(a); if (!d || (!d.mutes && !d.statOff)) continue; const c = scriptCtx(g, u, a, 'mutes', null, {});
      if (d.mutes) for (const [t, l] of d.mutes(c) || []) if (t && !t.dead) for (const y of l) { if (!want.has(y)) want.set(y, []); want.get(y).push(a); }
      if (d.statOff) for (const [t, k] of d.statOff(c) || []) st.set(t, Object.assign(st.get(t) || {}, { [k]: 1 }));
    }
    for (const u of all) {
      if (st.has(u)) u.offAura = st.get(u); else delete u.offAura;
      for (const a of u.abilities.slice()) {
        const w = want.get(a) || []; if (a.off) offDrop(g, u, a, e => e.until === 'aura' && !w.some(z => z.id === e.ab));
        for (const z of w) if (!(a.off || []).some(e => e.until === 'aura' && e.ab === z.id) && offOn(g, u, a, { until: 'aura', ab: z.id }, z)) log(g, `${unitLabel(g, u)}【${a.name}】失效（${OFF_TXT.aura}）`, [u.ref.split(':')[0]]);
      }
    }
  }
  const stOff = (u, k) => !!u && ((u.offSt || []).some(e => e.k === k) || !!(u.offAura && u.offAura[k])); // 增伤 / 减伤失效
  const purple = g => !!g.purple && g.purple === g.round + PH(g.phase);
  const forcedWar = (g, grp) => g.battles.some(b => !b.over && b.groups.includes(grp.id) && (b.forcedIds ? b.forcedIds.includes(grp.id) : b.forced));
  const keyCan = (g, grp, n) => g.noKeyAll !== g.round && !(grp.noKeyT && liveBattle(g, grp) && grp.noKeyT === turnKey(g, liveBattle(g, grp))) && grp.units.u.keys - (grp.keyHold === g.round || forcedWar(g, grp) ? 1 : 0) >= n; // 还能消耗几枚秘钥
  const keyBanned = (g, grp) => purple(g) || !keyCan(g, grp, Math.min(1, grp.units.u.keys)) || banned(g, grp, 'key') || gflag(grp, 'noKey') || grp.noKeyR === g.round || (grp.keyLock === g.round && grp.units.u.keys <= 1) || g.battles.some(b => !b.over && b.keyBan && b.groups.includes(grp.id));
  const fieldB = b => (b && !b.field ? b : null);
  const noLeave = (g, grp) => g.battles.some(b => !b.over && b.lockedIds?.includes(grp.id)) || gflag(grp, 'noLeave') || !!(grp.pinB && g.battles.some(z => z.id === grp.battle && !z.over && grp.pinB.b === z.id && z.round <= grp.pinB.n));
  const inUbw = (g, loc) => !!g.ubw && g.ubw.r === g.round && g.ubw.loc === loc; // 【无限剑制】：从者受到的伤害不能被减少，令咒撤离只对御主自己生效
  const flag = (u, k) => !!SC && !!u && !u.dead && u.abilities.some(a => { const v = scriptOf(a) && scriptOf(a)[k]; return v && v.when ? v.when(CUR_G, u, a) : v; }); // 能力写明的限制，如 noFlee
  const gflag = (grp, k) => flag(grp.units.s, k) || flag(grp.units.u, k);
  const chMax = (u, s) => (s.charge.max || s.charge.need) * (flag(u, 'charge2') ? 2 : 1); // 充能上限
  const vuln = (g, t) => (t.vuln && t.vuln.r === g.round ? (flag(t, 'noMore') ? Math.min(0, t.vuln.n) : t.vuln.n) : 0); // 本回合受到的伤害+n
  const shCount = grp => grp.strongholds.length - (grp.shTemp || []).length - (grp.shFree || []).length; // 占据上限的据点数
  // 一组在某地点的据点：all 几处（同一地点可以建不止一处）· temp 临时的 · keep 不能拆的 · cap 占上限的 · out 能拆的
  const times = (l, x) => (l || []).reduce((n, y) => n + (y === x ? 1 : 0), 0);
  const without = (l, x, n = Infinity) => l.filter(y => y !== x || n-- <= 0);
  const shAt = (o, loc) => { const all = times(o.strongholds, loc), keep = Math.min(all, times(o.shKeep, loc)), temp = times(o.shTemp, loc); return { all, keep, temp, cap: Math.max(0, all - temp - Math.max(keep, times(o.shFree, loc))), out: all - keep }; };
  const shName = (o, loc) => o.name + (times(o.strongholds, loc) > 1 ? `×${times(o.strongholds, loc)}` : ''), shSeen = (o, loc) => { const n = times(o.strongholds, loc); return Object.assign({ id: o.id, name: o.name }, n > 1 ? { n } : {}); };
  const metNow = (g, grp) => grp.metR === g.round;
  const fireGrp = (g, grp, hook, x) => { if (SC) for (const k of ['s', 'u']) if (g.phase !== 'over') fireScript(g, grp.units[k], hook, null, x); };
  const fireGrpIn = (g, grp, hook, b, x) => { for (const k of ['s', 'u']) if (g.phase !== 'over') fireScript(g, grp.units[k], hook, b, x); };
  // 在场的组：正在打的那场里的所有组；不在战斗里就是同一地点的组
  const onSite = (g, grp, b) => (b && b.groups && b.groups.includes(grp.id) ? b.groups.slice() : [...new Set([grp.id].concat(aliveGroups(g).filter(o => o.loc === grp.loc).map(o => o.id)))]);
  // 整组换了地点之后：记下本回合移动过几次，触发“移动后”的能力。逃离和战术撤离不算移动次数
  function noteMove(g, grp, from, how) {
    emitEvent(g, 'MOVE', { group: grp.id, from, to: grp.loc, how }, [grp.id]);
    const mv = grp.mv && grp.mv.r === g.round ? grp.mv : (grp.mv = { r: g.round, n: 0 });
    if (how !== 'flee' && how !== 'retreat') mv.n++;
    mv.step = g.step; (g.leaves ||= []).push({ id: grp.id, from, how });
    if (g.phase === 'action' && g.actEnd === g.round) (g.late ||= []).push(grp.id); // 行动阶段结束时才移动的：补一次遭遇判定
    offSync(g);
    fireGrp(g, grp, 'moved', { from, to: grp.loc, how }); for (const k of ['s', 'u']) if (g.phase !== 'over' && flag(grp.units[k], 'twoStep')) fireScript(g, grp.units[k], 'moved', null, { from, to: grp.loc, how, again: true }); if (SC) fireAll(g, 'anyMoved', { y: grp, from, to: grp.loc, how });
  }
  // 有组离开了一个地点：告诉还留在那里的组（left，c.goer = 离开的组）
  function flushLeaves(g) {
    const l = g.leaves; if (!l) return; delete g.leaves; if (!SC || g.phase === 'over') return;
    for (const m of new Set(l.map(z => z.id))) { const y = G(g, m), goers = y && y.alive ? l.filter(z => z.id !== m && z.from === y.loc && G(g, z.id).alive && G(g, z.id).loc !== y.loc) : []; if (goers.length && l.some(z => z.id === m && z.from !== y.loc)) fireGrp(g, y, 'crossed', { goers: goers.map(z => G(g, z.id)) }); } // 进入一个地点的同时有别人离开
    for (const z of l) {
      const goer = G(g, z.id); if (!goer || !goer.alive || goer.loc === z.from) continue;
      for (const o of aliveGroups(g)) if (o !== goer && o.loc === z.from && !l.some(y => y.id === o.id)) fireGrp(g, o, 'left', { goer, how: z.how });
    }
  }
  // 战斗轮结束的时点整组离开战斗
  // 看到某组往哪走了：记在看到的组身上，回到地图还能查
  function trail(g, gids, grp, from, to, how) { for (const id of gids) if (id !== grp.id && G(g, id)) (G(g, id).trail ||= []).push({ r: g.round, id: grp.id, name: grp.name, from, to, how }); }
  // 战斗打到一半离开。其他组能得知方向；气息遮断、写明不告知去向的（quiet）除外
  function leaveBattle(g, grp, b, to, quiet, how) {
    const rest = b.groups.filter(id => id !== grp.id), shy = quiet || gflag(grp, 'hide');
    log(g, `${grp.name} 战术撤离${shy ? '了' : `，往 ${to} 方向`}`, rest); if (!shy) trail(g, rest, grp, grp.loc, to, '撤离');
    (b.leavers ||= []).push(Object.assign({ id: grp.id, name: grp.name, how: how || '使用能力撤离战场', round: b.round }, shy ? {} : { to }));
    b.order = b.order.filter(id => id !== grp.id); b.groups = b.groups.filter(id => id !== grp.id); b.cur = Math.max(0, Math.min(b.cur, b.order.length - 1));
    const from = grp.loc; grp.engaged = false; grp.battle = null; grp.absorb = 0; grp.loc = to; akashaSync(g);
    fx(g, { type: 'move', group: grp.id, from, to }, [grp.id]); log(g, `战术撤离：${from} → ${to}`, [grp.id]); noteMove(g, grp, from, 'retreat');
  }
  // 拆掉别组在某地点的据点（owners：只拆这些组的）。返回拆掉的 [组, 几处]
  function razeAt(g, grp, loc, owners) {
    const hit = aliveGroups(g).filter(o => o !== grp && shAt(o, loc).out > 0 && (!owners || owners.includes(o.id))).map(o => [o, dropSh(o, loc)]);
    hit.forEach(([o, n]) => { if (!o.strongholds.includes(loc)) delete grp.known[o.id + '@' + loc]; log(g, `你在 ${loc} 的${n > 1 ? `${n}处` : ''}据点被拆除了`, [o.id]); });
    hit.forEach(([o, n]) => razed(g, o, loc, n, grp));
    if (hit.length) fireGrp(g, grp, 'razes', { loc, n: shSum(hit), owners: hit.map(z => z[0]) });
    return hit;
  }
  const shSum = hit => hit.reduce((n, z) => n + z[1], 0);
  // 据点没了：每处触发一次（remain = 这个地点还剩几处；by = 谁拆的，自己拆的是 null）
  function razed(g, o, loc, n, by) { for (let i = 0; i < n; i++) fireGrp(g, o, 'razed', { loc, by, remain: times(o.strongholds, loc) }); }
  const scoutOut = (g, y) => y.scoutR === g.round && (y.scoutN || 1) >= (gflag(y, 'scout2') ? 2 : 1), scoutAdd = (g, y) => { y.scoutN = y.scoutR === g.round ? (y.scoutN || 1) + 1 : 1; y.scoutR = g.round; }; // 【巨目】每回合允许几次侦查
  const shM = grp => (grp.shMax == null ? 2 : Math.max(0, grp.shMax));
  const shCap = grp => (gflag(grp, 'sh2') ? Math.min(2, shM(grp)) : shM(grp)); // 据点上限；sh2：至多两处
  // 去掉某地点的据点，返回去掉了几处。one：只去掉一处（'temp' 临时的 / 'cap' 占上限的），不写就是这个地点能拆的全部
  function dropSh(o, loc, one) {
    const z = shAt(o, loc), n = one ? Math.min(1, z[one]) : z.out; if (!n) return 0;
    o.strongholds = without(o.strongholds, loc, n);
    if (o.shTemp && one !== 'cap') o.shTemp = without(o.shTemp, loc, one ? 1 : undefined);
    if (o.shFree && !one) o.shFree = without(o.shFree, loc, Math.max(0, times(o.shFree, loc) - z.keep));
    return n;
  }
  // 还有人没选完：整局先停在这里，选完由 askFlow 接着走
  function holdG(g, what) { if (g.phase === 'over') return true; if (!(g.asks || []).length && !fieldStrikes(g).some(s => s.pending) && !g.fieldQueue?.length) return false; g.wait = what; return true; }
  // 使用这一段能力要几个行动点
  // 消耗里的X：costAt(消耗, X) 算出这次实际要付多少（牌类：cards 总数，其中 colored 张有色、same 张同色、colorCards 指定颜色）
  const COST_F = ['mp', 'hp', 'extraMp', 'hpMax', 'ap', 'act', 'keys', 'cards', 'colored', 'same'];
  const hasX1 = p => !!(p && p.x && Object.keys(p.x).length);
  const hasX = cost => !!cost && (cost.alts ? cost.alts.some(hasX1) : cost.stages ? [cost].concat(cost.stages).some(hasX1) : hasX1(cost));
  // 分段解放：解放到第几段（1起，没选=1）；二选一：选第几项（0起）
  const lvMax = cost => (cost && cost.stages ? cost.stages.length + 1 : 1);
  const lvOf = (cost, o) => (cost && cost.stages ? Math.max(1, Math.min(lvMax(cost), Math.floor(+(o && o.stage)) || 1)) : 1);
  // 这次实际要付的消耗：分段解放把第1段到所选段的消耗加起来，二选一取选中的那项；普通消耗原样返回
  function costLv(cost, o) {
    if (!cost || !(cost.stages || cost.alts)) return cost;
    if (cost.alts) return cost.alts[Math.max(0, Math.min(cost.alts.length - 1, Math.floor(+(o && o.alt)) || 0))];
    const out = { text: cost.text }, add = (m, k, n) => { m[k] = (m[k] || 0) + n; };
    for (const p of [cost].concat(cost.stages.slice(0, lvOf(cost, o) - 1))) {
      for (const f of COST_F) if (p[f] != null) { if (typeof p[f] === 'number') out[f] = (typeof out[f] === 'number' ? out[f] : 0) + p[f]; else if (out[f] == null) out[f] = 'X'; }
      for (const [f, k] of Object.entries(p.x || {})) { out.x = out.x || {}; if (f === 'colorCards') { out.x.colorCards = out.x.colorCards || {}; for (const [cc, n] of Object.entries(k)) add(out.x.colorCards, cc, n); } else add(out.x, f, k); }
      for (const [cc, n] of Object.entries(p.colorCards || {})) add(out.colorCards = out.colorCards || {}, cc, n);
      if (p.other) out.other = (out.other || []).concat(p.other);
    }
    return out;
  }
  function costAt(cost, X, lv) {
    cost = costLv(cost, lv); const o = {}; if (!cost) return o; const x = cost.x || {};
    for (const f of COST_F) { const v = (typeof cost[f] === 'number' ? cost[f] : 0) + (x[f] || 0) * (+X || 0); if (v) o[f] = v; }
    const cc = Object.assign({}, cost.colorCards || {}); for (const [k, n] of Object.entries(x.colorCards || {})) cc[k] = (cc[k] || 0) + n * (+X || 0);
    for (const k of Object.keys(cc)) if (!cc[k]) delete cc[k]; if (Object.keys(cc).length) o.colorCards = cc;
    return o;
  }
  // 牌的颜色里有没有 k：万色算红蓝绿任意一种，双色算两种
  const colHas = (color, k) => colorSet(color).includes(k) || (color === 'rainbow' && ['r', 'g', 'b'].includes(k));
  // 一组颜色的共同颜色（万色可以当任意红蓝绿）；没有共同颜色返回 null
  const sameCol = cols => { if (!cols.length) return null; const k = ['r', 'g', 'b', 'black', 'white', 'none'].find(z => cols.every(y => colHas(y, z))); return k || (cols.every(y => y === 'rainbow') ? 'rainbow' : null); };
  // 这次使用的X：脚本自己定（def.x），否则用玩家填的 o.x，没填就从付的MP/牌/HP里倒推
  function xOf(g, u, ab, seg, o, b) {
    const def = scriptOf(ab), cost = seg && costLv(seg.cost, o);
    if (def && def.x) return def.x(scriptCtx(g, u, ab, 'x', b, {}));
    if (!hasX(cost)) return null;
    if (o.x != null && o.x !== '') return +o.x;
    const got = { mp: +o.mp || 0, hp: +o.hp || 0, extraMp: +o.extraMp || 0, cards: (o.cards || []).length + (o.stylePay ? +o.stylePay.n || 0 : 0), act: +o.actions || 0, keys: +o.keys || 0 };
    for (const f of ['mp', 'cards', 'hp', 'extraMp', 'act', 'keys']) { const k = cost.x[f]; if (k) return (got[f] - (typeof cost[f] === 'number' ? cost[f] : 0)) / k; }
    return 1;
  }
  const xRange = (g, u, ab, b) => { const def = scriptOf(ab) || {}, c = () => scriptCtx(g, u, ab, 'x', b, {}); return [typeof def.xMin === 'function' ? def.xMin(c()) : def.xMin != null ? def.xMin : 1, def.xMax == null ? 99 : typeof def.xMax === 'function' ? def.xMax(c()) : def.xMax]; };
  function checkCosts(o) {
    for (const v of [o.mp, o.mpCost, o.mpc, o.xtraMp, o.extraMp, o.mateMp, o.mateX, o.ap, o.act, o.actions, o.extraActions, o.hp, o.hpMax, o.keys, o.stylePay?.n]) {
      if (v != null && (!Number.isSafeInteger(+v) || +v < 0)) throw new Error('消耗必须为非负整数');
    }
    if (o.cards != null && (!Array.isArray(o.cards) || new Set(o.cards).size !== o.cards.length)) throw new Error('不能重复使用同一张牌');
  }
  function abilitySegment(ab, o) {
    const i = +(o.seg ?? 0), segs = ab.fx?.segs;
    if (!Number.isInteger(i) || i < 0 || i >= (segs?.length || 1)) throw new Error('没有这个能力段落');
    return segs?.[i];
  }
  function stylePayment(grp, u, o) {
    if (!o.stylePay || !+o.stylePay.n) return [];
    const us = grp.units.u, n = +o.stylePay.n;
    if (u.role !== 'servant') throw new Error('战术风格只能替幻身支付');
    if (us.dead) throw new Error('篡者已退场');
    if (us.styleUsed) throw new Error('篡者本回合已经用过战术风格');
    if (n > (us.styleOne ? 1 : 2)) throw new Error('战术风格代付牌数超限');
    if (us.style === 'rainbow') {
      const cols = o.stylePay.colors || [];
      if (cols.length !== n || !cols.every(c => ['r', 'g', 'b'].includes(c))) throw new Error('万色风格要为每张代付的牌选颜色');
      return cols;
    }
    if (!['r', 'g', 'b'].includes(us.style)) throw new Error('这个篡者没有可用的战术风格颜色');
    return Array(n).fill(us.style);
  }
  function checkMaster(g, u, target, def) {
    if (u.role !== 'servant' || target?.role !== 'usurper' || def?.pick === 'foeU' || def?.canHitU) return;
    const tg = grpOfUnit(g, target);
    if (tg !== grpOfUnit(g, u) && !tg.units.s.dead) throw new Error('敌方幻身存活时不能指定其御主');
  }
  // 先按所选段落核对原始消耗，再结算减免和额外费用。
  // 【多面能手】的牌用于消耗时，可以额外视为消耗了一张指定颜色的牌：先按原数核对，不够再算上
  function checkPay(g, u, ab, seg, o, X, styleCols) {
    // extraPay 也可以写成 { mp, col }：多付MP才算多一张、只能当这些颜色
    delete o.mpc; // 附加消耗只按选中的牌计算
    const l = (o.cards || []).map(id => { const y = g.cards[id] && abilityOfCard(g, g.cards[id]), z = y && (scriptOf(y) || {}).extraPay; return z ? { mp: z.mp || 0, col: z.col || 'rainbow' } : null; }).filter(Boolean).sort((x, y) => x.mp - y.mp), n = l.length; let err;
    const mc = (o.cards || []).filter(id => (g.cards[id] || {}).mpCol), cz = seg && costLv(seg.cost, o), wantC = !!cz && !!(cz.colored || cz.same || cz.colorCards || (cz.x && cz.x.colorCards));
    if (mc.length && wantC) { const m = grpOfUnit(g, u).units.u; if (mpAll(g, u) + (m !== u && (o.payer === 'u' || +o.mateMp > 0) ? mpAll(g, m) : 0) < (+o.mp || 0) + mc.length) throw new Error(`【${g.cards[mc[0]].name}】当有色牌消耗要多付1MP，MP不够`); o.mpc = mc.length; }
    for (let k = 0; k <= n; k++) try { const r = checkPay1(g, u, ab, seg, o, X, (styleCols || []).concat(l.slice(0, k).map(z => z.col))); o.xtra = Math.max(k, Math.min(n, (r.cards || 0) - (o.cards || []).length - (styleCols || []).length)); o.xtraMp = l.slice(0, o.xtra).reduce((s, z) => s + z.mp, 0); return r; } catch (e) { err ||= e; }
    throw err;
  }
  function checkPay1(g, u, ab, seg, o, X, styleCols) {
    const cost = seg && costLv(seg.cost, o); if (!cost) return {};
    const need = costAt(cost, X), x = cost.x || {}, own = flag(u, 'payRed') ? (o.cards || []).filter(id => u.discard.includes(id) || u.hand.includes(id)).length : 0, cols = (o.cards || []).map(id => g.cards[id] && (g.cards[id].dp ? 'rainbow' : g.cards[id].color)).concat(styleCols || []);
    const def = scriptOf(ab) || {}, strict = !!(seg.cost.stages || seg.cost.alts);
    if (def.free || def.noCost || def.selfPay || seg.noCost || cost.free || cost.noCost || cost.selfPay) return need;
    const say = what => { throw new Error(`【${ab.name}】${seg.cost.stages ? lvOf(seg.cost, o) + '段解放' : ''}${X != null ? `X为${X}时` : ''}要消耗${what}`); };
    for (const [f, t] of [['mp', 'MP'], ['hp', 'HP'], ['extraMp', '额外MP']]) if ((cost[f] != null || x[f] || strict) && (+o[f] || 0) !== (need[f] || 0)) say(`${need[f] || 0}${t}`);
    if ((cost.cards != null || x.cards || cost.colored || cost.same || strict) && cols.length !== (need.cards || 0)) say(`${need.cards || 0}张牌`);
    if (need.colored && cols.filter(y => y && y !== 'none' && y !== 'unknown').length < need.colored) say(`${need.colored}张有色牌（无色牌不算）`);
    if (need.same && !['r', 'g', 'b', 'black', 'white', 'none'].some(k => cols.filter(y => colHas(y, k)).length >= need.same)) say(`${need.same}张同色牌`);
    for (const [k, n] of Object.entries(need.colorCards || {})) if (cols.filter((y, i) => colHas(y, k) || (k === 'r' && i < own)).length < n) say(`${n}张${COLOR_NAME[k]}牌`);
    if (need.keys && (+o.keys || 0) < need.keys) say(`${need.keys}令咒`);
    return need;
  }
  // 付费前：算X、查范围、令咒和HP上限没填就照原文填上、核对消耗；返回X（没有X是 null）
  function prePay(g, u, ab, seg, o, b, styleCols) {
    const grp = grpOfUnit(g, u);
    if (o.cards?.length && g.round <= grp.noCardsUntil) throw new Error('逃离后的限制期间不能使用卡牌');
    if (o.keys && !keyCan(g, grp, +o.keys)) throw new Error('秘钥不足或不能消耗最后一枚秘钥');
    if (!seg?.cost) return null;
    const sc0 = seg.cost, def = scriptOf(ab) || {}, has = v => v != null && v !== '';
    if (sc0.stages && has(o.stage) && !(Number.isInteger(+o.stage) && +o.stage >= 1 && +o.stage <= lvMax(sc0))) throw new Error(`【${ab.name}】解放段数要是1到${lvMax(sc0)}`);
    if (sc0.alts && has(o.alt) && !(Number.isInteger(+o.alt) && +o.alt >= 0 && +o.alt < sc0.alts.length)) throw new Error(`【${ab.name}】没有这种消耗方式`);
    const cost = costLv(sc0, o);
    { const no = def.payNo && def.payNo(scriptCtx(g, u, ab, 'can', b, { o }), o.cards || []); if (no) throw new Error(`【${ab.name}】${no}`); } // payNo：选来付消耗的牌不合规
    if (def.canLv) { const no = def.canLv(scriptCtx(g, u, ab, 'can', b, { stage: lvOf(sc0, o), alt: +o.alt || 0 })); if (no) throw new Error(`【${ab.name}】${no}`); }
    let X = null;
    if (hasX(cost) || def.x) {
      X = xOf(g, u, ab, seg, o, b); const [lo, hi] = xRange(g, u, ab, b);
      if (!Number.isInteger(X) || X < lo || X > hi) throw new Error(`【${ab.name}】X要是${lo}${hi < 99 ? '到' + hi : '或更大'}的整数`);
    }
    const need = costAt(cost, X);
    if (need.keys && !o.keys) o.keys = need.keys;
    if (o.keys && !keyCan(g, grp, +o.keys + Number(purple(g)))) throw new Error('秘钥不足或不能消耗最后一枚秘钥');
    if (need.hpMax && !o.hpMax) o.hpMax = need.hpMax;
    checkPay(g, u, ab, seg, o, X, styleCols); if (o.xtraMp) o.mp = (+o.mp || 0) + o.xtraMp; /* 1张牌当2张付的，多付MP */ if (o.mpc) { o.mp = (+o.mp || 0) + o.mpc; delete o.mpc; }
    return X;
  }
  const apNeed = (u, ab, si, X, lv) => { const s = ab.fx && ab.fx.segs[+si || 0], n = (s && s.cost && costAt(s.cost, X == null ? 1 : X, lv).ap) || 1; return Math.max(1, n - (SC ? u.abilities.reduce((x, y) => x + ((scriptOf(y) || {}).apCut || 0), 0) : 0)); };
  const turnKey = (g, b) => g.round + '/' + (fieldB(b) ? b.id + '/' + b.round : '-');
  function trkRound(g, u) { return u.trk && u.trk.r === g.round ? u.trk : (u.trk = { r: g.round, taken: 0, by: [], to: [], from: {}, hurt: 0, cols: {}, bcols: {}, pierce: false, nobleCd: false }); }
  const turnB = (g, u, b) => fieldB(b) || (g.phase === 'battle' ? liveBattle(g, grpOfUnit(g, u)) : null); // 战斗中没带着战斗的触发（摸牌、全场效果、战斗外攻击）也算在当前这一轮，不能把本轮的计数清掉
  function trkTurn(g, u, b) { const k = turnKey(g, turnB(g, u, b)); return u.trkT && u.trkT.k === k ? u.trkT : (u.trkT = { k, taken: 0, hurt: 0, dealt: 0, hits: 0, resp: 0, atks: 0, ords: 0, first: null, mp: 0, cards: 0 }); }
  const scriptMods = () => ({ bonus: 0, base: 0, flat: 0, diff: 0, dr: 0, type: '', prevent: false, bonusMul: 1, min: 0 });
  const sum1 = (g, u, hook, b, x) => +fireScript(g, u, hook, b, x) || 0;
  const liveBattle = (g, grp) => g.battles.find(x => x.id === grp.battle && x.started && !x.over) || null;
  // HP因技能降到0以下：先看有没有能力救回来，再进入正常的濒死流程（篡者可以用秘钥）
  function fatalSave(g, t, b, x) {
    if (t.quiet || (x && x.mute)) return false;
    if (x && x.from && !x.loss && x.from !== t && flag(x.from, 'sureKill')) { log(g, `【专业门徒】：${unitLabel(g, x.from)} 造成的致命伤害只能用秘钥防止`, onSite(g, grpOfUnit(g, t), b)); return false; }
    const grp = grpOfUnit(g, t); const y = Object.assign({ first: true }, x);
    let hp = fireScript(g, t, 'fatal', b, y);
    if (hp === undefined) hp = fireScript(g, grp.units[t.role === 'servant' ? 'u' : 's'], 'mateFatal', b, y);
    if (hp === undefined) return false;
    t.hp = Math.min(t.hpMax, hp); { const s = `${unitLabel(g, t)} 没有倒下`; log(g, `${s}，HP ${t.hp}/${t.hpMax}`, b && b.groups ? b.groups : [grp.id], { own: [grp.id], pub: s }); }
    fireScript(g, t, 'saved', b, {});
    return true;
  }
  function dropCheck(g, t, before, b, x) {
    if (t.hp > 0 || t.dead || before <= 0) return;
    if (t.quiet) { killUnit(g, t, b); return; }
    if (fatalSave(g, t, b, Object.assign({ before }, x))) return;
    const grp = grpOfUnit(g, t), d = { type: 'death', unit: t.ref, prevHp: before, resume: null };
    const cur = fieldB(b) && !b.over && b.groups.includes(grp.id) ? b : null, seen = cur ? cur.groups : onSite(g, grp, b); // 不在这场战斗里的，单独挂出来等他们自己决定
    emitEvent(g, 'UNIT_DYING', { unit: t.ref }, seen);
    log(g, `${unitLabel(g, t)} 濒死！`, seen);
    if (cur) (cur.dying ||= []).push(d); else fieldDeath(g, d);
  }
  function fieldDeath(g, d) { fieldStrikes(g).push({ id: 'S' + (g.strikeSeq = (g.strikeSeq || 0) + 1), field: true, srcGroup: '', groups: [d.unit.split(':')[0]], pending: d, damaged: false }); }
  function nextDying(g, b) { while (b.dying && b.dying.length) { const d = b.dying.shift(), t = U(g, d.unit); if (t && !t.dead && t.hp <= 0) return d; } return null; }
  const lossCut = (g, t, b) => { const y = grpOfUnit(g, t), m = y && y.units[t.role === 'servant' ? 'u' : 's']; return sum1(g, t, 'lossDown', b) + (m && !m.dead ? sum1(g, m, 'mateLossDown', b) : 0); };
  function loseHp(g, t, n, b) {
    const k = flag(t, 'rose') ? 0 : Math.max(0, n - lossCut(g, t, b)); if (!k) return 0;
    const before = t.hp; t.hp -= k; t.byLoss = true;
    damageEvent(g, t, { before, hp: k, type: 'loss' });
    fireScript(g, t, 'drop', b, { n: k, kind: 'loss' });
    dropCheck(g, t, before, b, { loss: true });
    return k;
  }
  // 没有攻击在结算时：处理技能造成的濒死，再打出技能追加的攻击。做了事返回 true
  function pump(g, b) {
    if (!b || b.field || b.over || b.chain?.frames.length || b.pending || b.held || b.cut || !b.started || g.phase !== 'battle' || asking(g, b)) return false;
    const d = nextDying(g, b); if (d) { b.pending = d; return true; }
    while (b.queue && b.queue.length) {
      const q = b.queue.shift(), u = U(g, q.from); q.to = [].concat(q.to).filter(x => U(g, x) && !U(g, x).dead && b.groups.includes(x.split(':')[0]) && !(b.duel && b.round <= 1 && b.duel.includes(x) !== b.duel.includes(q.from)));
      if (!u || u.dead || !q.to.length || (!q.virt && !u.abilities.some(x => x.id === q.ab)) || !qCardOk(g, q, u)) continue;
      try { queuedAttack(g, q, u); } catch (e) { log(g, `追加的攻击没有发动：${e.message}`, [q.from.split(':')[0]]); continue; }
      return true;
    }
    return false;
  }
  const attackQueued = (b, id) => (b.queue || []).some(q => q.ab === id)
    || !!b.chain?.frames.some(f => f.payload.sc?.abId === id && f.status === 'pending');
  const banLive = (g, z) => [...g.battles, ...fieldStrikes(g)].some(b => {
    const p = b.pending && (b.pending.type === 'respond' ? b.pending : b.pending.resume);
    return !b.over && ((p && p.sc && p.sc.abId === z.ab) || (p && z.pn && p.n === z.pn) || attackQueued(b, z.ab));
  }) || (g.fieldQueue || []).some(q => q.ab === z.ab);
  const banned = (g, grp, k) => (g.bans || []).some(z => (z[k] === true || (Array.isArray(z[k]) && z[k].includes(grp.id))) && banLive(g, z));
  const qCardOk = (g, q, u) => !q.card || (u.hand.includes(q.card) && (q.free || mpAll(g, u) >= 1) && !cardUseBlocked(g, u, g.cards[q.card]) && !(g.round <= grpOfUnit(g, u).noCardsUntil));
  const queuedAttack = (g, q, u) => q.card ? attack(g, grpOfUnit(g, u), { unit: q.from.split(':')[1], card: q.card, declared: q.color, targets: [].concat(q.to), difficulty: q.diff || 1, bonus: q.bonus || 0, script: q, ...(q.free ? { mpCost: 0 } : {}) }, { seriesContinuation: true }) : attack(g, grpOfUnit(g, u), { unit: q.from.split(':')[1], source: 'ability', abilityId: q.ab, color: q.color, targets: [].concat(q.to), difficulty: q.diff || 1, mpCost: 0, bonus: q.bonus || 0, amount: q.amount, dmgType: q.type, aoe: !!q.aoe, script: q }, { seriesContinuation: true });
  function pumpField(g) { // 备战环节里技能发起的攻击
    const list = g.fieldQueue; if (!list || !list.length) return; g.fieldQueue = [];
    for (const q of list) {
      const u = U(g, q.from); q.to = [].concat(q.to).filter(x => U(g, x) && !U(g, x).dead);
      if (!u || u.dead || !q.to.length || g.phase === 'over' || (g.phase === 'battle' && !q.far && liveBattle(g, grpOfUnit(g, u))) || (!q.virt && !u.abilities.some(x => x.id === q.ab)) || !qCardOk(g, q, u)) continue;
      if (fieldStrikes(g).some(s => s.srcGroup === grpOfUnit(g, u).id)) { g.fieldQueue.push(q); continue; }
      try { queuedAttack(g, q, u); } catch (e) { log(g, `追加的攻击没有发动：${e.message}`, [q.from.split(':')[0]]); }
    }
  }
  function pumpAll(g) { pumpAll0(g); if (g.endAll) stopPhase(g); }
  function stopPhase(g) { // 【第一太阳】：当前战斗阶段立即结束
    if (g.phase !== 'battle') { delete g.endAll; return; }
    if (awaitingGM(g) || fieldStrikes(g).length || (g.fieldQueue || []).length || (g.asks || []).length || g.battles.some(b => !b.over && (b.chain?.frames.length || b.pending || b.held || (b.dying || []).length))) return;
    const why = g.endAll; delete g.endAll; delete g.endCut; for (const b of g.battles) if (!b.over) { delete b.tailQ; delete b.wait; delete b.cut; finishBattle(g, b, why); }
    const mv = g.endMv || []; delete g.endMv; for (const [id, to] of mv) { const y = G(g, id), from = y.loc; if (!y.alive || from === to) continue; y.loc = to; akashaSync(g); fx(g, { type: 'move', group: id, from, to }, [id]); log(g, `${from} → ${to}`, [id]); noteMove(g, y, from, 'pull'); } // 战斗终止后移动
  }
  function pumpAll0(g) {
    pumpField(g);
    for (const b of g.battles) {
      // 技能选择、GM 待办等暂停点解除后，先继续未完成的连锁。
      if (b.chain?.frames.length && !b.over) {
        const w = b.chain.window;
        if (w) {
          w.eligibleGroups = w.eligibleGroups.filter(id => G(g, id)?.alive && b.groups.includes(id));
          const remaining = w.eligibleGroups.filter(id => !w.passedGroups.includes(id));
          if (!remaining.length) b.chain.window = null;
          else if (!remaining.includes(w.priorityGroup)) w.priorityGroup = remaining[0];
        }
        drainChain(g, b);
        if (b.chain.frames.length) continue;
      }
      while (b.eject && b.eject.length && !b.over && !b.pending && !b.held && !asking(g, b) && !(b.dying || []).length) { const [id, to] = b.eject.shift(); ejectNow(g, b, id, to); }
      if (b.cut && b.started && !b.over && !b.pending && !b.held && !asking(g, b) && !(b.dying || []).length && g.phase === 'battle') cutTurn(g, b);
      if (pump(g, b) && !b.pending && !b.over) checkBattleEndAfterKill(g, b);
      if (b.chain?.frames.length) continue;
      if (b.tailQ && !b.over && !b.pending && !b.held && !asking(g, b) && g.phase === 'battle' && !(b.queue || []).length && !(b.dying || []).length) { delete b.tailQ; roundTail(g, b); if (!b.over) pump(g, b); }
      if (g.phase === 'battle' && b.started && !b.over && !b.pending && !b.held && !asking(g, b) && !b.tailQ && !b.wait && b.order.length && (b.groups.filter(id => G(g, id).alive).length < 2 || !(G(g, b.order[b.cur]) || {}).alive)) checkBattleEndAfterKill(g, b); // 被战斗外的攻击打倒了
    }
  }
  function groupDamage(g, from, to, n) {
    if (!from || !(n > 0)) return;
    const src = grpOfUnit(g, from), dst = grpOfUnit(g, to);
    if (src === dst) return;
    src.dealt = (src.dealt || 0) + n;
    dst.taken = (dst.taken || 0) + n;
  }
  // 造成伤害后的记录，技能脚本用
  function recordHit(g, src, t, n, type, b) {
    if (!(n > 0) || !src) return; if (fieldB(b) || (g.phase === 'battle' && grpOfUnit(g, src) && liveBattle(g, grpOfUnit(g, src)))) src.btlR = g.round;
    const tr = trkRound(g, t), tt = trkTurn(g, t, b), sr = trkRound(g, src), st = trkTurn(g, src, b);
    if (g.phase === 'battle') { const y = grpOfUnit(g, src), z = grpOfUnit(g, t); if (y && z && y !== z) { if (!y.btlD || y.btlD.r !== g.round) y.btlD = { r: g.round, n: 0 }; y.btlD.n += n; } } // 本回合战斗阶段对别组造成的伤害
    tr.taken += n; tr.hurt++; tt.taken += n; tt.hurt++; st.dealt += n; st.hits++; sr.dealt = (sr.dealt || 0) + n; if (!sr.to.includes(t.ref)) sr.to.push(t.ref); if (type === 'pierce') sr.pierce = true;
    if (grpOfUnit(g, src) !== grpOfUnit(g, t) && flag(src, 'noTrace')) return; tr.from[src.ref] = (tr.from[src.ref] || 0) + 1;
    { const k = g.round + PH(g.phase); if (!t.phBy || t.phBy.k !== k) t.phBy = { k, l: [] }; if (!t.phBy.l.includes(src.ref)) t.phBy.l.push(src.ref); } // 本阶段谁对他造成过伤害
    if (!tr.by.includes(src.ref)) tr.by.push(src.ref);
    if (!sr.to.includes(t.ref)) sr.to.push(t.ref);
    if (type === 'pierce') sr.pierce = true;
    (t.hitBy ||= {})[src.ref] = (t.hitBy[src.ref] || 0) + n; // 整局里谁对他累计造成多少伤害
  }
  // 回复量修正：同组两名角色的能力都看；被禁止回复时为0
  const healed = (g, t, n, by, src) => { if (!SC || !(n > 0)) return; const grp = grpOfUnit(g, t); for (const k of ['s', 'u']) fireScript(g, grp.units[k], 'healed', liveBattle(g, grp), { t, n, by: by || null, src: src || null }); fireAll(g, 'anyHeal', { t, n }); };
  const roseOk = a => String((a && a.character) || '').includes('Ib恐怖美术馆'), roseBank = (g, t, n, out) => { if (!(n > 0)) return; t.roseN = (t.roseN || 0) + n; let k = 0; while (t.roseN >= 5) { t.roseN -= 5; k++; } const h = t.hp; t.hp = Math.min(t.hpMax, t.hp + k); out.push(`【瓶中玫瑰】累计${n}点${t.hp > h ? `，回复${t.hp - h}HP` : ''}`); }; // 每累计回复5HP/获得5AC，HP恢复1点
  const healAmt = (g, t, n) => { if (!SC) return n; if (t.duck) return 0; /* 【鸭子】的HP不可回复 */ const grp = grpOfUnit(g, t); const z = Math.max(0, n + sum1(g, grp.units.s, 'healUp', null, { t }) + sum1(g, grp.units.u, 'healUp', null, { t })); t.healN = (t.healN || 0) + z; return t.hpVoid ? Math.min(z, Math.max(0, t.hpMax - t.hpVoid - t.hp)) : z; }; // hpVoid：始终空置的HP上限
  // 付出MP之后
  function spentMp(g, grp, who, n, b, why) { if (!(n > 0)) return; trkTurn(g, who, b).mp += n; const x = who.xSpent || 0; delete who.xSpent; for (const k of ['s', 'u']) fireScript(g, grp.units[k], 'spent', b, { who, n, x, why }); }
  // ---------- 等玩家选择 ----------
  // g.asks：技能要某个角色做的选择。没选完之前，这一组不能做别的事，所在的战斗（k.b）也停住；选完从停下的地方继续。
  function enqueueAsk(g, k) {
    (g.asks ||= []).push(k);
    emitEvent(g, 'ASK_OPEN', { id: k.id, unit: k.unit, name: k.name, battle: k.b }, [k.unit.split(':')[0]]);
  }
  const asking = (g, b) => !!(b && g.asks && g.asks.some(k => k.b === b.id));
  const askOf = (g, gid) => (g.asks || []).find(k => k.unit.split(':')[0] === gid);
  const hold = (g, b, at) => { if (!asking(g, b)) return false; b.wait = at; return true; };
  const isSpecial = c => ['ability', 'token'].includes(c.kind) || !!c.sp; // fake：攻击使用时伪装成的牌名，攻击里不算特殊牌
  const cardFake = (g, id) => (id && g.cards[id] && g.cards[id].fake) || '';
  const plainAtk = c => !!c && c.name !== 'Tiro Finale'; // 把手牌直接打出去就是普通攻击，特殊牌也算（规则书问答4）；Tiro Finale 打出去是牌自己的效果在攻击
  // sp：能力写明视为特殊牌
  const CARD_ONLY = { loc: c => c.kind === 'loc', base: c => c.kind === 'base', special: isSpecial, rgb: c => c.kind === 'base' && ['r', 'g', 'b'].includes(c.color), nonNoble: (c, g) => (abilityOfCard(g, c) || {}).type !== 'noble' && c.kind !== 'burden' };
  function askOpts(g, k) {
    if (k.hand) { const t = U(g, k.hand); return t.hand.filter(id => g.cards[id] && !noUse(g.cards[id]) && !(k.dump && (frozenOn(g, g.cards[id]) || g.cards[id].bag)) && (!k.only || (Array.isArray(k.only) ? k.only.includes(id) : CARD_ONLY[k.only](g.cards[id], g)))); }
    return k.cards ? k.cards.filter(id => g.cards[id]) : k.opts.map(o => o[0]);
  }
  const askLimit = (g, k) => { const n = askOpts(g, k).length; return [Math.min(k.min, n), Math.min(k.max, n)]; };
  function askBattle(g, k) { return (k.b && [...g.battles, ...fieldStrikes(g)].find(b => b.id === k.b && !b.over)) || liveBattle(g, groupOfRef(g, k.src)); }
  // 弃牌：t 的牌因为 by 的技能被弃掉
  function dump(g, t, ids, by, b) {
    ids = ids.filter(id => t.hand.includes(id) && !frozenOn(g, g.cards[id]) && !g.cards[id].bag); if (!ids.length) return [];
    if (SC && by && by.ref && grpOfUnit(g, by) !== grpOfUnit(g, t) && flag(t, 'noDump')) { log(g, `${unitLabel(g, t)} 不受其他角色的弃牌效果影响`, [grpOfUnit(g, t).id]); return []; }
    if (SC && by && by !== t && fireScript(g, t, 'dumpStop', b, { ids, by, first: true })) return []; // 改为展示，不弃置
    const cs = ids.map(id => Object.assign({}, g.cards[id])), grp = grpOfUnit(g, t);
    ids.forEach(id => discardCard(t, id));
    const b1 = fieldB(b), vis = b1 ? b1.groups : [grp.id];
    log(g, `${unitLabel(g, t)} 弃置了${ids.length}张手牌`, vis); log(g, `弃置的是：${cs.map(c => c.name).join('、')}`, [grp.id]);
    afterDump(g, t, ids, cs, by, b);
    return cs;
  }
  function afterDump(g, t, ids, cs, by, b) {
    if (!SC) return;
    const x = { ids, cs, by, byFoe: !!by && grpOfUnit(g, by) !== grpOfUnit(g, t), skill: !!by };
    if (by && by.ref) { const z = trkRound(g, t).dropBy ||= {}; z[by.ref] = (z[by.ref] || 0) + ids.length; if (by !== t) fireScript(g, by, 'dumped', b, { t, ids, cs }); } // dumped：自己弃置了别人的牌后
    fireAll(g, 'anyDump', { t, ids, cs, by }); fireScript(g, t, 'discards', b, x);
    cs.forEach((c, i) => fireOwn(g, t, c.abilityId, 'card', 'discarded', b, Object.assign({ id: ids[i] }, x), c));
  }
  function askRun(g, k, pick) {
    if (k.then === '#new' || k.then === '#old') { swapStep(g, k, pick); return; } // 技能给的替换，由引擎接着走
    if (k.then === '#acu') { const t = U(g, k.src); acuOn(g, t, t.abilities.find(y => y.id === pick[0])); return; }
    const src = U(g, k.src), ab = src && (src.abilities.find(y => y.id === k.ab) || (src.loan || {})[k.ab] || k.keep || (String(k.ab).startsWith('st:') ? { id: k.ab, name: k.name, body: '', sv: {} } : null)), b = askBattle(g, k); if (!ab) return; // st: 层数状态让人做的选择
    let cs = k.hand || k.cards ? pick.map(id => Object.assign({}, g.cards[id])) : [];
    if (k.dump && pick.length) cs = dump(g, U(g, k.hand), pick, src, b);
    const f = k.then && rawScript(ab) && rawScript(ab).then && rawScript(ab).then[k.then]; // 已经发动的照常结算完
    if (!f || src.dead) return;
    const pd = b && b.pending && (b.pending.resume || b.pending), p = k.data?.divinity ? {} : pd && k.pn && pd.n === k.pn ? pd : null;
    runHook(g, src, ab, 'then', b, { pick, cs, data: k.data, t: k.t ? U(g, k.t) : null, from: k.from ? U(g, k.from) : null, by: U(g, k.unit), p, s: (p && p.sc) || {}, shown: k.shown, using: k.using }, f);
    if (k.data?.divinity) resumeDamage(g, src, b, k.data, p.bluntFor === src.ref);
  }
  function choose(g, grp, a) {
    const k = (g.asks || []).find(z => z.id === a.id);
    if (!k || (grp && k.unit.split(':')[0] !== grp.id)) throw new Error('这个选择已经处理过了');
    const pick = [...new Set(a.pick || [])], opts = askOpts(g, k), [lo, hi] = askLimit(g, k);
    if (pick.some(x => !opts.includes(x))) throw new Error('不能这样选');
    if (!(k.skip && !pick.length) && (pick.length < lo || pick.length > hi)) throw new Error(lo === hi ? `要选 ${lo} 项` : `要选 ${lo}～${hi} 项`);
    g.asks = g.asks.filter(z => z !== k);
    if (g.noise && g.noise.r === g.round && k.opts) pick.forEach((v, i) => { if (!g.noise.l.includes(v)) return; const l = k.opts.map(o => o[0]).filter(o => o !== v && !pick.includes(o) && mapOf(g).nodes.some(n => n.id === o)); if (l.length) { pick[i] = l[Math.floor(rngNext(g) * l.length)]; log(g, `【“乱音”】的干扰：指定的地点变成了 ${pick[i]}`, [k.unit.split(':')[0]]); } });
    if (k.form && pick.length) { // 填文字：没填的用默认值
      const vals = k.form.map((f, i) => String(a.vals ? a.vals[i] ?? '' : (k.ai || [])[i] ?? f[2]).replace(/[【】<>|\u0000-\u001f]/g, '').trim().slice(0, 40));
      log(g, `${unitLabel(g, U(g, k.unit))}【${k.name}】：${k.form.map((f, i) => `${f[1]}“${vals[i]}”`).join('，')}`, [k.unit.split(':')[0]]);
      askRun(g, k, vals); return;
    }
    const say = !pick.length ? '不使用' : k.opts ? pick.map(x => k.opts.find(o => o[0] === x)[1]).join('、') : `选了${pick.length}张牌`;
    log(g, `${unitLabel(g, U(g, k.unit))}【${k.name}】：${say}`, [k.unit.split(':')[0]]);
    askRun(g, k, pick);
  }
  // 没人选时的默认选择：AI和GM代选用。弃牌先弃普通牌
  function askDefault(g, k) {
    const opts = askOpts(g, k), [lo, hi] = askLimit(g, k);
    if (k.form) return ['_'];
    if (Array.isArray(k.ai)) { const v = k.ai.filter(x => opts.includes(x)).slice(0, hi); if (v.length >= lo || (k.skip && !v.length)) return v; }
    const n = typeof k.ai === 'number' ? (k.skip && k.ai <= 0 ? 0 : Math.max(lo, Math.min(hi, k.ai))) : k.skip ? 0 : lo;
    return (k.opts ? opts : opts.slice().sort((x, y) => isSpecial(g.cards[x]) - isSpecial(g.cards[y]))).slice(0, n);
  }
  // 选完之后，把停住的战斗往下推
  function skipExitedTargets(g) {
    for (const b of [...fieldStrikes(g), ...g.battles]) {
      const p = b.pending;
      if (!p || b.over || b.gmAdvance) continue;
      const ref = p.type === 'death' ? p.unit : p.queue?.[p.idx];
      if (!ref) continue;
      const t = U(g, ref), grp = t && grpOfUnit(g, t);
      if (grp?.alive && !t.dead && (b.field || b.groups.includes(grp.id))) continue;
      delete b.wait;
      if (p.type === 'death') b.pending = p.resume;
      if (b.pending) advancePending(g, b);
      else if (b.field) g.strikes = g.strikes.filter(z => z !== b);
    }
  }
  function askFlow(g) {
    if (g.asks && g.asks.length) g.asks = g.asks.filter(k => {
      const t = U(g, k.unit), src = U(g, k.src);
      const sw = /^#(new|old)$/.test(k.then), bad = !t || t.dead || !src || src.dead;
      if (bad && src && k.infos && k.then !== '#acu') releaseOffer(g, grpOfUnit(g, src), sw ? k.data.pids : Object.keys(k.infos), sw && (k.data.gone || k.data.goneNew));
      if (bad || (!sw && !k.keep && !src.abilities.some(y => y.id === k.ab))) return false;
      if (k.then === '#old') { const l = swapOlds(g, t, k.data.old), had = l.filter(y => k.opts.some(o => o[0] === y.id)); if (had.length < k.opts.length) { k.opts = l.map(y => [y.id, itemLabel(y)]); k.infos = Object.fromEntries(l.map(y => [y.id, itemInfo(y)])); if (!l.length) { releaseOffer(g, grpOfUnit(g, src), k.data.pids, k.data.gone || k.data.goneNew); return false; } } }
      return askOpts(g, k).length > 0;
    });
    if (g.uses) runUses(g);
    skipExitedTargets(g);
    for (const b of [...g.battles, ...fieldStrikes(g)]) {
      if (b.over || asking(g, b) || awaitingGM(g) || (!b.wait && !b.gmAdvance)) continue;
      const w = b.wait; delete b.wait;
      if (b.gmAdvance) advancePending(g, b);
      else if (w === 'target') autoRespondTarget(g, b);
      else if (w === 'take') takeHit(g, b, b.pending.why || '不响应');
      else if (w === 'style') styleEnd(g, b);
      else if (w === 'tail') roundTail(g, b);
      else if (w === 'draw') roundDraw(g, b);
    }
    if (g.fieldQueue?.length) pumpField(g);
    if (g.phase === 'over' || (g.asks || []).length || fieldStrikes(g).some(s => s.pending) || g.fieldQueue?.length) return;
    if (g.wait) { const w = g.wait; delete g.wait; if (w === 'step') detectEncounters(g); else if (w === 'open') openAction(g); else if (w === 'eve') { if (g.phase === 'preparation') startBattles(g); } else nextStepOrPhase(g); }
    else afterOut(g);
  }
  // 要等的那一组可能刚退场了：每个阶段都再看一眼，不用等的就往下走
  function afterOut(g) {
    if (['answer', 'preparation', 'battle'].includes(g.phase) && awaitingGM(g)) return;
    if (g.phase === 'encounter') { if (aliveGroups(g).every(x => !x.encounter || x.encounter.decided)) resolveEncounters(g); }
    else if (g.phase === 'answer') {
      for (const x of g.decls) if (x.status === 'await') { x.from = x.from.filter(id => G(g, id).alive); if (!x.from.length || !G(g, x.to).alive) x.status = 'gone'; }
      for (const p of g.pursuits || []) if (!G(g, p.from).alive) p.status = 'done';
      maybeEndAnswer(g);
    } else if (g.phase === 'preparation') { if (aliveGroups(g).every(x => x.ready)) startBattles(g); }
    else if (g.phase === 'battle') checkBattlePhaseOver(g);
    else maybeLeavePrep(g);
  }
  function askView(g, k) {
    const [lo, hi] = askLimit(g, k), o = { id: k.id, unit: k.unit, name: k.name, text: k.text, skip: k.skip, min: lo, max: hi };
    const ab = (U(g, k.src) || { abilities: [] }).abilities.find(y => y.id === k.ab); o.body = ab && k.then !== '#acu' && !k.veil ? ab.body : ''; // 奇穴的正文写在每个选项里
    { const [mine, his] = [k.unit, k.src].map(r => r.split(':')[0]); if (o.body && mine !== his) o.from = g.battles.some(b => b.id === k.b && b.groups.includes(mine) && b.groups.includes(his)) ? k.src : ''; } // 别组的能力要我选；不在同一场战斗就不说是谁的
    if (k.infos) o.infos = k.infos; if (k.form) o.form = k.form;
    if (k.opts) o.opts = k.opts; else o.cards = askOpts(g, k).map(id => Object.assign({}, g.cards[id], { id }));
    return o;
  }
  // 幻身发动宝具时能帮着付MP的篡者，没有就是 null（规则书：幻身的宝具可以通过消耗篡者的资源发动，反过来不行）
  const payMate = (g, u, ab) => { const us = grpOfUnit(g, u).units.u, d = scriptOf(ab) || {}; return ab.type === 'noble' && u !== us && !us.dead && (!d.ownMp || ab.acu) && !flag(u, 'mateNoPay') ? us : null; };
  function scriptCtx(g, u, a, hook, b0, x) {
    const grp = grpOfUnit(g, u), b = fieldB(b0), sv = a.sv || (a.sv = {}), notes = [];
    // 正在发动（使用，和使用后接着做的选择）：m = 玩家指定篡者还要出几点MP。只有消耗写在脚本里的宝具才这样付，效果里另外的消耗还是自己出
    const using = hook === 'use' ? { m: ((x || {}).o || {}).mateOwn || 0 } : (x || {}).using || null, sd = using || hook === 'can' ? scriptOf(a) : null, helper = sd && (sd.mpUse != null || sd.mateMp) ? payMate(g, u, a) : null;
    const scope = s => (s === 'turn' ? turnKey(g, turnB(g, u, b)) : s === 'phase' ? g.round + g.phase : s === 'round' ? g.round : 'G');
    const cell = (s, k) => { const id = scope(s), kk = s + ':' + k; if (!sv[kk] || sv[kk][0] !== id) sv[kk] = [id, 0]; return sv[kk]; };
    const more = s => (s === 'game' && u.xGame && /每局(?:游戏)?限/.test(a.body || '') ? u.xGame : 0); // 【诚挚地为您服务】每局限X次的再多几次
    const who = t => (t === u ? '' : unitLabel(g, t)); let many = false, floor = 0, ng = false;
    const aloof = t => !!t && t !== u && !!t.role && !!t.ref && grpOfUnit(g, t) === grp && flag(t, 'aloof'); // 不受队友能力影响
    const ok = (t, n) => t && !t.dead && n > 0 && !aloof(t);
    const c = Object.assign({
      g, grp, u, a, b, notes, hook, mate: grp.units[u.role === 'servant' ? 'u' : 's'],
      round: trkRound(g, u), turn: trkTurn(g, u, b),
      rnd: () => rngNext(g), pct: p => { const n = 1 + Math.floor(rngNext(g) * 100); fireAll(g, 'd100', { w: u, n }); return n <= p; }, d100: t => { const n = 1 + Math.floor(rngNext(g) * 100); fireAll(g, 'd100', { w: t || u, n }); return n; }, prime: n => primeFor(g, u, n),
      num: (s, k) => cell(s, k)[1], add: (s, k) => ++cell(s, k)[1], zero: (s, k) => { cell(s, k)[1] = 0; }, once: (s, k) => ++cell(s, k)[1] <= 1 + more(s),
      mark: (s, k) => { if (more(s)) ++cell(s, k)[1]; else cell(s, k)[1] = 1; notes.push('已生效'); }, marked: (s, k) => cell(s, k)[1] > more(s), more: () => more('game'), unmark: k => ['turn', 'phase', 'round', 'game'].forEach(s => delete sv[s + ':' + k]), sv, turnOf: t => trkTurn(g, t, b),
      cool: n => { a.cdLeft = n || (rawScript(a) || {}).cd || 0; fireScript(g, u, 'cded', b0, { ab: a, n: a.cdLeft }); },
      stuck: () => flag(u, 'cdStuck'), cdDown: (n, ab = a) => { if (!(ab.cdLeft > 0) || !n || flag(u, 'cdStuck')) return; const k = Math.min(ab.cdLeft, n); ab.cdLeft -= k; notes.push(`【${ab.name}】CD-${k}`); },
      tag: (n = 1) => { (x.p.tags ||= {})[a.id] = n; }, tagged: () => (x.p && x.p.tags && x.p.tags[a.id]) || 0,
      handSize: () => handSize(g, u),
      // 卡牌状态：c.state(牌们, {shield, frozen, temp, reveal}, 谁的) 本回合获得；c.on(牌, 'shield'|'frozen'|'temp'|'reveal')；c.unstate(牌们, 键们)
      state: (ids, o, t = u) => { ids = ids.filter(id => g.cards[id]); if (!ids.length) return ids; ids.forEach(id => { const y = g.cards[id]; if (o.shield) y.shieldR = g.round; if (o.frozen) y.frozenR = g.round; if (o.temp) y.tempR = g.round; if (o.reveal) y.rv = 1; });
        if (!o.quiet) notes.push(`${who(t)}${ids.length}张牌${o.reveal && !o.shield && !o.frozen && !o.temp ? '' : '本回合'}获得${[o.temp && '[临时]', o.shield && '[护盾]', o.frozen && '[冻结]', o.reveal && '[揭示]'].filter(Boolean).join('')}`); return ids; },
      curse: (ids, t = u) => { ids = ids.filter(id => t.hand.includes(id) && !curseOn(g, id)); if (!ids.length) return; (g.cursed ||= []).push(...ids.map(id => ({ id, u: t.ref, r: g.round, name: g.cards[id].name }))); notes.push(`${who(t)}${ids.length}张手牌本回合获得[诅咒]`); },
      acu: !!a.acu, copies: (n, w = a) => { const z = w.fx.segs.find(y => y.card); return c.put(Array.from({ length: n }, () => mkCard(g, { kind: 'ability', abilityId: w.id, name: w.name, color: w.cardColor, cfx: z ? z.cardFx : undefined, temp: w.fx.temp || undefined, erase: w.fx.erase || undefined, shield: w.fx.shield || undefined, reveal: w.fx.reveal || undefined })), { to: 'deck' }); },
      redirect: t => { const p = c.p; if (!p || p.type !== 'respond' || !t || t.dead) return false; p.queue[p.idx] = t.ref; p.defended = null; prepareAttackTarget(g, b0); notes.push(`这次攻击的目标变成${unitLabel(g, t)}`); return true; },
      xCap: (t = u) => xCap(g, t), formed: () => fireScript(g, u, 'formed', b0, { ab: a }), stopUse: (ref, id) => { const z = (g.uses || []).find(y => y.u === ref && y.ab === id); if (!z) return false; z.no = 1; const n = g.askSeq || 0; fireAll(g, 'countered', { w: u, ab: a, useOf: [ref, id] }); (g.asks || []).forEach(k => { if (+k.id.slice(1) > n) z.q.push(k.id); }); return true; }, useOn: (ref, id) => { const z = (g.uses || []).find(y => y.u === ref && y.ab === id); if (z) delete z.no; },
      canAnswer: t => canAnswer(g, c.p, t), scoutShut: y => feared(g, y) || scoutPin(g, y) || gflag(y, 'eyeScout') || gflag(y, 'noScout') || (y.scoutRange || 1) <= 0 || (gflag(y, 'oneScout') && scoutOut(g, y)), locName: l => mapOf(g).nodes.some(n => n.id === l),
      recolor: (col, w) => { const z = w ? [...g.battles, ...fieldStrikes(g)].find(y => !y.over && y.pending && y.pending.from === w.ref) : null, p = z ? z.pending : c.p; if (!p || p.type !== 'respond') return; p.baseDifficulty += Number(col === 'black') - Number(p.color === 'black'); p.color = col; p.fromRainbow = false; if (p.sc) p.sc.colors = colorSet(col); prepareAttackTarget(g, z || b0); notes.push(`这次攻击变为${colorLabel(col)}`); }, // 攻击已经发起，改它的颜色
      answers: ids => { const p = c.p; if (!p) return false; const l = ids.map(id => g.cards[id]).filter(k => k && k.kind !== 'loc' && (k.color === 'rainbow' ? ['r', 'g', 'b'] : ['r']).some(d => respCard(p, k, d).ok)); return !!responseSet(g, p, l.map(k => k.id)); }, // 这些牌够不够响应当前的攻击
      as: (y, f) => { const z = scriptCtx(g, u, y, 'use', b0, { o: {} }); f(z); if (z.notes.length) log(g, `${unitLabel(g, u)}【${y.name}】：${z.notes.join('，')}`, [grp.id]); },
      endBattles: (why, cut, to) => { g.endAll = why; if (cut) g.endCut = 1; if (to) (g.endMv ||= []).push([grp.id, to]); },
      fitCol: (col, id) => { const k = g.cards[id]; return !!k && k.kind !== 'loc' && (k.color === 'rainbow' ? ['r', 'g', 'b'] : ['r']).some(d => respCard({ color: col }, k, d).ok); }, // 这张牌能不能响应这种颜色的攻击
      cutTurn: () => { if (b && !b.field && curGroup(g, b) && curGroup(g, b) !== grp) b.cut = { by: grp.id }; }, skipTurn: () => { if (b && !b.field && curGroup(g, b) === grp) b.cut = { skip: grp.id }; }, // 终止正在行动的组的行动 / 跳过自己这次行动
      untarget: () => { const p = c.p; if (p) p.off = (p.off || []).concat(p.queue.filter(z => z.split(':')[0] === grp.id)); notes.push('取消了这次攻击对你们的指定'); },
      duel: y => { addNode(g, ARENA, true); for (const z of [grp, y]) { z.loc = ARENA; z.absorb = 0; if (z.submitted && !RESOLVING) z.submitted = null; } akashaSync(g); joinBattle(g, ARENA, [grp.id, y.id], grp.id).arena = u.ref; c.all(`【${a.name}】创造了【决斗场】，${grp.name} 与 ${y.name} 被移动到那里`); },
      refill: (t = u) => { const n = t.handLimit - handSize(g, t); return n > 0 ? c.drawIds(n, t, t.handLimit).length : 0; }, place: (l, y = grp) => { const from = y.loc; if (!l || l === from) return; y.loc = l; akashaSync(g); log(g, `【${a.name}】：进入 ${l}`, [y.id]); noteMove(g, y, from, 'pull'); }, newNode: id => addNode(g, id),
      reborn: t => { const ph = g.phase; fillHand(g, t); t.abilities.forEach(y => { y.sv = {}; y.cdLeft = 0; }); g.phase = 'starting'; try { for (const y of t.abilities.slice()) { const d = scriptOf(y); if (d && d.gain) runHook(g, t, y, 'gain', null, { start: true }); } } finally { g.phase = ph; } },
      invade: b => { const from = grp.loc; grp.loc = b.loc; akashaSync(g); if (from !== b.loc) noteMove(g, grp, from, 'pull'); joinBattle(g, b.loc, [grp.id], grp.id); grp.ready = false; log(g, `${grp.name} 突然加入了 ${b.loc} 的战斗`, b.groups); fireTrig(g, grp, 'preparation'); for (const k of ['s', 'u']) firePrepare(g, grp, grp.units[k]); },
      eject: (y, to) => { if (gflag(y, 'noForce')) { notes.push(`${y.name}不会被强制移动`); return; } const z = g.battles.find(q => !q.over && q.groups.includes(y.id)); if (z) (z.eject ||= []).push([y.id, to]); else c.pull(y, to, true); }, // 移到别处，在战斗里的先离开战斗
      dropAb: (t, id) => { const y = t.abilities.find(z => z.id === id); if (!y) return null; const oz = dropAb(g, t, y); log(g, `${unitLabel(g, t)} 失去了【${y.name}】`, b ? b.groups : [grpOfUnit(g, t).id, grp.id]); return { y, oz }; }, isShadow: y => shadowAt(g, y),
      fire: (h, y) => fireAll(g, h, y || {}), poke: (h, y) => fireScript(g, u, h, b0, y || {}), classes: RULES.classes, unit: ref => U(g, ref), foesAt: l => aliveGroups(g).filter(y => y !== grp && y.loc === l),
      // 获得一项职阶能力 / 失去符合条件的能力
      learn: (name, body, o) => { const n0 = grp.apMax, t = (o && o.to) || u; const na = addAbility(g, t, Object.assign({ name, body, type: 'class' }, o)); shuffle(g, t.deck); if (g.phase === 'prep' && grp.apMax > n0) grp.ap += grp.apMax - n0; notes.push(`获得【${name}】`); return na; },
      unlearn: f => u.abilities.filter(f).forEach(y => { dropAb(g, u, y); notes.push(`失去【${y.name}】`); }),
      exits: () => noLeave(g, grp) ? [] : [...new Set(adjMoves(g, grp.loc, grp).map(m => m.to).concat(chainMoves(g, grp.loc, grp)))], leave: (to, quiet) => { if (!b || b.over || !b.groups.includes(grp.id) || noLeave(g, grp)) return false; if (b.order[b.cur] === grp.id && !b.wait && !b.tailQ && !b.pending && ['use', 'then'].includes(hook)) c.pullOut(to, quiet); else leaveBattle(g, grp, b, to, quiet); return !grp.engaged; },
      // 自己行动到一半时整组离开战斗，轮到下一组
      pullOut: (to, quiet) => { if (!b || noLeave(g, grp)) return; const i = b.order.indexOf(grp.id), last = i === b.order.length - 1; leaveBattle(g, grp, b, to, quiet); if (b.groups.filter(id => G(g, id).alive).length < 2) finishBattle(g, b, `${grp.name} 撤离了战场`); else if (last) { b.cur = b.order.length - 1; endTurn(g, b); } else { b.cur = i; beginTurn(g, b); } },
      bleach: (ids, t) => { ids.forEach(id => { const y = g.cards[id]; if (y.colorBeforeSkill == null) y.colorBeforeSkill = y.color; y.color = 'none'; y.rv = 1; }); if (ids.length) notes.push(`${who(t)}${ids.length}张手牌被揭示并视为无色牌`); },
      load: (name, n) => { const k = loadAmmo(g, u, name, n, b0); notes.push(`装填后${name} ${k}${AMMO[name].once ? '' : '/' + ammoCap(u, name)}`); return k; }, ammoLeft: () => ammoLeft(u), hasAb: n => hasAb(u, n),
      shoot: (name, n) => { for (let i = 0; i < n; i++) spendAmmo(g, u, name); }, ammoOut: (name, left) => ammoOut(g, u, name, left), roundOf: t => trkRound(g, t), absorb: () => { absorbFor(g, grp); notes.push('完成残灵吸收，选择属性提升'); },
      ammo: (name, n) => { if (n > 0) { c.load(name, n); return; } const k = Math.max(0, Math.min(AMMO[name].cap, ((u.ammo || {})[name] || 0) + n)); (u.ammo ||= {})[name] = k; if (!k) delete u.ammo[name]; notes.push(`${name}${n > 0 ? '+' : ''}${n}（现有${k}）`); },
      chMax: y => { const z = y.fx && y.fx.segs.find(s => s.charge); return z ? chMax([u, grp.units.s, grp.units.u].find(t => t.abilities.includes(y)), z) : 0; },
      copyPrize: pid => { const z = (g.prizes || []).find(y => y.pid === pid); if (!z) return null; const n = 'p' + (g.nextId++); g.pool.push({ pid: n, name: z.name, body: z.body, fx: z.fx || '', type: z.type, hr: z.hr, character: z.character, offered: true }); return n; },
      unmute: (t, y, from) => offDrop(g, t, y, e => !from || e.ab === from.id),
      unstate: (ids, ks, all) => ids.forEach(id => { const y = g.cards[id]; if (!y) return; ks.forEach(k => { if (k === 'reveal') { delete y.rv; return; } delete y[k + 'R']; if (all && y[k] === true) y[k] = false; }); }),
      canSpendCard: id => usableAbilityCard(g, u, a, id),
      spend: ids => { ids = ids.filter(id => u.hand.includes(id) && !cardUseBlocked(g, u, g.cards[id], false, true)); ids.forEach(id => discardCard(u, id)); trkTurn(g, u, b0).cards += ids.length; if (ids.length) { notes.push(`消耗了${ids.length}张手牌`); fireScript(g, u, 'spentCards', b0, { ids }); } return ids; }, // 当作消耗付出手牌（不算弃置）
      usable: (id, t = u) => t.hand.includes(id) && g.round > grpOfUnit(g, t).noCardsUntil && !cardUseBlocked(g, t, g.cards[id]), // 这张手牌现在能不能打出去
      on: (id, k) => { const y = g.cards[id]; return k === 'shield' ? shieldOn(g, y) : k === 'frozen' ? frozenOn(g, y) : k === 'reveal' ? revealOn(y) : k === 'temp' ? !!y && (!!y.temp || y.tempR === g.round) : false; },
      reshuffle: () => { u.deck = shuffle(g, u.deck.concat(u.discard.splice(0))); notes.push('重洗了牌堆'); fireScript(g, u, 'shuffled', b0); },
      trash: (ids, t = u) => { const del = new Set(ids); if (del.size) { (g.rm ||= []).push(t.ref); rmCount(t, [...del].map(id => g.cards[id])); } for (const z of ['hand', 'deck', 'discard']) t[z] = t[z].filter(id => !del.has(id)); del.forEach(id => delete g.cards[id]); if (del.size) notes.push(`${who(t)}移除了${del.size}张牌`); },
      give: (color, o) => { const id = mkCard(g, Object.assign({ kind: 'base', gen: true, color, name: COLOR_NAME[color] + (o && o.temp ? '·临时' : '·衍生') }, o)); u.hand.push(id); fx(g, { type: 'draw', unit: u.ref, cards: [id] }, [grp.id]); notes.push(`${g.cards[id].name}加入手牌`); },
      // 让 o.to（默认自己）做选择，选完运行 then[键]（c.pick 选了什么，c.cs 选中的牌）。
      // o.opts=[[值,文字]…] / o.hand=谁的手牌 / o.cards=[牌…]；min/max 几项；skip 可以不选；dump 选中的牌弃掉；ai 默认选择
      ask: (then, o) => {
        const t = o.to || u; if (!t || t.dead || u.dead) return false;
        const hb = b0 && !b0.over ? b0 : liveBattle(g, grp), ref = y => (y ? y.ref : null);
        if (o.form) o = Object.assign({}, o, { min: 1, max: 1, opts: [['_', '确定']] });
        const k = { id: 'Q' + (g.askSeq = (g.askSeq || 0) + 1), unit: t.ref, src: u.ref, ab: a.id, name: o.name || a.name, veil: o.veil ? 1 : undefined, then, text: o.text || '', min: o.min == null ? 1 : o.min, skip: !!o.skip, dump: !!o.dump, b: o.inB || (hb ? hb.id : null), t: ref(c.t), from: ref(c.from), pn: c.p ? c.p.n : null };
        k.max = o.max == null ? k.min : o.max; if (o.ai !== undefined) k.ai = o.ai; if (o.data !== undefined) k.data = o.data; if (o.infos) k.infos = o.infos; if (o.form) k.form = o.form;
        if (o.hand) { k.hand = o.hand.ref; if (o.only) k.only = o.only; } else if (o.cards) k.cards = o.cards; else k.opts = o.opts;
        if (c.shown) k.shown = c.shown;
        if (using && helper) k.using = using;
        const all = askOpts(g, k);
        if (k.dump && k.hand === t.ref && !k.skip && !o.only && k.min === k.max && all.length > k.min) { const wb = liveBattle(g, grpOfUnit(g, t)); if (wb && wb.wild && wb.wild.r === wb.round && wb.wild.by !== t.ref) { log(g, `${unitLabel(g, t)} 的弃牌变为随机弃置`, wb.groups); askRun(g, k, shuffle(g, all.slice()).slice(0, k.min)); return true; } } // 【妖域】
        if (k.skip && (!all.length || all.length < k.min)) return false;
        if (!k.skip && !k.form && all.length <= k.min) { askRun(g, k, all); return true; } // 没得选，直接执行
        if (o.keep) k.keep = { id: a.id, name: a.name, type: a.type, body: a.body, fx: a.fx, sv: {} }; // keep：能力被换掉了也照样问完
        { const y = grpOfUnit(g, t); if (y !== grp && !k.veil) showAb(g, hb && hb.groups.includes(y.id) ? u : null, a, [y.id], 'use', hb); }
        enqueueAsk(g, k); return true;
      },
      yes: (then, text, ai, o) => c.ask(then, Object.assign({ opts: [['y', text]], skip: true, ai: ai ? ['y'] : [] }, o)),
      discard: (n, t = u, o) => c.ask((o && o.then) || '', Object.assign({ to: t, hand: t, min: n, dump: true, text: `弃置${n}张手牌` }, o)),
      drop: (n, t = u) => { // 随机弃置
        if (!t || t.dead) return [];
        if (grpOfUnit(g, t) !== grp && t.abilities.some(y => scriptOf(y) && scriptOf(y).ownDiscard)) { c.discard(n, t); return []; }
        const left = t.hand.filter(id => !noUse(g.cards[id]) && !frozenOn(g, g.cards[id]) && !g.cards[id].bag), ids = []; while (ids.length < n && left.length) ids.push(left.splice(Math.floor(rngNext(g) * left.length), 1)[0]);
        return dump(g, t, ids, u, b0);
      },
      special: isSpecial, can: n => mpAll(g, u) + (helper ? mpAll(g, helper) : 0) >= (n > 0 && flag(u, 'mpLess') ? n - 1 : n), dump: (ids, t = u) => dump(g, t, ids, u, b0),
      tax: (t, o) => { // 由谁付出消耗（“御主的2MP”“篡者的2张牌”），够不够由脚本的 can 先查
        if (o.cards?.length && g.round <= grpOfUnit(g, t).noCardsUntil) throw new Error('逃离后的限制期间不能使用卡牌');
        if (o.mp) { spendMp(t, o.mp); spentMp(g, grpOfUnit(g, t), t, o.mp, b); } if (o.hp) { t.hp -= o.hp; fireScript(g, t, 'drop', b0, { n: o.hp, kind: 'cost' }); }
        const ids = (o.cards || []).filter(id => t.hand.includes(id)); if (ids.length) { ids.forEach(id => discardCard(t, id)); trkTurn(g, t, b0).cards += ids.length; curseSync(g); fireScript(g, t, 'spentCards', b0, { ids }); if (t !== u) fireScript(g, u, 'mateSpent', b0, { ids, ab: a }); }
        notes.push(`${who(t)}消耗了${[o.mp && o.mp + 'MP', o.hp && o.hp + 'HP', ids.length && ids.length + '张牌'].filter(Boolean).join('、')}`); },
      payBy: (t, n) => { spendMp(t, n); spentMp(g, grpOfUnit(g, t), t, n, b); notes.push(`${unitLabel(g, t)}消耗${n}MP`); },
      pay: o => { if (o.hp > 1 && flag(u, 'rose')) o = Object.assign({}, o, { hp: 1 }); if (o.mp > 0 && flag(u, 'mpLess')) o = Object.assign({}, o, { mp: o.mp - 1 }); if (o.mp && a.mpCut) { o = Object.assign({}, o, { mp: Math.max(0, o.mp - a.mpCut) }); delete a.mpCut; } const by = o.mp && using && helper ? Math.min(o.mp, mpAll(g, helper), Math.max(using.m, o.mp + (o.extraMp || 0) - mpAll(g, u))) : 0, own = (o.mp || 0) - by; // by：篡者出几点，玩家没指定就只补不够的
        if (own) mpFill(g, u, own); if ((own && u.mp + u.extraMp < own + (o.extraMp || 0)) || (o.hp && u.hp <= o.hp) || (o.extraMp && u.extraMp < o.extraMp)) return false; if (own) { spendMp(u, own); spentMp(g, grp, u, own, b); } if (by) { using.m = Math.max(0, using.m - by); if (x.o) x.o.mateDid = true; mpFill(g, helper, by); spendMp(helper, by); spentMp(g, grp, helper, by, b); } if (o.hp) { u.hp -= o.hp; fireScript(g, u, 'drop', b0, { n: o.hp, kind: 'cost' }); } if (o.extraMp) { spendExtra(u, o.extraMp); fireScript(g, u, 'spentX', b0, { n: o.extraMp }); } notes.push(`消耗${o.mp ? o.mp + 'MP' + (by ? `（${unitLabel(g, helper)}出${by}）` : '') : o.hp ? o.hp + 'HP' : o.extraMp + '额外MP'}`); return true; },
      boost: o => { // 攻击已经发起、对方还没响应时，再改这次攻击
        const p = c.p; if (!p) return; if (o.diff) { p.difficulty += o.diff; if (!o.here) p.baseDifficulty += o.diff; if (p.capD) p.difficulty = Math.min(p.capD, p.difficulty); notes.push(`响应难度${o.diff > 0 ? '+' : ''}${o.diff}`); }
        if (o.bonus) { p.rawBonus = (p.rawBonus == null ? p.bonus : p.rawBonus) + o.bonus; p.bonus = p.cap > 0 ? Math.min(p.rawBonus, p.cap) : p.rawBonus; notes.push(`增伤+${o.bonus}`); }
      },
      // 反击：对方的攻击先停住，自己对 t 打一次，打中就当作响应了对方的攻击，打不中再继续结算
      riposte: (color, t, o) => { const p = c.p; if (!b || b.field || b.held || !p || b.pending !== p || p.type !== 'respond' || !t || t.dead || warded(g, t, a, u)) return false; b.held = p; b.pending = null; b.rip = Object.assign({ from: u.ref, to: [t.ref], ab: a.id, color }, o); b.wait = 'target'; notes.push(`先对${unitLabel(g, t)}进行一次${colorLabel(color)}攻击`); return true; },
      evade: () => { if (c.p) c.p.evade = c.p.idx; }, near: l => freeMoves(g, l), locOf: id => (g.cards[id] || {}).loc,
      keyPay: n => { const us = grp.units.u; if (us.dead || !keyCan(g, grp, n)) return false; us.keys -= n; keysOut(g, grp, n); notes.push(`消耗${n}枚秘钥`); return true; },
      dodge: why => { if (c.p) { c.p.dodge = c.p.idx; notes.push(why || '响应了这次攻击'); if (/反制/.test(why || '')) fireAll(g, 'countered', { w: u, ab: a, p: c.p }); } },
      // 当前地点的角色：foe 只要其他组，role 只要幻身(s)/篡者(u)
      here: (o = {}) => aliveGroups(g).filter(y => y.loc === grp.loc && (!o.foe || y !== grp)).flatMap(y => ['s', 'u'].filter(k => !o.role || o.role === k).map(k => y.units[k])).filter(y => !y.dead),
      label: t => unitLabel(g, t), tell: s => log(g, `${unitLabel(g, u)}【${a.name}】：${s}`, [grp.id]), all: s => { annMark(g, u, a); log(g, s); }, open: (s, more = []) => log(g, s, [...new Set(onSite(g, grp, b).concat(more.map(y => (y.units ? y : grpOfUnit(g, y)).id)))]), say: (y, s) => log(g, s, [y.id]),
      copy: (id, o) => { const n = mkCard(g, Object.assign(clone(g.cards[id]), { gen: true }, o)); u.hand.push(n); notes.push(`${g.cards[n].name}的复制加入手牌`); },
      // [临时]的属性升降：回合结束复原（t 是幻身才有属性）
      attrTmp: (t, o, any) => { if (!t || t.dead || !t.attrs || (!any && t.role !== 'servant')) return; for (const [k, n] of Object.entries(o)) { const h = t.attrs[k] || 0; c.raise(k, n, false, t); const d = (t.attrs[k] || 0) - h; if (d) (g.attrBack ||= []).push({ u: t.ref, k, n: -d }); } },
      raise: (k, n = 1, over, t = u) => { if (n < 0 && flag(t, 'attrKeep')) { notes.push(`${who(t)}属性不会下降`); return; } const z = raiseAttrs(g, t, { [k]: n }, over); notes.push(...z); },
      attrs: (t = u) => (t.role === 'usurper' ? RULES.usurperAttrs : RULES.servantAttrs).attrs.map(y => ({ k: y.k, n: y.n, lv: (t.attrs || {})[y.k] || 0, max: y.v.length - 1 })), levels: RULES.servantAttrs.levels,
      show: ids => {
        if (!ids.length) return;
        const to = b ? b.groups : aliveGroups(g).filter(y => y.loc === grp.loc).map(y => y.id), cards = ids.map(id => cardSnap(g, id)), t = c.target;
        log(g, `${unitLabel(g, u)}【${a.name}】展示手牌：${cards.map(y => y.name).join('、')}`, to);
        emitEvent(g, 'SHOW_CARDS', { unit: u.ref, name: a.name, target: t && t !== u ? t.ref : undefined, cards }, to);
        c.shown = cards;
      },
      // 展示之后怎么结算的，也播出来：给自己和 t（被展示的对象）看。没写的，自己组会看到结算文字
      outcome: (t, note, ids = []) => { c.told = true; emitEvent(g, 'SHOW_RESULT', { unit: u.ref, name: a.name, target: t.ref, note, shown: c.shown, cards: ids.map(id => cardSnap(g, id)) }, [...new Set([grp.id, grpOfUnit(g, t).id])]); },
      status: (name, n, t = u) => { addStatus(g, t, name, n, grp.id); notes.push(`${who(t)}[${name}]${n > 0 ? '+' : ''}${n}`); },
      paint: (id, color) => { const y = g.cards[id]; if (!y) return; const old = y.name; y.color = color; y.name = BASE_NAME[color] || COLOR_NAME[color]; notes.push(`「${old}」变成「${y.name}」`); },
      forget: id => { const y = u.abilities.find(z => z.id === id); if (!y) return; onLose(g, u, y); u.abilities = u.abilities.filter(z => z !== y); notes.push(`失去【${y.name}】`); fireScript(g, u, 'abLost', b0, { ab: y }); },
      // ---- 替换 / 大奖 ----  地图里还能拿的（f 筛选）/ 随机获取n项 / 本地点大奖 / 从中选一项替换 / 放回去 / 直接装配 / 丢弃 / 两人互换 / 能换下的
      pool: f => g.pool.filter(p => !p.offered && !poolRule(p).noPool && !canGain(g, grp.units.s, p) && (!f || f(p))).map(p => p.pid), take: (n, f) => drawPool(g, n, f), item: pid => offerItem(g, pid),
      prizes: l => prizesAt(g, l || grp.loc).map(z => z.pid), offer: (pids, o) => offerSwap(g, u, a, pids, o), release: (pids, gone) => releaseOffer(g, grp, pids, gone),
      infos: pids => Object.fromEntries(pids.map(p => [p, itemInfo(offerItem(g, p))])), olds: () => swapOlds(g, grp.units.s).map(y => [y.id, itemLabel(y)]),
      edges: () => edgesOf(g), grailNow: () => grailNow(g),
      grab: () => { const A = g.akasha; if (!A || !A.loc || A.carrier || A.loc !== grp.loc) return false; A.carrier = grp.id; A.progress = {}; delete A.secret; notes.push('直接携带了阿克夏之钥'); log(g, `阿克夏之钥在 ${grp.loc} 被人带走了，所有输入魔力的进度清零`); return true; },
      castGrail: l => { const A = g.akasha; if (!A || A.carrier !== grp.id) return; A.carrier = null; A.loc = l; A.progress = {}; A.secret = 1; log(g, `【${a.name}】：阿克夏之钥消失了，被秘密转移到了某个地点`); log(g, `阿克夏之钥被转移到 ${l}`, 'gm'); },
      grailTo: l => { const A = g.akasha; if (A.loc && !A.carrier && A.loc !== l) { A.loc = l; A.progress = {}; fx(g, { type: 'akasha', loc: l }); log(g, `【${a.name}】：阿克夏之钥移动到了 ${l}`); } },
      // 由另一名角色当来源来结算（伤害算那个人造成的）
      via: (w, f) => { if (!w || w.dead) return; const z = scriptCtx(g, w, { id: a.id, name: a.name, type: a.type, sv: {}, cdLeft: 0 }, 'use', b0, { o: {} }); f(z); notes.push(...z.notes); },
      needOf: (y, i, X, lv) => { const s = y.fx.segs[i], d = scriptOf(y) || {}, k = costLv(s.cost, { stage: lv }), x = hasX(k) || !!d.x, r = x ? xRange(g, u, y, b0) : [1, 1], v = d.x ? d.x(scriptCtx(g, u, y, 'x', b0, {})) : X; return { x, fixed: !!d.x, X: v, lo: r[0], hi: r[1], lvs: lvMax(s.cost), colored: !!(k && k.colored), need: costAt(s.cost, v, { stage: lv }) }; }, // 某项能力的消耗是多少
      capUp: name => u.abilities.reduce((n, y) => n + (((scriptOf(y) || {}).capUp || {})[name] || 0), 0), // 能力给的状态上限增减
      offAll: p => { if (p) p.off = p.queue.slice(); }, // 这次攻击不再对任何人结算
      smog: l => { (g.smog ||= []).push({ r: g.round, loc: l }); }, tn: y => ((grp.tn || {})[y.id] || {}).ok === true,
      cards0: (t, z) => t[z].filter(id => g.cards[id] && g.cards[id].kind !== 'burden'),
      eatCards: (t, ids) => { ids = ids.filter(id => t.hand.includes(id) || t.discard.includes(id)); const h = ids.filter(id => t.hand.includes(id)); h.forEach(id => discardCard(t, id)); curseSync(g); if (h.length) fireScript(g, t, 'spentCards', b0, { ids: h }); if (ids.length) notes.push(`${unitLabel(g, t)}的${ids.length}张牌被消耗`); }, // 消耗别人手里的牌
      isLoc: id => isLoc(g.cards[id]), ringed: l => ringBy(g, l), declaredIn: y => y.chose, addStat: (t, stat, n) => applyStat(g, grpOfUnit(g, t), t, stat, n), warState: y => (g.decls || []).some(z => z.to === y.id && z.status === 'await'),
      equip: (pid, o = {}) => { const x = g.pool.find(y => y.pid === pid), z0 = !x && !o.temp && (g.prizes || []).find(y => y.pid === pid && !y.holder); if (z0) { const na = addAbility(g, u, { name: z0.name, body: z0.body, fx: z0.fx, type: z0.type, hr: z0.hr, character: z0.character }); z0.holder = grp.id; na.prizePid = pid; shuffle(g, u.deck); notes.push(`装配了【${z0.name}】`); return na; } if (!x) return null; if (!o.temp) g.pool = g.pool.filter(y => y !== x); const na = addAbility(g, u, { name: x.name, body: x.body, fx: x.fx, type: x.type, hr: x.hr, character: x.character }); if (o.temp) na.tempAb = 1; notes.push(`装配了【${x.name}】${o.temp ? '的临时复制' : ''}`); return na; },
      purge: f => { let n = 0; for (const y of aliveGroups(g)) for (const t of Object.values(y.units)) t.abilities.filter(f).forEach(z => { dropAb(g, t, z); n++; log(g, `${unitLabel(g, t)} 失去了【${z.name}】`, [y.id]); }); const k = g.pool.length; g.pool = g.pool.filter(p => !f(p)); notes.push(`移除了场上${n}项、地图里${k - g.pool.length}项能力`); }, // 从整局游戏里移除
      // 完整卡面信息：all = 公屏，否则只给自己组看
      face: (t, all) => { const to = all ? undefined : [grp.id]; log(g, `【${a.name}】${unitLabel(g, t)} 的卡面：${[t.arch && `范型${t.arch}`, t.cls && `职阶${t.cls}`, `HP ${t.hp}/${t.hpMax}`, `MP ${t.mp}/${t.mpMax}`, `手牌上限${t.handLimit}`, `伤害基准${t.dmg}`, t.role === 'usurper' && `秘钥${t.keys}`].filter(Boolean).join('，')}`, to); t.abilities.forEach(y => log(g, `【${y.name}】${String(y.body || '').replace(/\s*\n\s*/g, ' ')}`, to)); },
      acKeep: n => { u.ac += n; u.acHold = (u.acHold || 0) + n; notes.push(`AC+${n}`); },
      keyGain: n => { const us = grp.units.u; if (us.dead || us.noKeys) return false; us.keys += n; notes.push(`御主获得${n}枚秘钥（现有${us.keys}）`); fireGrp(g, grp, 'keysIn', { n }); return true; },
      lockCards: (ids, t) => { ids.forEach(id => { g.cards[id].lockT = turnKey(g, b); }); if (ids.length) { notes.push(`${who(t)}${ids.length}张手牌本轮不能使用或消耗`); log(g, `【${a.name}】你的${ids.map(id => `「${g.cards[id].name}」`).join('')}本轮不能使用或消耗`, [grpOfUnit(g, t).id]); } },
      toss: id => { const y = u.abilities.find(z => z.id === id); if (!y) return; if (!dropAb(g, u, y)) g.pool.push({ pid: 'p' + (g.nextId++), name: y.name, body: y.body, fx: y.fxExtra || '', type: y.type, hr: y.hr, character: y.character }); notes.push(`丢弃【${y.name}】`); fireScript(g, u, 'abLost', b0, { ab: y }); },
      // ---- 能力失效 ----  abs 还没失效的能力（f 筛选）/ rand 随机n项 / mute 使失效（round|nextRound|battle|phase|turn|nextTurn|strike|game）/ unmute 恢复 / statMute 增伤或减伤失效
      abs: (t, f) => onAbs(t).filter(y => !f || f(y)), rand: (l, n = 1) => shuffle(g, l.slice()).slice(0, n), off: y => isOff(y), mute: (t, l, until) => muteList(g, a, t, l, until || 'round', notes),
      seal: (t, y, until) => { if (!offOn(g, t, y, until ? Object.assign(offEntry(g, t, until, a.id), { seal: 1 }) : { until: 'game', ab: a.id, seal: 1 }, a)) return false; notes.push(`【${y.name}】进入<茧封>`); return true; }, unseal: (t, y) => { offDrop(g, t, y, e => e.seal); notes.push(`【${y.name}】的<茧封>消除了`); },
      statMute: (t, ks, until) => { ks.forEach(k => (t.offSt ||= []).push(Object.assign(offEntry(g, t, until || 'phase', a.id), { k }))); notes.push(`${who(t)}的${ks.map(k => STAT_CN[k]).join('、')}失效`); },
      swapOut: t => tradeAbs(g, u, t, 1, a).forEach(([p, q]) => notes.push(`【${p}】⇄【${q}】`)),
      trade: (t, n) => tradeAbs(g, u, t, n).forEach(([p, q]) => notes.push(`【${p}】⇄【${q}】`)),
      slay: t => { if (!t || t.dead) return; t.lastHitBy = grp.id; t.lastRef = ''; killUnit(g, t, b0); }, win: why => { if (g.phase === 'over') return; g.phase = 'over'; g.winner = grp.id; log(g, `【${a.name}】${why}：${grp.name} 获得本局游戏的胜利！`, 'all'); },
      // ---- 行动阶段 ----
      loc: grp.loc, groups: () => aliveGroups(g), foes: () => aliveGroups(g).filter(y => y !== grp && y.loc === grp.loc), met: () => metNow(g, grp), moves: () => (grp.mv && grp.mv.r === g.round ? grp.mv.n : 0),
      units: l => l.flatMap(y => [y.units.s, y.units.u]).filter(y => !y.dead), grpOf: t => grpOfUnit(g, t), shAt: l => aliveGroups(g).filter(y => y.strongholds.includes(l || grp.loc)), nodes: () => mapOf(g).nodes.map(y => y.id),
      twoWay: l => edgesOf(g).filter(e => e.type === 'two' && (e.a === l || e.b === l)).length,
      ap: (n, y = grp) => { if (!n) return; y.ap = Math.max(0, y.ap + n); notes.push(`${y === grp ? '' : y.name}行动点${n > 0 ? '+' : ''}${n}`); },
      reveal: l => l.forEach(y => { y.revealed = g.round; log(g, `【${a.name}】公开：${y.name} 在 ${shadowAt(g, y) || y.loc}`); }),
      vuln: (n, t) => { t.vuln = { r: g.round, n: vuln(g, t) + n }; notes.push(`${who(t)}本回合受到的伤害+${n}`); },
      // 现在能去哪：way=按规则移动一次（相邻次数、锁链、据点、地点牌）adj=相邻 free=相邻但无视通行方向 sh=自己的据点 all=任意地点
      ways: kind => { if (grp.engaged) return []; const o = { way: () => pursueWays(g, grp), adj: () => adjMoves(g, grp.loc, grp), free: () => freeMoves(g, grp.loc).map(to => ({ to })), sh: () => [...new Set(grp.strongholds)].map(to => ({ to })), all: () => mapOf(g).nodes.map(y => ({ to: y.id })) }[kind]();
        return o.filter(w => w.to !== grp.loc).map(w => [`${kind === 'way' ? w.mode : kind}|${w.to}|${w.card || ''}|${kind === 'way' ? 1 : ''}`, w.to + (w.card ? '（用地点牌）' : '')]); },
      go: v => { const [mode, to, card, count] = String(v).split('|'); if (grp.engaged || !to || to === grp.loc) return; if (card) { if (!locOwner(g, grp, card) || frozenOn(g, g.cards[card])) return; if (!gflag(grp, 'ghost')) locUse(g, grp, card); }
        if (mode === 'adj' && count) { grp.adjUsed = (grp.adjUsed || 0) + 1; grp.adjMoved = grp.adjUsed >= (grp.adjMax != null ? grp.adjMax : 1); }
        grp.mvAb = { r: g.round, s: g.step, n: a.name }; // 因能力产生的移动
        const from = grp.loc; grp.loc = c.loc = to; grp.absorb = 0; akashaSync(g); if (grp.submitted && !RESOLVING) { grp.submitted = null; log(g, '位置变了，这个行动点已提交的行动作废，请重新提交', [grp.id]); }
        fx(g, { type: 'move', group: grp.id, from, to }, [grp.id]); notes.push(`${from} → ${to}`); noteMove(g, grp, from, mode === 'free' ? 'adj' : mode); },
      pull: (y, to = grp.loc, force) => { // 强制别的组移动；noForce 的组不受影响
        if (!y.alive || y.engaged || y.loc === to || (y !== grp && !force && gflag(y, 'noForce'))) return false; const from = y.loc; y.loc = to; y.absorb = 0; akashaSync(g); if (y.submitted && !RESOLVING) y.submitted = null;
        fx(g, { type: 'move', group: y.id, from, to }, [y.id]); log(g, `【${a.name}】：你们被强制移动，${from} → ${to}`, [y.id]); notes.push(`${y.name}被移动到${to}`); noteMove(g, y, from, 'pull'); return true; },
      stash: (ids, t = u) => { ids = ids.filter(id => t.hand.includes(id)); t.hand = t.hand.filter(id => !ids.includes(id)); if (ids.length) { (g.rm ||= []).push(t.ref); rmCount(t, ids.map(id => g.cards[id])); notes.push(`移除了${ids.length}张手牌`); } return ids; }, // 移除，但以后还能拿回来
      nearLocs: (l = grp.loc) => freeMoves(g, l), blocked: l => edgesOf(g).filter(e => e.type === 'block' && (e.a === l || e.b === l)).length, cutOff: l => { const k = mapOf(g).edges.filter(e => e.a === l || e.b === l).map(e => e.a + '|' + e.b); g.cuts = [...new Set((g.cuts || []).concat(k))]; },
      rush: k => { grp.rush = k || true; }, // 这个行动点结束时，对同地点的所有组宣战
      declare: y => { if (grp.encounter && !grp.encounter.targets.includes(y.id)) { grp.encounter.targets.push(y.id); notes.push(`对 ${y.name} 宣战`); } },
      provoke: () => c.foes.forEach(y => { const e = y.encounter; if (!e || y.engaged) return; e.forced = [...new Set((e.forced || []).concat(grp.id))]; e.targets = [...new Set(e.targets.concat(grp.id))]; if (e.others.every(z => e.targets.includes(z))) e.decided = true; log(g, `【${a.name}】视为你们对 ${grp.name} 宣战`, [y.id]); notes.push(`${y.name} 视为对你们宣战`); }),
      scoutable: () => scoutTargets(g, grp.loc, grp.scoutRange, grp).main,
      scout: loc => { { const z = loc !== grp.loc && scoutPin(g, grp) ? '不能侦查其他地点' : smogAt(g, grp, loc); if (z) { notes.push(`侦查 ${loc}：${z}`); return { foes: [], sh: [] }; } } if (gflag(grp, 'eyeScout')) { fireGrp(g, grp, 'eyeScout'); return { foes: [], sh: [] }; } if (gflag(grp, 'oneScout')) { if (scoutOut(g, grp)) { notes.push('这次侦查被【巨目】反制'); return { foes: [], sh: [] }; } scoutAdd(g, grp); } const seen = aliveGroups(g).filter(y => y !== grp && (shadowAt(g, y) || y.loc) === loc && !gflag(y, 'hide')), foes = seen.filter(y => y.loc === loc), sh = aliveGroups(g).filter(y => y !== grp && y.strongholds.includes(loc)), face = new Map(seen.map(y => [y, maskOf(g, grp, y)]));
        grp.intel.push({ r: g.round, s: g.step, loc, units: seen.map(y => face.get(y)).map(y => ({ id: y.id, name: y.name, action: '' })), entered: [], strongholds: sh.map(y => shSeen(y, loc)) }); sh.forEach(y => { grp.known[y.id + '@' + loc] = true; });
        fx(g, { type: 'scout', group: grp.id, loc, found: seen.length }, [grp.id]); notes.push(`侦查 ${loc}：${seen.map(y => face.get(y).name).join('，') || '没有人'}；${sh.length ? '据点：' + sh.map(y => shName(y, loc)).join('，') : '没有别人的据点'}`);
        fireGrp(g, grp, 'scouted', { loc, foes, seen: foes, sh, saw: false, byScript: true }); sh.forEach(y => fireGrp(g, y, 'shSpied', { by: grp, loc })); foes.forEach(y => fireGrp(g, y, 'spied', { by: grp, loc })); return { foes, sh }; },
      raze: loc => { const n = shSum(razeAt(g, grp, loc)); if (n) notes.push(`拆除了 ${loc} 的 ${n} 个据点`); return n; },
      unbuild: (loc, one) => { const n = dropSh(grp, loc, one); if (n) { notes.push(`${loc} 的${n > 1 ? `${n}处` : ''}据点被摧毁`); razed(g, grp, loc, n, null); } return n; },
      homes: () => [...new Set(grp.strongholds)].filter(l => shAt(grp, l).cap > 0), // 据点满了时可以腾出来的
      // 建据点。已满时返回 false，要先选一处摧毁（drop）；temp=临时据点，不占上限，回合结束消失；again=这里已经有自己的据点也再建一处
      build: (o = {}, drop) => { const loc = o.loc || grp.loc; if (grp.strongholds.includes(loc) && !o.again) return true; if ((g.hell || []).includes(loc)) { notes.push(`${loc} 有[雷虐炼狱]，无法建立据点`); return false; } if (!o.temp && !o.free && !drop && shCount(grp) >= shCap(grp)) return false;
        if (drop && shCount(grp) >= shCap(grp) && !c.unbuild(drop, 'cap')) return false; grp.strongholds.push(loc); if (o.temp) (grp.shTemp ||= []).push(loc); if (o.free) (grp.shFree ||= []).push(loc); notes.push(`在 ${loc} 建立了${o.temp ? '临时' : ''}据点`); fireGrp(g, grp, 'built', { loc }); return true; },
      shCount: () => shCount(grp),
      die: (t = u, by = null) => { t.lastHitBy = by; killUnit(g, t, b0); },
      charge: (n, y = a) => { if (n > 0 && ((y.sv && y.sv.noCh === g.round) || (y !== a && (rawScript(y) || {}).ownCh))) return; const s = y.fx && y.fx.segs.find(z => z.charge), m = s ? c.chMax(y) : 99, k = Math.max(0, Math.min(m, (y.charge || 0) + n)) - (y.charge || 0); if (k) { y.charge = (y.charge || 0) + k; notes.push(`充能${k > 0 ? '+' : ''}${k}（${y.charge}/${m}）`); } },
      // ---- 衍生牌 ----  o.to: hand（默认）/ deck；o.unit 给谁
      put: (ids, o = {}) => { const t = o.unit || u; ids = ids.filter(Boolean); if (!ids.length || t.dead) return []; const made = ids.filter(id => g.cards[id].gen && !g.cards[id].was).length; ids.forEach(id => { if (g.cards[id].gen) g.cards[id].was = 1; });
        if (o.to === 'discard') t.discard.push(...ids); else if (o.to === 'deck' && ids.some(id => faded(g, t, g.cards[id]))) { t.discard.push(...ids); notes.push('具有[临时]或[抹消]的牌不能洗入牌堆，放进弃牌堆'); } else if (o.to === 'deck') { t.deck.push(...ids); t.deck = shuffle(g, t.deck); } else { t.hand.push(...ids); fx(g, { type: 'draw', unit: t.ref, cards: ids }, [t.ref.split(':')[0]]); if (g.phase !== 'starting') fireScript(g, t, 'gotCards', b0, { ids }); }
        const n = {}; ids.forEach(id => { const k = g.cards[id].name; n[k] = (n[k] || 0) + 1; }); notes.push(`${who(t)}${Object.entries(n).map(([k, v]) => `「${k}」${v > 1 ? '×' + v : ''}`).join('')}${o.to === 'deck' ? '洗入牌堆' : o.to === 'discard' ? '加入弃牌堆' : '加入手牌'}`); if (made && t === u) fireScript(g, u, 'added', b0, { n: made }); return ids; },
      mint: (color, n, o) => c.put(Array.from({ length: n }, () => mkCard(g, Object.assign({ kind: 'base', gen: true, color, name: BASE_NAME[color] || colorLabel(color) }, o && o.card))), o),
      token: (name, n, o) => { const d = rawScript(a).tokens[name]; return c.put(Array.from({ length: n }, () => mkCard(g, Object.assign({ kind: 'token', abilityId: a.id, gen: true, name, color: d.color, text: d.text || '' }, d.mark))), o); },
      burst: (t, ks) => ks.forEach(k => { const st = (t.statuses || {})[k], d = st && st.n > 0 && SC.status && SC.status(k), h = d && (d.roundEnd ? 'roundEnd' : 'turnEnd'); if (d && d[h] && !t.dead) runHook(g, t, { id: 'st:' + k, name: `[${k}]`, sv: st.sv || (st.sv = {}), cdLeft: 0, src: st.src }, h, b0, {}, d[h]); }), // 让层数状态立刻结算一次
      clone: (ids, o = {}) => c.put(ids.map(id => mkCard(g, Object.assign(clone(g.cards[id]), { gen: true }, o.card))), o),
      fetch: (f, n = 1) => { if ((u.noDraw === g.round && g.phase !== 'end') || drawShut(g, u)) return []; const ids = u.deck.filter(id => f(g.cards[id])).slice(0, n); u.deck = u.deck.filter(id => !ids.includes(id)); return c.put(ids); },
      mustDiscard: n => { (grp.mustDiscard ||= {})[u.role === 'servant' ? 's' : 'u'] = n; },
      remove: () => { onLose(g, u, a); u.abilities = u.abilities.filter(y => y !== a); notes.push('移除了这项能力'); fireScript(g, u, 'abLost', b0, { ab: a }); },
      strike: (color, t, o) => { // 视为对目标进行一次无消耗的攻击：等当前攻击结算完再打
        const raw = [].concat(t).filter(y => y && !y.dead && !warded(g, y, a, u) && !(y.role === 'usurper' && duelOn(g, u)));
        const ts = o && o.ordinary && !o.aoe && !o.canHitU && u.role === 'servant'
          ? raw.filter(y => y.role !== 'usurper' || grpOfUnit(g, y) === grp || grpOfUnit(g, y).units.s.dead || raw.includes(grpOfUnit(g, y).units.s))
          : raw;
        if (!ts.length) return; const what = `视为对${ts.map(y => unitLabel(g, y)).join('、')}进行一次${colorLabel(color)}攻击`;
        if (!b && ['lobby', 'starting', 'over'].includes(g.phase)) { log(g, `GM请结算：${grp.name}【${a.name}】${what}`, 'gm'); return; }
        (b && !(o && o.far) ? (b.queue ||= []) : (g.fieldQueue ||= [])).push(Object.assign({ from: u.ref, to: ts.map(y => y.ref), ab: a.id, color, canHitU: !!(o && o.aoe) || (!(o && o.card) && ts.length > 1 && ts.every(y => y.role !== 'usurper' || ts.includes(grpOfUnit(g, y).units.s) || grpOfUnit(g, y).units.s.dead)) }, o)); notes.push(what);
      },
      volley: (w, color, t, o) => { (g.fieldQueue ||= []).push(Object.assign({ from: w.ref, to: [t.ref], ab: '', virt: a.name, color, self: true, far: true }, o)); }, // 视为 w 对 t 进行一次攻击（战斗外，可以是同组）
      struckBy: (w, color, o) => { if (!b || !w || w.dead) return; (b.queue ||= []).push(Object.assign({ from: w.ref, to: [u.ref], ab: '', virt: a.name, color }, o)); notes.push(`${unitLabel(g, w)}视为对你进行一次${colorLabel(color)}攻击`); }, // 视为别人对自己攻击
      extra: (t, o) => { const p = c.p; if (!p || p.type !== 'respond' || !t || t.dead || p.queue.includes(t.ref)) return false; if (u.role === 'servant' && t.role === 'usurper' && !p.aoe && !(o && o.canHitU) && !grpOfUnit(g, t).units.s.dead) return false; p.queue.push(t.ref); notes.push(`额外指定${unitLabel(g, t)}为目标`); return true; }, // 攻击发起后多指定一个目标
      ban: o => { (g.bans = (g.bans || []).filter(z => banLive(g, z))).push(Object.assign({ ab: a.id }, o)); }, // 这项能力发起的攻击结算期间：key/free/style = true（所有人）或 [组id…] 不能用秘钥/[自由]能力/战术风格与反制
      hurt: (n, t = u, type = 'normal', noSrc, resume) => { // 直接造成一次伤害（不是攻击，不吃增伤）
        if (!ok(t, n)) return;
        if (!resume && type !== 'loss' && offerBlunt(g, t, b0, { n, type, from: u.ref, noSrc, skill: a.id, name: a.name, ng, floor, many })) return;
        if (resume) { ng = resume.ng; floor = resume.floor; many = resume.many; }
        if (t !== u && !noSrc) type = fireScript(g, u, 'hurtType', b0, { t, first: true }) || type;
        if (t === u && !noSrc && type !== 'loss' && flag(u, 'selfBlunt')) type = 'blunt'; if (flag(t, 'allTrue')) type = 'true'; if (flag(t, 'allLoss')) type = 'loss'; if (resume?.blunt) type = 'blunt';
        if (type === 'loss') { if (t !== u) { t.lastHitBy = grp.id; t.lastRef = u.ref; } c.last = { hp: loseHp(g, t, n, b0), type }; return; }
        if (type === 'true') n += world(g, 'wTrue', { t, w: u, st: /^st:/.test(a.id) });
        n = Math.max(0, n + vuln(g, t) + (t !== u && !noSrc ? world(g, 'wHurt', { t, w: u }) : 0) - sum1(g, t, 'hurtDown', b0, { from: noSrc ? null : u, dtype: type, n, skill: a.id }) - (t !== u && !noSrc ? sum1(g, u, 'harmDown', b0, { t, n, dtype: type }) : 0)); if (!n) return;
        const before = t.hp, d = applyDamage(g, t, n, 0, type, { forceBlunt: resume?.blunt, noGuard: ng, from: noSrc ? null : u, dr: noSrc ? 0 : world(g, 'wDr', { t, w: u }) }); type = d.type || type; c.last = d; if (floor && t.hp < floor) { const k = Math.min(d.hp, floor - t.hp); t.hp += k; d.hp -= k; }
        damageEvent(g, t, d);
        notes.push(`${t === u ? '自己' : unitLabel(g, t)}受到${d.hp}点${DMG_TYPES[type].n}`); if (d.prevented) return;
        soulPress(g, turnB(g, t, b0), t);
        fireScript(g, t, 'struck', b0, { t, from: noSrc ? null : u, dmg: d.hp, dtype: type, reduced: d.reduced, absorbed: d.absorbed, skill: a.id }); if (!(d.hp > 0)) return;
        if (a.src && noSrc && t === u && a.src !== grp.id) { const y = G(g, a.src); if (y) for (const k of ['s', 'u']) (g.stLate ||= []).push([y.units[k].ref, t.ref, a.name, d.hp]); }
        if (t !== u) { recordHit(g, u, t, d.hp, type, b0); if (!noSrc) groupDamage(g, u, t, d.hp); t.lastHitBy = grp.id; t.lastRef = u.ref; } else { const tr = trkRound(g, u), tt = trkTurn(g, u, b); tr.taken += d.hp; tr.hurt++; tt.taken += d.hp; tt.hurt++; }
        fireScript(g, t, 'drop', b0, { n: d.hp, kind: 'dmg', self: t === u && !noSrc });
        if (!(hook === 'hit' && t === c.t)) dropCheck(g, t, before, b0, { from: noSrc ? null : u });
        const hx = { t, from: noSrc ? null : u, dmg: d.hp, dtype: type, skill: a.id, many };
        if (t.hp > 0) fireScript(g, t, 'hurt', b0, hx);
        if (t !== u && !noSrc) { const m = grp.units[u.role === 'servant' ? 'u' : 's']; fireScript(g, u, 'harm', b0, hx); if (m && !m.dead) fireScript(g, m, 'mateHit', b0, hx); } // 无来源伤害不算你造成的，但致死仍算你击杀
      },
      wound: (n, t) => { if (!t || t.dead || !(n > 0)) return; const h = t.hp; t.hp -= n; damageEvent(g, t, { before: h, hp: n, type: 'true' }); t.byLoss = false; t.lastHitBy = grp.id; t.lastRef = u.ref; recordHit(g, u, t, n, 'true', b0); notes.push(`${unitLabel(g, t)}受到${n}点真实伤害（不触发效果）`); log(g, `${unitLabel(g, t)} 受到${n}点真实伤害，HP ${t.hp}/${t.hpMax}`, [grpOfUnit(g, t).id]); dropCheck(g, t, h, b0, { from: u, mute: true }); }, // 不触发对方任何效果的真实伤害
      hurtAll: (l, n, type, min, noGuard) => { many = l.length > 1; floor = min || 0; ng = !!noGuard; l.forEach(t => c.hurt(n, t, type)); many = false; floor = 0; ng = false; }, // min：最多把HP打到几
      heal: (n, t = u) => { if (!ok(t, n)) return; if (t !== u && t.role && grpOfUnit(g, t) === grp && flag(t, 'noMateHeal')) { notes.push(`${who(t)}不能由队友回复HP`); return; } if (flag(t, 'rose') && !roseOk(a)) { roseBank(g, t, healAmt(g, t, n), notes); return; } n = healAmt(g, t, n); const h = t.hp; t.hp = Math.min(t.hpMax, t.hp + n); if (t.hp > h) { notes.push(`${who(t)}回复${t.hp - h}HP`); healed(g, t, t.hp - h, u, a); } },
      mp: (n, t = u) => { if (!ok(t, n) || t.noMpR === g.round || !(n = mpGain(g, t, n))) return; const h = t.mp; t.mp = Math.min(t.mpMax, t.mp + n); if (t.mp > h) notes.push(`${who(t)}回复${t.mp - h}MP`); },
      extraMp: (n, t = u, temp) => { if (!ok(t, n) || !(n = gainX(g, t, n, temp))) return; notes.push(`${who(t)}${temp ? '临时' : ''}额外MP+${n}`); },
      loseMp: (n, t = u) => { if (!ok(t, n)) return; if (t !== u && grpOfUnit(g, t) !== grp && flag(t, 'noMpLoss')) { notes.push(`${who(t)}不受失去MP的效果影响`); return; } const k = Math.min(t.mp, n); t.mp -= k; if (k) { const tr = trkRound(g, t); tr.mpLost = (tr.mpLost || 0) + k; notes.push(`${who(t)}流失${k}MP`); fireScript(g, t, 'lostMp', b0, { n: k }); fireAll(g, 'anyLostMp', { t, n: k }); } },
      drawIds: (n, t = u, upto) => { const k = ok(t, n) ? draw(g, t, n, upto) : 0; if (!k) return []; const ids = t.hand.slice(-k); fx(g, { type: 'draw', unit: t.ref, cards: ids }, [t.ref.split(':')[0]]); notes.push(`${who(t)}抽了${k}张`); if (t !== u) fireScript(g, t, 'gaveDraw', b0, { by: u, n: k }); return ids; },
      draw: (n, t = u) => c.drawIds(n, t).length,
      ac: (n, t = u) => { if (!ok(t, n)) return; if (flag(t, 'rose') && !roseOk(a)) { roseBank(g, t, n, notes); return; } if (t === u && flag(u, 'acDouble')) n *= 2; t.ac += n; notes.push(`${who(t)}AC+${n}`); },
      stat: (stat, n, until, t = u) => {
        if (stat === 'hpMax' && n > 0 && flag(t, 'noHpMax')) { notes.push(`${who(t)}HP上限+${n}没有加上，${capShut(t)}`); return; }
        if (!t || t.dead || aloof(t) || (stat === 'actions' && n < 0 && grpOfUnit(g, t) !== grp && flag(t, 'noActLoss'))) return; applyStat(g, grpOfUnit(g, t), t, stat, n, 0);
        if (until === 'thisPhase') until = g.phase === 'battle' ? 'battleEnd' : 'ph:' + PH(g.phase); // 本阶段结束
        if (until === 'keep') { /* 永久，失去能力也不收回 */ } else if (until) (t.tmpStats ||= []).push({ stat, n, until, src: a.name }); else if (t === u) (a.statApplied ||= []).push({ stat, n }); else if (t === c.mate) (a.mateApplied ||= []).push({ stat, n });
        notes.push(`${who(t)}${STAT_CN[stat]}${n > 0 ? '+' : ''}${n}`);
      },
      lose: (n, t = u) => { g.lossBy = a.src && a.src !== grp.id ? a.src + ':s' : u.ref; try { c.lose0(n, t); } finally { delete g.lossBy; } },
      lose0: (n, t) => {
        if (!ok(t, n)) return;
        if (hook === 'hit' && t === c.t) { const k = Math.max(0, n - lossCut(g, t, b0)); damageEvent(g, t, { before: t.hp, hp: k, type: 'loss' }); t.hp -= k; t.byLoss = true; notes.push(`${who(t)}流失${k}HP`); fireScript(g, t, 'drop', b0, { n: k, kind: 'loss' }); return; } // 紧接着的命中流程会判断濒死
        notes.push(`${who(t)}流失${loseHp(g, t, n, b0)}HP`);
      },
      cutMax: (n, t) => { if (!ok(t, n)) return; t.hpMax = Math.max(1, t.hpMax - n); t.hp = Math.min(t.hp, t.hpMax); notes.push(`${who(t)}HP上限-${n}`); },
      actions: n => { if (!b || b.over || !n || (curGroup(g, b) || {}).id !== grp.id) return; b[u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft'] += n; notes.push(`动作+${n}`); if (n > 0) fireScript(g, u, 'gotAct', b0); },
    }, x);
    if (SC && u.ref && ['use', 'then'].includes(hook) && !/^st:/.test(a.id || '') && anyLock(g)) for (const [k, r] of [['heal'], ['mp'], ['extraMp'], ['ac'], ['drawIds', []]]) { const f = c[k]; c[k] = (n, t = u, ...z) => { if (lockCut(t, u)) { notes.push(`[空间封锁]：对${unitLabel(g, t)}不生效`); return r; } return f(n, t, ...z); }; }
    if (SC && u.ref && aliveGroups(g).some(y => anyLock(g) && ['use', 'then'].includes(hook) || ['s', 'u'].some(k => y.units[k] !== u && y.units[k].abilities.some(z => (scriptOf(z) || {}).ward)))) for (const [k, i, r] of [['hurt', 1], ['lose', 1], ['loseMp', 1], ['drop', 1, []], ['discard', 1, false], ['vuln', 1], ['cutMax', 1], ['status', 2], ['mute', 0], ['slay', 0], ['stat', 3], ['curse', 1]]) { // 有人不受这项能力影响
      const f = c[k]; c[k] = (...z) => { const t = z[i]; if (t && t.ref && warded(g, t, a, u)) { notes.push(`对${unitLabel(g, t)}不生效`); return r; } return f(...z); }; }
    const m = c.m;
    if (m) for (const [k, t] of [['bonus', '增伤'], ['base', '伤害基准'], ['flat', '伤害'], ['diff', '响应难度'], ['dr', '减伤']]) c[k] = n => { if (n) { m[k] += n; if (k === 'bonus' && n > 0) (m.by ||= {})[a.id] = 1; notes.push(`${t}${n > 0 ? '+' : ''}${n}`); } };
    if (m) { c.type = t => { m.type = t; notes.push(`视为${DMG_TYPES[t].n}`); }; c.prevent = () => { m.prevent = true; notes.push('防止了这次伤害'); };
      c.bonusMul = n => { m.bonusMul *= n; notes.push(n ? `增伤×${n}` : '不计入增伤'); }; c.noDr = () => { m.noDr = true; notes.push('无视减伤'); }; c.noAc = () => { m.noAc = true; notes.push('无视AC'); };
      c.sure = () => { m.sure = true; notes.push('无法被响应'); }; c.noRainbow = () => { m.noRainbow = true; notes.push('不能用万色牌响应'); }; c.min = n => { m.min = n; };
      c.setDiff = n => { m.setDiff = n; notes.push(`响应难度变为${n}`); }; c.maxDiff = n => { m.maxDiff = n; }; c.ordinary = () => { x.s.ordinary = true; x.p.ordinary = true; }; }
    return c;
  }
  function runHook(g, u, a, hook, b, x, fn, noCd) { // noCd：衍生牌已经在手里了，能力进CD也照样能用
    const def = scriptOf(a); const f = fn || (def && def[hook]);
    if (!f || (def && def.cd && a.cdLeft > 0 && hook !== 'then' && !noCd)) return undefined;
    const c = scriptCtx(g, u, a, hook, b, x); const r = f(c); if (c.notes.length && u.ref && !/^st:/.test(a.id)) abSeen(g, u, a.id);
    if (c.notes.length) { const z = b && b.groups ? b : liveBattle(g, c.grp), to = hook === 'use' || !u.ref || !z || z.field || shyAb(a) ? [] : showAb(g, u, a, z.groups, 'on', z); log(g, `${unitLabel(g, u)}【${a.name}】：${c.notes.join('，')}`, [c.grp.id].concat(to), to.length ? { own: [c.grp.id], pub: `${unitLabel(g, u)} 触发【${a.name}】` } : null); }
    if (c.shown && c.notes.length && !c.told) emitEvent(g, 'SHOW_RESULT', { unit: u.ref, name: a.name, note: c.notes.join('，'), shown: c.shown }, [c.grp.id]);
    if (g.stLate) { const l = g.stLate; delete g.stLate; for (const [w, t, st, dmg] of l) if (!U(g, t).dead) fireScript(g, U(g, w), 'stHurt', b, { t: U(g, t), st, dmg }); } // 状态结算完，再触发给出状态的人
    return r;
  }
  const stNull = (g, u) => { if (!SC || !g.stNulls) return false; const y = grpOfUnit(g, u); return !!y && aliveGroups(g).some(z => z.loc === y.loc && gflag(z, 'stNull')); }; // 当前地点的层数状态视为无效果
  function stSync(g) { // 层数给的常驻数值也跟着收回 / 恢复
    if (!SC) return; g.stNulls = aliveGroups(g).some(z => gflag(z, 'stNull')) || undefined; if (!g.stNulls && !g.stOffs) return; g.stOffs = undefined;
    for (const y of aliveGroups(g)) for (const u of Object.values(y.units)) { const z = stNull(g, u); for (const [name, st] of Object.entries(u.statuses || {})) { const d = statusDef(g, name), off = st.off || 0, want = z ? st.n : 0; if (!d.mods || off === want) { if (off) g.stOffs = 1; continue; } statusMods(u, d, off - want); if (want) { st.off = want; g.stOffs = 1; } else delete st.off; } }
  }
  // 依次触发一个角色所有能力的某个钩子；x.first = 第一个给出结果的就停
  function fireScript(g, u, hook, b, x) {
    let r; if (!SC || !u || u.dead) return r;
    if (x && ['hurt', 'struck', 'resp', 'discards'].includes(hook)) for (const k of ['from', 'by']) if (x[k] && x[k].ref && x[k] !== u && grpOfUnit(g, x[k]) !== grpOfUnit(g, u) && flag(x[k], 'noTrace')) x = Object.assign({}, x, { [k]: null }); // noTrace：别组的效果不能把他当作来源
    for (const a of u.abilities.slice()) {
      const v = runHook(g, u, a, hook, b, x);
      if (v !== undefined && v !== false) { r = typeof r === 'number' && typeof v === 'number' ? r + v : v; if (x && x.first) return r; }
      if (u.dead) break;
    }
    // 层数状态的脚本（SGScripts 里 ST('状态名', {钩子})）：身上有层数就触发，计数放在状态自己身上
    if (SC.status && u.statuses && !u.dead && !stNull(g, u)) for (const name of Object.keys(u.statuses)) {
      const st = u.statuses[name], def = st && st.n > 0 && SC.status(name); if (!def || !def[hook]) continue;
      const v = runHook(g, u, { id: 'st:' + name, name: `[${name}]`, sv: st.sv || (st.sv = {}), cdLeft: 0, src: st.src }, hook, b, x, def[hook]);
      if (v !== undefined && v !== false) r = typeof r === 'number' && typeof v === 'number' ? r + v : v;
      if (u.dead) break;
    }
    if (hook === 'after' && x.s && x.s.card) songNote(g, u, [noteCol(g, x.s.card, x.s.cardColor)], b); else if (hook === 'resp' && x.cards) songNote(g, u, x.cards.map(id => noteCol(g, id)), b); else if (hook === 'spentCards') songNote(g, u, x.ids.map(id => noteCol(g, id)), b);
    if (SC && ['after', 'resp', 'spentCards'].includes(hook)) { const ids = hook === 'after' ? [x.s && x.s.card].filter(Boolean) : hook === 'resp' ? x.cards || [] : x.ids; if (ids.length) fireAll(g, 'anyCards', { w: u, ids, how: hook }); }
    if (hook === 'drop' && x && x.kind === 'dmg' && x.n > 0 && SC) fireAll(g, 'anyDmg', { t: u, n: x.n }); // 任何人受到伤害后
    if (hook === 'drop') { const y = grpOfUnit(g, u), m = y && y.units[u.role === 'servant' ? 'u' : 's']; if (m && !m.dead) fireScript(g, m, 'mateDrop', b, x); } // 同组另一名角色HP减少后
    if (hook === 'hurt') { const y = grpOfUnit(g, u), m = y && y.units[u.role === 'servant' ? 'u' : 's']; if (m && !m.dead) fireScript(g, m, 'mateHurt', b, x); }
    return r;
  }
  // [圣咏槽]：grp.song 最多3个音符；依次符合某项能力的〖奏鸣〗就发动并清空，没发动就按顺序顶替。双色牌、万色牌的音符算它的任意一种颜色
  const noteCol = (g, id, col) => { const y = g.cards[id]; return y && y.kind === 'ability' && (rawScript(abilityOfCard(g, y)) || {}).songAny ? 'any' : col || (y || {}).color; }; // songAny：这张牌的音符可以当任意颜色
  function songNote(g, u, cols, b) {
    const grp = grpOfUnit(g, u), abs = () => ['s', 'u'].map(k => grp.units[k]).filter(t => !t.dead).flatMap(t => t.abilities.filter(a => (scriptOf(a) || {}).song).map(a => [t, a])); if (!abs().length) return;
    for (const col of cols) {
      if (!col || col === 'white' || col === 'unknown') continue;
      const l = grp.song = (grp.song || []).concat(col).slice(-3), fit = (c, k) => c === 'any' || (c === 'rainbow' ? ['r', 'g', 'b'] : colorSet(c)).includes({ r: 'r', g: 'g', b: 'b', k: 'black', n: 'none' }[k]);
      const on = abs().filter(([, a]) => { const z = scriptOf(a).song; return l.length === 3 && typeof z === 'string' && !(scriptOf(a).songCd && a.cdLeft > 0) && [...z].every((k, i) => fit(l[i], k)); }); if (!on.length) continue;
      grp.song = []; for (const [t, a] of on) { const d = scriptOf(a); if (d.songCd) a.cdLeft = d.songCd; runHook(g, t, a, 'sung', b, {}, d.sung, true); }
      for (const k of ['s', 'u']) fireScript(g, grp.units[k], 'songClear', b);
    }
  }
  // 全场常驻：在场任意角色的能力对所有攻击 / 伤害的加减（wBonus 增伤、wDr 减伤、wBurn [烧伤]伤害）
  const world = (g, hook, x) => { if (!SC) return 0; let n = 0; for (const y of aliveGroups(g)) for (const k of ['s', 'u']) { const t = y.units[k]; if (!t.dead && t.abilities.some(a => (scriptOf(a) || {})[hook])) n += +fireScript(g, t, hook, null, x) || 0; } return n; };
  // 不受影响：warded(谁, 哪项能力, 谁的能力) —— 能力写 ward:(g,我,这项能力,目标,对方的能力) => true
  const duelOn = (g, t) => !!t.duelB && g.battles.some(b => b.id === t.duelB && !b.over); // 【决斗时间！】：不能攻击御主，也不能成为御主能力或卡牌的目标
  const locked = u => !!(u && u.statuses && (u.statuses['空间封锁'] || {}).n > 0), lockCut = (t, by) => !!t && !!by && t !== by && locked(t) !== locked(by), anyLock = g => (g.groups || []).some(y => y.alive && (locked(y.units.s) || locked(y.units.u)));
  const warded = (g, t, ab, by) => { if (!SC || !t || !ab || !by) return false; if ((g.shun || []).some(z => shunOn(g, z) && z.w === by.ref && z.t === t.ref)) return true; if (!/^st:/.test(ab.id || '') && lockCut(t, by)) return true; const y = grpOfUnit(g, t), z = grpOfUnit(g, by); if (!y || !z) return false; if (by.role === 'usurper' && duelOn(g, t)) return true; if (y === z) return by !== t && flag(t, 'aloof'); return ['s', 'u'].some(k => { const o = y.units[k]; return !o.dead && o.abilities.some(a => { const d = scriptOf(a); return !!(d && d.ward && d.ward(g, o, a, t, ab, by)); }); }); };
  // 花掉动作后
  const acted = (g, grp, u, b, n) => { if (!SC || !(n > 0)) return; fireScript(g, u, 'acted', b, { n }); const m = grp.units[u.role === 'servant' ? 'u' : 's']; if (m && !m.dead) fireScript(g, m, 'mateActed', b, { n }); };
  function fireAll(g, hook, x) { if (!SC) return; for (const grp of aliveGroups(g)) for (const k of ['s', 'u']) { if (g.phase === 'over') return; fireScript(g, grp.units[k], hook, liveBattle(g, grp), x); } }
  const hasAcu = a => /\[奇穴[-－—]/.test((a && a.body) || '');
  function acuOn(g, u, a) {
    if (!a || a.acu) return; a.acu = 1; const grp = grpOfUnit(g, u), m = a.body.match(/\[奇穴[-－—]([^\]]+)\]/), d = rawScript(a);
    log(g, `${unitLabel(g, u)}【${a.name}】的奇穴${m ? `「${m[1]}」` : ''}激活了`, [grp.id]); if (d && d.acu) runHook(g, u, a, 'acu', liveBattle(g, grp), {}, d.acu, true);
  }
  // 本组首次用掉最后一划令咒或成功吸收残灵：选一项带奇穴的能力激活，整局一次
  function acuOpen(g, grp) {
    const u = grp.units.s; if (!SC || grp.acuDone || u.dead) return; const l = u.abilities.filter(a => hasAcu(a) && !a.acu); if (!l.length) return;
    grp.acuDone = 1; if (l.length === 1) { acuOn(g, u, l[0]); return; }
    scriptCtx(g, u, l[0], 'acu', liveBattle(g, grp), {}).ask('#acu', { name: '奇穴', opts: l.map(a => [a.id, `${a.hr ? '★' : ''}【${a.name}】`]), infos: Object.fromEntries(l.map(a => [a.id, { type: a.type === 'noble' ? 'noble' : 'skill', hr: a.hr, loc: '', who: a.character || '', body: a.body }])), text: '选择一项能力，激活它的奇穴', ai: [(l.find(a => scriptOf(a)) || l[0]).id] });
  }
  // fear：同地点的其他组不能侦查别处，离开要弃3张手牌（anyMoved 里弃），不够就不能走
  const smogAt = (g, y, l) => ((g.smog || []).some(z => z.r === g.round && z.loc === l && y.loc !== l) ? '此处被黑瘴笼罩，你什么都看不到' : (g.smog || []).some(z => z.r === g.round && z.loc === y.loc && l !== y.loc) ? '你被黑瘴笼罩，无法侦查其他地点' : ''); // 【黑瘴】
  const scoutPin = (g, y) => y.scoutPin === g.round; // 【暗魇】：本回合不能侦查所在地点以外的地点
  const feared = (g, grp) => !!SC && aliveGroups(g).some(o => o !== grp && o.loc === grp.loc && gflag(o, 'fear'));
  const leaveCost = (g, grp) => Math.max(feared(g, grp) ? 3 : 0, g.toll && g.toll.r === g.round && g.toll.l.includes(grp.loc) ? 2 : 0); // g.toll：本回合离开这些地点要弃两张
  const fearStop = (g, grp) => leaveCost(g, grp) > 0 && ['s', 'u'].reduce((n, k) => n + (grp.units[k].dead ? 0 : grp.units[k].hand.filter(id => !noUse(g.cards[id]) && !frozenOn(g, g.cards[id])).length), 0) < leaveCost(g, grp);
  const FEAR = (g, grp) => `能力写明：离开当前地点要弃置至少${leaveCost(g, grp) === 2 ? '两' : '三'}张手牌，你们的手牌不够`;
  const keyBar = (g, t) => lockCut(t, grpOfUnit(g, t).units.u) || flag(t, 'noKeyOn') || (!!t.noKeyP && t.noKeyP === g.round + PH(g.phase)) || (!!t.noKeyT && t.noKeyT === turnKey(g, turnB(g, t, null))); // 不能成为秘钥（令咒）的目标：noKeyOn 一直 / noKeyP 本阶段
  // 与 mpTax 的角色交战的幻身，每次回复MP少1点
  const mpGain = (g, t, n) => { if (SC && t.ref && n > 0 && flag(t, 'mpToCard')) { fireScript(g, t, 'mpIn', null, { n: Math.min(n, Math.max(0, t.mpMax - t.mp - mpCards(g, t).length)) }); return 0; } if (SC && t.ref && n > 0 && flag(t, 'noMpUp')) return 0; if (!SC || !t.ref || t.role !== 'servant' || !(n > 0)) return n; const y = grpOfUnit(g, t), b = liveBattle(g, y); return b ? Math.max(0, n - b.groups.filter(id => id !== y.id && G(g, id).alive && gflag(G(g, id), 'mpTax')).length) : n; };
  const mpCards = (g, u) => (SC && flag(u, 'mpToCard') ? u.hand.filter(id => (g.cards[id] || {}).asMp && !frozenOn(g, g.cards[id])) : []), mpAll = (g, u) => u.mp + u.extraMp + mpCards(g, u).length; // 【魔力】：1张顶1MP
  const keyAim = (g, grp, t) => { if (SC) fireAll(g, 'keyAim', { t, y: grp }); }; // 有角色成为秘钥目标
  const pourNeed = (g, grp) => Math.max(1, akashaNeed(g) - ['s', 'u'].reduce((n, k) => n + (grp.units[k].dead || !SC ? 0 : grp.units[k].abilities.reduce((x, a) => x + ((scriptOf(a) || {}).pourCut || 0), 0)), 0));
  const keysOut = (g, grp, n, how) => {
    if (how === 'use') emitEvent(g, 'KEY_USED', { group: grp.id, unit: grp.units.u.ref, count: n, keys: grp.units.u.keys }, [grp.id]);
    grp.keysSpent = (grp.keysSpent || 0) + n; fireGrp(g, grp, 'keysOut', { n }); if (SC && n > 0) fireAll(g, 'anyKeys', { n, y: grp, how: how || 'pay' }); if (n > 0 && grp.units.u.keys <= 0) acuOpen(g, grp); }; // 本组使用或消耗了令咒
  // 能力自己的牌 / 能力自己发起的攻击：只触发所属能力的 card / own 钩子
  function fireOwn(g, u, aid, set, hook, b, x, card) {
    const a = u && !u.dead && aid && (u.abilities.find(y => y.id === aid) || (u.loan || {})[aid]); const def = scriptOf(a);
    const bag = (card && card.kind === 'token' && def && def.tokens && def.tokens[card.name]) || (def && def[set]), f = bag && bag[hook];
    if (f) runHook(g, u, a, hook, b, x, f, !!(def.tokens && bag === def.tokens[(card || {}).name]));
  }
  const fireSc = (g, u, s, hook, b, x) => { if (s && s.abId) fireOwn(g, u, s.abId, s.card ? 'card' : 'own', hook, b, x, g.cards[s.card]); };
  const fireCard = (g, u, id, hook, b, x) => fireOwn(g, u, (g.cards[id] || {}).abilityId, 'card', hook, b, x, g.cards[id]);
  // 攻击付费前：脚本可以免掉动作或MP。付不起时把“每轮首次”之类的计数退回去
  function scriptCost(g, grp, u, b, s) {
    if (!SC) return () => {};
    const owners = ['s', 'u'].map(k => grp.units[k]).filter(x => !x.dead);
    const keep = owners.flatMap(x => x.abilities).map(a => [a, a.sv && clone(a.sv)]);
    for (const x of owners) fireScript(g, x, x === u ? 'cost' : 'mateCost', b, { s });
    fireSc(g, u, s, 'cost', b, { s });
    return () => keep.forEach(([a, sv]) => { if (sv) a.sv = sv; else delete a.sv; });
  }
  function fireTrig(g, grp, trig) {
    for (const k of ['s', 'u']) {
      const u = grp.units[k]; if (u.dead) continue;
      for (const a of u.abilities) {
        if (!a.fx || a.cdLeft > 0 || isOff(a) || (trig === 'battleStart' && a.name === '勇者之证')) continue;
        for (const s of a.fx.segs) for (const p of s.parts) {
          if (p.trig !== trig || p.when || a.cdLeft > 0) continue;
          if (runPart(g, grp, u, a, p, {}).length && s.cd) a.cdLeft = s.cd;
        }
      }
    }
  }
  function abilityOfCard(g, c) {
    if (!c || !c.abilityId) return null;
    for (const grp of g.groups) for (const k of ['s', 'u']) { const a = grp.units[k].abilities.find(x => x.id === c.abilityId); if (a) return a; }
    return null;
  }
  function mkUsurper(g, gid, s, start) {
    const A = RULES.usurperAttrs.attrs, a = s.attrs || {};
    const val = k => lv(A.find(x => x.k === k).v, a[k]);
    const u = {
      ref: gid + ':u', role: 'usurper', name: s.name || s.title || '篡者', title: s.title || '', player: s.player || '',
      attrs: Object.assign({ str: 1, end: 1, mag: 1, act: 1 }, a),
      dmg: val('str'), hpMax: val('end'), hp: val('end'), actions: 0, mpMax: val('mag'), mp: val('mag'), extraMp: 0, handLimit: val('act'),
      ac: 0, dr: 0, bonus: 0, status: '', dead: false, style: s.style || 'r', styleUsed: false, keys: s.keys != null ? s.keys : 2, arch: s.arch || '', artPick: (s.artPick || []).slice(0, 2),
      deck: [], hand: [], discard: [], abilities: [],
    };
    // 篡者牌堆：每个地点牌一张 + 起始地点额外一张 + 道具牌
    for (const n of mapOf(g).nodes) u.deck.push(mkCard(g, { kind: 'loc', loc: n.id, name: n.id, color: 'none' }));
    if (start) u.deck.push(mkCard(g, { kind: 'loc', loc: start, name: start, color: 'none' }));
    for (const ab of (s.abilities || [])) addAbility(g, u, ab);
    shuffle(g, u.deck);
    return u;
  }
  // ---------- 篡者范型（篡者车卡1.4）：开局时生效的效果 ----------
  // 人造物从随机四项里选两项组合（编号见 RULES.artificial）
  const ARCH_FX = {
    武术家: ['dmg1', 'style2'], 法师: ['mp1'], 现代人: ['hand1', 'adj1', 'freeMove'], 异化者: ['ap1'], 魔眼使: ['scout1', 'ownAct2'],
    地脉守护者: ['prepMp', 'repl1', 'offer1'], 非法参战者: ['noKeys'], 圣堂代行者: ['killKey', 'counterKey'], 人理救世者: ['adjM1', 'burden'], 伽蓝人偶师: ['sh2', 'hand2', 'thread'],
  };
  const ART_FX = { 1: ['dmg1'], 2: ['style2'], 3: ['mp1'], 5: ['hand1'], 6: ['adj1'], 8: ['ap1'], 9: ['scout1'], 10: ['ownAct2'], 11: ['prepMp'], 12: ['repl1', 'offer1'], 14: ['sh2', 'hand2'] };
  function archFx(us) {
    const out = (ARCH_FX[us.arch] || []).slice();
    if (us.arch === '人造物') (us.artPick || []).forEach(n => out.push(...(ART_FX[n] || [])));
    return out;
  }
  function applyArch(g, grp) {
    const us = grp.units.u;
    if (us.arch === '法师') us.style = 'rainbow';
    if (us.arch === '魔眼使') us.style = 'none';
    const fx = archFx(us); if (!fx.length) return;
    const has = k => fx.includes(k);
    const notes = [];
    if (has('dmg1')) { us.dmg += 1; notes.push('伤害基准+1'); }
    if (has('mp1')) { us.mpMax += 1; us.mp += 1; notes.push('MP上限+1'); }
    const hl = (has('hand1') ? 1 : 0) + (has('hand2') ? 2 : 0); if (hl) { us.handLimit += hl; notes.push(`手牌上限+${hl}`); }
    if (has('ap1')) { grp.apMax += 1; notes.push('行动点+1'); }
    grp.adjMax = 1 + (has('adj1') ? 1 : 0) - (has('adjM1') ? 1 : 0);
    if (grp.adjMax !== 1) notes.push(`每回合相邻移动${grp.adjMax}次`);
    if (has('freeMove')) { grp.freeMove = 1; notes.push('可无视通行路径相邻移动（限一次）'); }
    if (has('scout1')) { grp.scoutRange = 2; notes.push('侦查范围+1'); }
    if (has('ownAct2')) { us.ownActions = 2; notes.push('战斗中篡者有2点独立动作'); }
    if (has('style2')) { us.styleMax = 2; us.styleOne = true; notes.push('战术风格每回合2次（代付一次一张、响应只算一张）'); }
    if (has('prepMp')) { grp.prepMp = 1; notes.push('准备阶段+1额外MP'); }
    if (has('repl1')) { grp.replacements += 1; notes.push('替换次数+1'); }
    if (has('offer1')) { grp.offerExtra = 1; notes.push('能力替换多1项备选'); }
    if (has('sh2')) { grp.shMax = 4; notes.push('据点上限+2'); }
    if (has('noKeys')) { us.keys = 0; us.noKeys = true; notes.push('没有秘钥，也无法获得'); }
    if (has('killKey')) us.killKey = true;
    if (has('counterKey')) { grp.counterKey = 1; notes.push('可用1秘钥反制一次攻击（限一次）'); }
    // 初始落地点给的那张地点牌
    const startCards = us.deck.filter(id => g.cards[id].kind === 'loc' && g.cards[id].loc === grp.loc);
    if (has('burden') && startCards.length) {
      Object.assign(g.cards[startCards[startCards.length - 1]], { kind: 'burden', name: '人理的重压', loc: null, color: 'unknown', reveal: true });
      notes.push('起始地点牌变为【人理的重压】');
    }
    if (has('thread')) {
      startCards.forEach(id => Object.assign(g.cards[id], { name: '伽蓝的丝线', loc: '*', color: 'rainbow', thread: true }));
      if (startCards.length) notes.push(`${startCards.length}张起始地点牌变为【伽蓝的丝线】`);
    }
    if (notes.length) log(g, `【${us.arch}】${notes.join('；')}`, [grp.id]);
  }
  // 地点牌能不能当作某个地点用（伽蓝的丝线可以当任意地点）
  const isLoc = c => !!c && (c.kind === 'loc' || !!c.anyLoc);
  const locOk = (c, loc) => isLoc(c) && (c.loc === loc || c.loc === '*' || !!c.anyLoc);
  const locOwner = (g, grp, id) => [grp.units.u, grp.units.s].find(x => !x.dead && x.hand.includes(id) && (x === grp.units.u || (g.cards[id] || {}).anyLoc === true)) || null; // 谁手里的地点牌
  const locUse = (g, grp, id) => { const w = locOwner(g, grp, id); if (w) { const k = (g.cards[id] || {}).anyLoc; discardCard(w, id); fireGrp(g, grp, 'locOut', { id, w }); if (k) fireGrp(g, grp, 'locSpent', { id, w }); } return w; };
  function useStyle(us) { us.styleCount = (us.styleCount || 0) + 1; us.styleUsed = us.styleCount >= (us.styleMax || 1); }
  function mkCard(g, c) { const id = 'k' + (g.nextId++); g.cards[id] = Object.assign({}, c, { id }); return id; } // 复制别的牌时 c 里带着原来那张的编号，要换成自己的

  /**
   * @param opt {name, mapId, seed, groups:[{name, start, servant:{...}, usurper:{...}}], pool:[ability defs]}
   */
  function newGame(opt) {
    const g = {
      v: 1, id: opt.id || ('G' + Date.now().toString(36)), name: opt.name || '时缝之战', mapId: opt.mapId || 'chains',
      seed: (opt.seed != null ? opt.seed : Math.floor(Math.random() * 2 ** 31)) >>> 0, nextId: 1,
      phase: 'lobby', round: 0, step: 0, maxSteps: 4,
      groups: [], cards: {}, battles: [], decls: [], pool: [], spirits: {}, akasha: { loc: null, carrier: null, progress: {} },
      chainMode: ['auto', 'strict'].includes(opt.chainMode) ? opt.chainMode : 'off', events: [], eventSeq: 0,
      log: [], history: [], updatedAt: Date.now(),
    };
    (opt.groups || []).forEach((x, i) => addGroup(g, x, i));
    (opt.pool || []).forEach(p => g.pool.push(Object.assign({ pid: 'p' + (g.nextId++) }, p)));
    // 地点大奖：按地点分的奖池，不进普通替换池；holder = 持有的组
    g.prizes = (opt.prizes || []).filter(p => p && p.location).map(p => Object.assign({ pid: 'z' + (g.nextId++), holder: null }, p));
    fitMap(g);
    seedSpirits(g, opt.spirits);
    return g;
  }
  function seedSpirits(g, extra) {
    g.spirits = {}; g.spiritOf = {};
    const ids = mapOf(g).nodes.map(n => n.id);
    for (const loc of mapOf(g).initialSpirits || []) if (ids.includes(loc)) g.spirits[loc] = (g.spirits[loc] || 0) + 1;
    if (Array.isArray(extra)) {
      for (const loc of extra) if (ids.includes(loc)) g.spirits[loc] = (g.spirits[loc] || 0) + 1;
    } else if (extra && typeof extra === 'object') {
      for (const [loc, n] of Object.entries(extra)) if (ids.includes(loc) && +n > 0) g.spirits[loc] = (g.spirits[loc] || 0) + Math.floor(+n);
    }
  }
  // 换地图（或开局用的不是素材里大奖所在的那张图）：起始地点、篡者牌堆里的地点牌、地点大奖都对上这张图的地点
  function fitMap(g) {
    const ids = mapOf(g).nodes.map(n => n.id), has = l => ids.includes(l);
    if (g.phase === 'lobby') seedSpirits(g);
    g.groups.forEach((grp, i) => {
      if (!has(grp.loc)) grp.loc = ids[i % ids.length];
      if (grp.start && !has(grp.start)) grp.start = grp.loc;
      const u = grp.units.u; if (!u) return;
      const locs = u.deck.filter(id => g.cards[id] && g.cards[id].kind === 'loc');
      // 地点牌都在这张图上就不动（能力可能已经改过这些牌）；'*' 是任意地点牌
      if (locs.every(id => g.cards[id].loc === '*' || has(g.cards[id].loc))) return;
      locs.forEach(id => delete g.cards[id]);
      u.deck = u.deck.filter(id => !locs.includes(id));
      ids.forEach(l => u.deck.push(mkCard(g, { kind: 'loc', loc: l, name: l, color: 'none' })));
      const st = grp.start || grp.loc; // 和 mkUsurper 一样：起始地点额外一张
      u.deck.push(mkCard(g, { kind: 'loc', loc: st, name: st, color: 'none' }));
      shuffle(g, u.deck);
    });
    // 大奖：原地点在这张图上就回原地点；不在的按原地点分组，依次放到这张图的各个地点
    const ps = g.prizes || [];
    ps.forEach(z => { if (z.origLoc && has(z.origLoc)) { z.location = z.origLoc; delete z.origLoc; } });
    const away = [...new Set(ps.filter(z => !has(z.location)).map(z => z.origLoc || z.location))];
    ps.forEach(z => { const k = away.indexOf(z.origLoc || z.location); if (k >= 0 && !has(z.location)) { z.origLoc = z.origLoc || z.location; z.location = ids[k % ids.length]; } });
  }
  function addGroup(g, x, i) {
    const gid = 'g' + g.groups.length;
    const grp = {
      id: gid, name: x.name || ((x.servant && x.servant.cls) ? x.servant.cls + '组' : '第' + (i + 1) + '组'),
      loc: x.start || mapOf(g).nodes[i % mapOf(g).nodes.length].id, start: x.start || '',
      ap: 0, apMax: 4, adjMoved: false, engaged: false, battle: null, strongholds: [], fledRound: -9, noCardsUntil: -9,
      replacements: 2, kills: 0, absorb: 0, submitted: null, lastAction: null, intel: [], known: {}, co: {}, alive: true,
      encounter: null, answer: null, ready: false, pendingDiscard: {},
      units: {},
    };
    grp.units.s = mkServant(g, gid, x.servant || {});
    grp.units.u = mkUsurper(g, gid, x.usurper || {}, grp.loc);
    g.groups.push(grp);
    return grp;
  }

  // ---------- 动画事件（页面据此播放一次性的动画） ----------
  function fx(g, ev, vis) {
    g.fx = g.fx || []; g.fxSeq = (g.fxSeq || 0) + 1;
    g.fx.push(Object.assign({ n: g.fxSeq, vis: vis || 'all' }, ev));
    if (g.fx.length > 80) g.fx.shift();
    // 仅复用已公开的出牌信息和侦查结果，抽牌等私密动画不进入事件流。
    if (ev.type === 'respond' || ev.type === 'scout') {
      const { type, ...payload } = ev;
      emitEvent(g, type === 'respond' ? 'RESPOND_CARDS' : 'SCOUT', payload, vis);
    }
  }
  const cardSnap = (g, id) => { const c = g.cards[id]; return c ? { id, name: c.name, color: c.color, kind: c.kind, loc: c.loc } : null; };

  // ---------- 日志 ----------
  // hide = { own: [组…], pub }：全文只给 own 里的组（和 GM），看得到这条的其他人看到的是 pub（别组剩多少HP、不在场的人是谁杀的）
  function log(g, text, vis, hide) {
    const entry = { t: Date.now(), r: g.round, ph: g.phase, s: g.step, text, vis: vis || 'all' };
    if (hide && hide.pub !== text) Object.assign(entry, hide);
    if (!g.solo && !g.headless && vis === 'gm' && /^GM请结算[：:]/.test(text) && (['preparation','battle'].includes(g.phase) || g.strikes?.length)) {
      entry.settlementId = 'gm-' + (g.settlementSeq = (g.settlementSeq || 0) + 1);
      (g.gmPending ||= []).push(entry);
    }
    g.log.push(entry);
    if (g.log.length > 1500) g.log.shift();
  }
  const awaitingGM = g => !!g.gmPending?.length;
  function settleGM(g, id) {
    if (!g.gmPending?.some(x => x.settlementId === id)) throw new Error('这条待办已经处理或不存在');
    g.gmPending = g.gmPending.filter(x => x.settlementId !== id);
    if (awaitingGM(g)) return;
    for (const b of [...g.battles, ...fieldStrikes(g)]) {
      if (awaitingGM(g)) break;
      if (b.over || b.pending?.type !== 'respond') continue;
      if (b.gmAdvance) advancePending(g, b);
      else autoRespondTarget(g, b);
    }
  }
  const G = (g, gid) => g.groups.find(x => x.id === gid);
  const U = (g, ref) => { const [gid, r] = String(ref).split(':'); const grp = G(g, gid); return grp && grp.units[r]; };
  const groupOfRef = (g, ref) => G(g, String(ref).split(':')[0]);
  const aliveGroups = g => g.groups.filter(x => x.alive);
  const unitLabel = (g, u) => `${G(g, u.ref.split(':')[0]).name}${u.role === 'servant' ? '幻身' : '篡者'}`;

  // ---------- 牌 ----------
  const drawShut = (g, u) => { const z = u.noDrawT; if (!z || !u.ref) return false; const b = liveBattle(g, grpOfUnit(g, u)); return !!b && b.id === z.b && b.round <= z.r; }; // 本场战斗到第几轮为止不能摸牌
  function draw(g, u, n, upto) { // upto：补牌补到占满几格。抽到不占上限的牌就接着抽
    if (SC && n > 0 && g.round > 0) { if (g.phase === 'prep' && flag(u, 'noPrepDraw')) return 0; const k = Math.max(0, n + sum1(g, u, 'drawUp', null, { n })); if (upto != null) upto += k - n; n = k; }
    let got = 0; if ((u.noDraw === g.round && g.phase !== 'end') || drawShut(g, u)) return 0; // 本回合不能从牌堆/弃牌堆获得牌
    for (let i = 0; i < n || (upto != null && handSize(g, u) < upto); i++) {
      if (!u.deck.length) {
        if (!u.discard.length) break;
        u.deck = shuffle(g, u.discard.splice(0));
        fireScript(g, u, 'shuffled', null);
      }
      const id = u.deck.shift(); u.hand.push(id); got++; if (g.cards[id].tempDraw) g.cards[id].temp = true;
    }
    if (got && g.round > 0) { const ids = u.hand.slice(-got); fireScript(g, u, 'drawn', null, { n: got, ids }); if (SC) { ids.forEach(id => { if (g.cards[id] && u.hand.includes(id)) fireCard(g, u, id, 'drawn', liveBattle(g, grpOfUnit(g, u)), { id }); }); fireAll(g, 'anyDrawn', { w: u, ids }); } } // card.drawn 抽到这张牌时；anyDrawn 有人抽牌后
    return got;
  }
  // 把手牌补到上限（less：这次少补几张），返回抽了几张
  function fillHand(g, u, less) { const to = u.handLimit - (less || 0), n = to - handSize(g, u); return n > 0 ? draw(g, u, n, to) : 0; }
  // [抹消] 的牌用掉后直接移出游戏，不进弃牌堆
  let ERASED = null, CUR_G = null;
  function discardCard(u, id, byAtk) {
    const i = u.hand.indexOf(id); if (i < 0) throw new Error('手牌里没有这张'); u.hand.splice(i, 1);
    if (CUR_G && CUR_G.cursed) CUR_G.cursed.forEach(e => { if (e.id === id && !e.out) e.out = byAtk ? 'atk' : 'x'; });
    if (ERASED && ERASED[id] && ERASED[id].rv && CUR_G && CUR_G.rvOut) { const l = grpOfUnit(CUR_G, u).loc; CUR_G.rvOut[l] = (CUR_G.rvOut[l] || 0) + 1; } // 每个地点有几张牌失去[揭示]
    if (ERASED && ERASED[id]) ['rv', 'shieldR', 'frozenR', 'tempR'].concat(ERASED[id].bag ? ['bag', 'payOnly', 'occ'] : []).forEach(k => delete ERASED[id][k]); // 离开手牌：本回合的状态和揭示都没了
    if (ERASED && ERASED[id] && ERASED[id].kind === 'burden' && CUR_G) burdenLoss(CUR_G, u);
    if (ERASED && ERASED[id] && ERASED[id].erase) { if (CUR_G) (CUR_G.rm ||= []).push(u.ref); rmCount(u, [ERASED[id]]); return; } u.discard.push(id);
  }
  // [诅咒]的手牌：本回合内不因攻击使用而离开手牌时展示，持有者每张流失2HP
  function curseSync(g) {
    const l = g.cursed; if (!l) return; const gone = new Map(), keep = [];
    for (const e of l) {
      if (e.r !== g.round || e.out === 'atk') continue;
      const u = U(g, e.u); if (!u || u.dead) continue;
      if (!e.out && u.hand.includes(e.id)) { keep.push(e); continue; }
      gone.set(u, (gone.get(u) || []).concat(e.name));
    }
    if (keep.length) g.cursed = keep; else delete g.cursed;
    for (const [u, names] of gone) {
      const grp = grpOfUnit(g, u), b = liveBattle(g, grp), n = loseHp(g, u, 2 * names.length, b);
      log(g, `[诅咒]：${unitLabel(g, u)}的${names.map(x => `「${x}」`).join('')}离开手牌，流失${n}HP`, b ? b.groups : [grp.id]);
    }
  }
  // 有人的牌被移除后（一次操作里同一个人只算一次）
  function rmCount(u, cs) { cs = cs.filter(Boolean); u.rmN = (u.rmN || 0) + cs.length; cs.forEach(k => { if (k.abilityId) (u.rmAb ||= []).push(k.abilityId); }); } // rmN：整局被移除了几张牌；rmAb：刚被移除的能力牌（cardGone 里 c.abs）
  function rmSync(g) { const l = g.rm; if (!l) return; delete g.rm; for (const x of new Set(l)) { const y = U(g, x), z = y && y.rmAb; if (y) delete y.rmAb; if (z && g.phase !== 'over') fireScript(g, y, 'cardGone', liveBattle(g, grpOfUnit(g, y)), { abs: z }); } if (g.phase !== 'over') for (const x of new Set(l)) fireAll(g, 'anyGone', { w: U(g, x) }); }
  const curseOn = (g, id) => (g.cursed || []).some(e => e.id === id && e.r === g.round && !e.out);
  // 人理的重压：离开手牌时，篡者（或幻身）流失5HP
  function burdenLoss(g, u) {
    const grp = grpOfUnit(g, u); if (!grp) return;
    const t = !grp.units.u.dead ? grp.units.u : grp.units.s; if (t.dead) return;
    const n = loseHp(g, t, 5, liveBattle(g, grp));
    log(g, `【人理的重压】离开手牌：${unitLabel(g, t)}流失${n}HP（HP ${t.hp}/${t.hpMax}）`, [grp.id]);
  }
  const noUse = c => c && (c.kind === 'burden' || c.lock);
  // [护盾]：不计入手牌上限，只能用来响应。[冻结]：不能使用、消耗或弃置。[揭示]：离开手牌前一直明牌展示。
  // shield/frozen/reveal:true 一直有；shieldR/frozenR/tempR = 回合数 只在那一回合有（tempR：回合结束时弃置）；rv 被效果揭示，离开手牌时失去
  const shieldOn = (g, c) => !!c && (c.shield === true || c.shieldR === g.round);
  const frozenOn = (g, c) => !!c && (c.frozen === true || c.frozenR === g.round);
  const revealOn = c => !!c && !c.noRv && !!(c.color === 'white' || c.reveal || c.rv);
  const cardSt = (g, c) => { if (!c) return null; const s = [c.tempR === g.round && '临时', shieldOn(g, c) && '护盾', frozenOn(g, c) && '冻结', revealOn(c) && '揭示', curseOn(g, c.id) && '诅咒'].filter(Boolean); return s.length ? s : null; };
  const BASE_NAME = { r: '红·猛击', g: '绿·迅击', b: '蓝·技击' };
  const respCost = (g, ids, d = 0) => ids.reduce((n, id) => n + ((g.cards[id] || {}).respMp || 0), 0) + (d > 1 ? dblN(d, ids.map(id => g.cards[id] || {}), g) : 0); // 用来响应时要额外付的MP
  const faded = (g, u, c) => !!SC && !!c && !!(c.temp || c.erase || c.tempR === g.round) && aliveGroups(g).some(y => y.loc === grpOfUnit(g, u).loc && gflag(y, 'dimTemp')); // 【回光黯淡】
  // noUse 可以写成函数：({g,u,a,card,resp 响应,pay 付消耗,b}) 返回 true = 现在不能用；noResp:(g,u,a,牌) 不能拿来响应的牌；牌上 atkR = 本回合只能用于普通攻击和响应
  const noUseNow = (g, u, c, resp, pay) => { const ab = abilityOfCard(g, c), z = (scriptOf(ab) || {}).noUse; return typeof z === 'function' ? !!z({ g, u, a: ab, card: c, resp: !!resp, pay: !!pay, b: liveBattle(g, grpOfUnit(g, u)) }) : !!z; };
  function cardUseBlocked(g, u, c, resp, pay) { // payOnly：只能用于消耗
    return (pay && g.round <= grpOfUnit(g, u).noCardsUntil) || noUse(c) || faded(g, u, c) || !!(resp && c && c.respMp && u.mp + u.extraMp < c.respMp) || (!pay && !!(c && c.payOnly)) || frozenOn(g, c) || (!resp && shieldOn(g, c)) || !!(c && c.abilityId && c.kind === 'ability' && noUseNow(g, u, c, resp, pay)) || !!(c && c.atkR === g.round && (pay || (!resp && isSpecial(c)))) || !!(resp && c && SC && (u.abilities || []).some(a => { const d = scriptOf(a); return d && d.noResp && d.noResp(g, u, a, c); })) || c?.lockedRound === g.round || !!(c && c.lockT && c.lockT === turnKey(g, liveBattle(g, grpOfUnit(g, u)))) || (c?.temp && aliveGroups(g).some(grp => grp.loc === grpOfUnit(g, u).loc
      && Object.values(grp.units).some(x => hasAb(x, '夺取圆环之理'))));
  }
  function cardOccupy(g, id, u) { const c = g.cards[id]; if (c && c.freeR >= g.round) return 0; /* 到第几回合为止不计入手牌上限 */ if (c && c.err && flag(u, 'errFree')) return 0; if (c && SC && u.ref && isSpecial(c)) { const y = grpOfUnit(g, u), m = y && y.units[u.role === 'servant' ? 'u' : 's']; if (m && flag(m, 'mateSpFree')) return 0; } if (c && SC && u.abilities.some(a => { const d = rawScript(a); return d && d.freeCards && d.freeCards.includes(c.name) && !isOff(a); })) return 0; if (c && c.occ == null && c.color === 'black' && !shieldOn(g, c) && flag(u, 'blackOne')) return 1; return c && c.occ != null ? c.occ : shieldOn(g, c) ? 0 : c && (c.color === 'black' || (MIX2[c.color] || []).includes('black')) ? 3 : 1; } // 黑色额外占2手牌上限
  function handSize(g, u) { let n = Math.floor(u.hand.reduce((t, id) => t + cardOccupy(g, id, u), 0)); if (SC && flag(u, 'pairHalf')) { const m = {}; u.hand.forEach(id => { const c = g.cards[id]; if (c && isSpecial(c) && cardOccupy(g, id, u) === 1) m[c.name] = (m[c.name] || 0) + 1; }); for (const k of Object.values(m)) n -= Math.floor(k / 2); } /* pairHalf：同名特殊牌每2张只占1 */ return SC && flag(u, 'noneHalf') ? n - Math.floor(u.hand.filter(id => g.cards[id].color === 'none' && cardOccupy(g, id, u) === 1).length / 2) : n; } // noneHalf：无色牌每2张只占1
  const handOver = (g, u) => (u.hand.length <= 10 && flag(u, 'hand10') ? 0 : handSize(g, u) - u.handLimit);
  // 弃到手牌上限：need 一张只占1的话要弃几张、pick 弃得最少的一种弃法、ok 哪些牌能选。[冻结]的弃不了，不占上限的弃了没用；能弃的全弃了还超过，就到此为止。must：能力写明必须弃几张
  function dumpPlan(g, u, must) {
    const all = u.hand, free = all.filter(id => !frozenOn(g, g.cards[id])), over = handOver(g, u), w = id => cardOccupy(g, id, u); must = Math.min(must || 0, free.length);
    const l = over > 0 ? free.filter(id => w(id) > 0).sort((x, y) => w(y) - w(x)) : [];
    const fits = n => { u.hand = all.filter(id => !l.slice(0, n).includes(id)); try { return handOver(g, u) <= 0; } finally { u.hand = all; } };
    const least = n => { n = Math.max(0, Math.min(n, l.length)); while (n < l.length && !fits(n)) n++; return n; };
    const pick = l.slice(0, least(1)); for (const id of free) { if (pick.length >= must) break; if (!pick.includes(id)) pick.push(id); }
    return { need: Math.max(must, least(over)), pick, ok: must ? free : l, over: Math.max(0, over), must };
  }
  // 按现在的手牌算要弃几张。only：只更新已经在等的（准备阶段里做选择又抽又弃，张数会变）
  function dumpSync(g, grp, only) {
    for (const k of ['s', 'u']) { if (only && !grp.pendingDiscard[k]) continue; const u = grp.units[k], n = u.dead ? 0 : dumpPlan(g, u, (grp.mustDiscard || {})[k]).need; if (n) grp.pendingDiscard[k] = n; else delete grp.pendingDiscard[k]; }
  }
  // 【烟雨行】奇穴：正好差1点MP时，用2层[酒气]顶上
  // 额外MP上限（平时等于MP上限）：能力写 xCap（数或函数）、mateXCap、xMul；xUp 每次多获得几点；xFull 满了改为回复4HP
  const xDefs = u => (SC ? u.abilities.map(a => [scriptOf(a), a]).filter(z => z[0]) : []);
  function xCap(g, u) { let m = 1, n = 0; for (const [d, a] of xDefs(u)) { if (d.xMul) m = Math.max(m, d.xMul); n += (typeof d.xCap === 'function' ? d.xCap(u, a) : d.xCap) || 0; } const y = grpOfUnit(g, u), o = y && y.units[u.role === 'servant' ? 'u' : 's']; if (o && !o.dead) for (const [d] of xDefs(o)) n += d.mateXCap || 0; return Math.max(0, u.mpMax * m + n); }
  const xUp = u => xDefs(u).reduce((n, [d]) => n + (d.xUp || 0), 0);
  function xOver(g, u) { const a = u.abilities.find(y => (scriptOf(y) || {}).xFull); if (!a) return; const h = u.hp; u.hp = Math.min(u.hpMax, u.hp + healAmt(g, u, 4)); if (u.hp > h) { log(g, `${unitLabel(g, u)}【${a.name}】额外MP已满，改为回复${u.hp - h}HP`, [grpOfUnit(g, u).id]); healed(g, u, u.hp - h, u, a); } }
  function xBonus(g, u) { applyStat(g, grpOfUnit(g, u), u, 'bonus', 2, 0); (u.tmpStats ||= []).push({ stat: 'bonus', n: 2, until: 'roundEnd', src: '空想花庭的花匠' }); log(g, `${unitLabel(g, u)}【空想花庭的花匠】额外MP改为2点[临时]增伤`, [grpOfUnit(g, u).id]); } // 将获得额外MP时改为增伤
  function gainX(g, u, n, temp) {
    if (!(n > 0) || u.dead || u.noMpR === g.round) return 0; if (flag(u, 'mpToCard')) { fireScript(g, u, 'mpIn', null, { n }); return 0; } if (flag(u, 'xToBonus')) { xBonus(g, u); return 0; } n += xUp(u);
    const cap = xCap(g, u);
    if (u.extraMp >= cap) { spendExtra(u, u.extraMp - cap); xOver(g, u); return 0; }
    n = Math.min(n, cap - u.extraMp);
    u.extraMp += n; if (temp) u.tmpExtraMp = (u.tmpExtraMp || 0) + n; return n;
  }
  function mpFill(g, u, n, sc) {
    if (SC && u && n > 0) { const l = mpCards(g, u).slice(0, n); if (l.length && u.mp + u.extraMp + l.length >= n) { u.hand = u.hand.filter(id => !l.includes(id)); u.discard.push(...l); l.forEach(id => { g.cards[id].erase = true; }); u.mp += l.length; log(g, `${unitLabel(g, u)} 用${l.length}张【魔力】代替了${l.length}MP`, [grpOfUnit(g, u).id]); } }
    if (SC && u && n > u.mp + u.extraMp) { // 不够时：先用能顶MP的牌，再用队友的MP，最后用HP
      const y = grpOfUnit(g, u), lack = () => n - (u.mp + u.extraMp), b = liveBattle(g, y);
      for (const id of u.hand.slice()) { const k = g.cards[id], d = lack(), z0 = d > 0 && k && k.kind === 'ability' && !(sc && sc.card === id) && (scriptOf(abilityOfCard(g, k)) || {}).payMp, z = typeof z0 === 'function' ? z0(sc) : z0; if (z && d <= z && !cardUseBlocked(g, u, k)) { discardCard(u, id); u.extraMp += d; if (sc) (sc.pmp ||= []).push(k.abilityId); log(g, `${unitLabel(g, u)} 用「${k.name}」代替了${d}MP`, [y.id]); } }
      const cm = lack() > 0 && u.abilities.find(a => { const d = scriptOf(a); return d && d.cardMp && d.cardMp(g, u, a); }), cl = cm ? u.hand.filter(id => !(sc && sc.card === id) && g.cards[id].kind !== 'burden' && !cardUseBlocked(g, u, g.cards[id], false, true)).sort((p, q) => isSpecial(g.cards[p]) - isSpecial(g.cards[q])).slice(0, n) : [];
      if (cm && cl.length === n) { (cm.sv ||= {}).cm = turnKey(g, b); cl.forEach(id => discardCard(u, id)); u.mp += n; log(g, `${unitLabel(g, u)}【${cm.name}】用${n}张手牌代替了${n}MP`, [y.id]); fireScript(g, u, 'spentCards', b, { ids: cl }); return; }
      const m = y.units[u.role === 'servant' ? 'u' : 's']; let d = lack();
      if (d > 0 && m && !m.dead && m.mp + m.extraMp >= d && gflag(y, 'shareMp')) { spendMp(m, d); spentMp(g, y, m, d, b, 'share'); u.extraMp += d; log(g, `${unitLabel(g, u)} 用了${unitLabel(g, m)}的${d}MP`, [y.id]); }
      d = lack(); if (d > 0 && u.hp > 3 * d && flag(u, 'hpMp')) { u.hp -= 3 * d; u.extraMp += d; log(g, `${unitLabel(g, u)} 用${3 * d}HP代替了${d}MP`, [y.id]); fireScript(g, u, 'drop', b, { n: 3 * d, kind: 'cost' }); }
    }
    if (SC && u) { const d = n - (u.mp + u.extraMp); if (d > 0 && (((u.statuses || {})['熔切'] || {}).n || 0) >= 5 * d) { addStatus(g, u, '熔切', -5 * d); u.extraMp += d; log(g, `${unitLabel(g, u)} 用${5 * d}层[熔切]代替${d}MP`, [grpOfUnit(g, u).id]); return; } } // [熔切]：5层当1MP
    if (!SC || !u || n - (u.mp + u.extraMp) !== 1 || !(((u.statuses || {})['酒气'] || {}).n >= 2) || !u.abilities.some(a => a.acu && (scriptOf(a) || {}).wineMp)) return;
    addStatus(g, u, '酒气', -2); u.extraMp += 1; log(g, `${unitLabel(g, u)} 用2层[酒气]代替1MP`, [grpOfUnit(g, u).id]);
  }
  function spendExtra(u, n) {
    u.extraMp -= n;
    if (u.tmpExtraMp) u.tmpExtraMp = Math.max(0, u.tmpExtraMp - n);
  }
  function spendMp(u, n) {
    if (!Number.isFinite(n) || n < 0) throw new Error('MP消耗必须为非负数');
    if (u.mp + u.extraMp < n) throw new Error(`MP不足（需要${n}，现有${u.mp}+额外${u.extraMp}）`);
    const a = Math.min(u.mp, n); u.mp -= a; spendExtra(u, n - a); u.xSpent = n - a; // 优先消耗非额外MP
  }

  // ---------- 阶段推进 ----------
  function start(g) {
    if (g.phase !== 'lobby') throw new Error('已经开始了');
    if (g.groups.length < 2) throw new Error('至少要两组');
    log(g, `对局开始：${g.groups.length}组，地图「${mapOf(g).name}」`);
    // 起始：各自召唤到起始地点，起始手牌在准备阶段补满
    g.groups.forEach(grp => log(g, `你们的起始地点：${grp.loc}`, [grp.id]));
    // 技能里“游戏开始时”的效果、常驻数值
    g.phase = 'starting';
    g.groups.forEach(grp => applyArch(g, grp));
    // 公开每种范型的篡者数量（不公布是谁）
    const cnt = {}; g.groups.forEach(grp => { const a = grp.units.u.arch; if (a) cnt[a] = (cnt[a] || 0) + 1; });
    if (Object.keys(cnt).length) log(g, `本局篡者范型：${Object.entries(cnt).map(([a, n]) => `${a}×${n}`).join('，')}`);
    g.groups.forEach(grp => ['s', 'u'].forEach(k => grp.units[k].abilities.forEach(a => onGain(g, grp.units[k], a))));
    roundStart(g);
  }
  function roundStart(g) {
    if (g.round > 0) { prizeRoundEnd(g); if (SC) for (const y of aliveGroups(g)) for (const k of ['s', 'u']) if (y.units[k].dead) for (const a of y.units[k].abilities) { const d = scriptOf(a); if (d && d.ghostEnd) runHook(g, y.units[k], a, 'ghostEnd', null, {}, d.ghostEnd, true); } /* 死亡后每个回合结束时 */ fireAll(g, 'roundEnd'); if (g.phase === 'over') return; for (const y of g.groups) for (const k of ['s', 'u']) y.units[k].abilities.filter(a => a.tempAb).forEach(a => { log(g, `${unitLabel(g, y.units[k])}【${a.name}】的临时复制消失了`, [y.id]); if (y.units[k].abilities.includes(a)) { lostHook(g, y.units[k], a); dropAb(g, y.units[k], a); } }); } // 上一回合的结束时点
    if (g.round > 0) for (const y of aliveGroups(g)) for (const k of ['s', 'u']) { const u = y.units[k]; if (u.dead) continue; u.idleN = u.btlR === g.round ? 0 : (u.idleN || 0) + 1; u.idleX = Math.max(u.idleX || 0, u.idleN); } // 最长连续几个回合没在交战中造成过伤害
    for (const y of aliveGroups(g)) y.loc0 = y.loc; // 上回合最后在哪
    g.round++; g.step = 0;
    emitEvent(g, 'ROUND_START', { round: g.round });
    for (const card of Object.values(g.cards)) if (card.colorBeforeSkill != null) {
      card.color = card.colorBeforeSkill;
      delete card.colorBeforeSkill;
    }
    for (const card of Object.values(g.cards)) if (card.plusW) delete card.plusW;
    if (g.attrBack) { const l = g.attrBack; delete g.attrBack; for (const z of l) { const y = U(g, z.u); if (y && y.attrs) raiseAttrs(g, y, { [z.k]: z.n }); } } // [临时]的属性升降到回合结束复原
    g.phase = 'prep'; offSync(g);
    const oc = openChain(g);
    log(g, `—— 第${g.round}回合 ——${oc >= 0 ? `　${mapOf(g).chains[oc].name}开放` : ''}`);
    fx(g, { type: 'round', r: g.round, chain: oc >= 0 ? mapOf(g).chains[oc].name : '' });
    akashaMaybeSpawn(g);
    for (const grp of aliveGroups(g)) {
      grp.ap = Math.max(0, grp.apMax); grp.adjUsed = 0; grp.adjMoved = (grp.adjMax != null ? grp.adjMax : 1) <= 0; grp.engaged = false; grp.battle = null; grp.ready = false;
      grp.submitted = null; grp.lastAction = null; grp.encounter = null; grp.answer = null; grp.co = {}; grp.apLeft = 0; delete grp.rush;
      (grp.shTemp || []).slice().forEach(l => { dropSh(grp, l, 'temp'); log(g, `${l} 的临时据点消失了`, [grp.id]); });
      for (const k of ['s', 'u']) {
        const u = grp.units[k]; if (u.dead) continue;
        u.abilities.forEach(a => { if (a.cdLeft > 0 && !(a.name === '誓之所祈乃三重高墙' && u.statuses?.['伤害免疫']?.n > 0)) a.cdLeft--; });
        if (u.role === 'usurper') { u.styleUsed = false; u.styleCount = 0; }
        u.ac = u.acHold = Math.min(u.ac, u.acHold || 0); // [临时]AC 回合结束清零；acHold = 写明不是[临时]的那部分
        if (u.tmpExtraMp) { u.extraMp = Math.max(0, u.extraMp - u.tmpExtraMp); u.tmpExtraMp = 0; }
        u.x0 = u.extraMp; // 准备阶段开始时的额外MP
        u.usedRound = 0; // 本回合已使用的技能/宝具数量
        if (u.tmpSt) { u.tmpSt.forEach(t => addStatus(g, u, t.name, -t.n)); u.tmpSt = null; } // [临时]层数到回合结束消失
        expireStatuses(g, u);
        revertTmp(g, u, 'roundEnd');
        fireScript(g, u, 'early', null);
        // 临时牌到期弃置，只有兼有抹消的牌才移出游戏。
        if (g.round > 1) {
          u.hand.filter(id => g.cards[id]?.temp).forEach(id => discardCard(u, id));
          for (const zone of ['deck', 'discard']) u[zone] = u[zone].filter(id => {
            const c = g.cards[id]; if (!c?.temp) return true;
            if (c.erase) { rmCount(u, [c]); return false; }
            delete c.temp;
            if (zone === 'deck') { u.discard.push(id); return false; }
            return true;
          });
        }
        u.hand.filter(id => g.cards[id] && g.cards[id].tempR < g.round).forEach(id => discardCard(u, id));
        for (const z of ['hand', 'deck', 'discard']) u[z].forEach(id => { if (g.cards[id] && g.cards[id].tempR < g.round) delete g.cards[id].tempR; });
        // 准备阶段：补牌、回MP
        const got = fillHand(g, u, u.prepLess && u.prepLess.r === g.round ? u.prepLess.n : 0);
        if (got) fx(g, { type: 'draw', unit: u.ref, cards: u.hand.slice(-got) }, [grp.id]);
        if (fireScript(g, u, 'noMp', null, { first: true })) { /* 能力写明准备阶段不回复MP */ }
        else if (flag(u, 'mpToCard')) { const k = u.mp < u.mpMax ? u.mpMax - u.mp : g.round > 1 ? 1 + xUp(u) : 0; if (k) fireScript(g, u, 'mpIn', null, { n: k }); }
        else if (u.mp >= u.mpMax && g.round > 1 && flag(u, 'xToBonus')) xBonus(g, u); else if (u.mp >= u.mpMax && g.round > 1) { const cap = xCap(g, u); if (u.extraMp >= cap) xOver(g, u); u.extraMp = Math.min(cap, u.extraMp + 1 + xUp(u)); } else u.mp = u.mpMax;
        if (u.role === 'usurper' && grp.prepMp) gainX(g, u, grp.prepMp); // 地脉守护者：准备阶段+1额外MP
        log(g, `${u.role === 'servant' ? '幻身' : '篡者'}抽了${got}张，MP ${u.mp}${u.extraMp ? '+' + u.extraMp : ''}`, [grp.id]);
      }
      fireTrig(g, grp, 'roundStart');
      for (const k of ['s', 'u']) fireScript(g, grp.units[k], 'prep', null);
      dumpSync(g, grp);
    }
    g.battles = g.battles.filter(b => !b.over);
    g.decls = [];
    maybeLeavePrep(g);
  }
  function maybeLeavePrep(g) {
    if (g.phase !== 'prep') return;
    aliveGroups(g).forEach(grp => dumpSync(g, grp, true));
    if (aliveGroups(g).some(grp => Object.keys(grp.pendingDiscard).length) || (g.asks || []).length) return;
    aliveGroups(g).forEach(grp => { delete grp.mustDiscard; });
    if (g.prepEnd !== g.round) { g.prepEnd = g.round; fireAll(g, 'prepEnd'); if ((g.asks || []).length || g.phase !== 'prep') return; }
    g.phase = 'action'; g.step = 1; offSync(g);
    log(g, `行动阶段 · 第1行动点`);
    fireAll(g, 'actionBegin');
    openAction(g);
  }
  // 行动阶段一开始就在同一地点的组（上回合打完都没撤离、落点相同、准备阶段移动过来的）：先判定一次遭遇，可以当场宣战，然后才是第1行动点
  function openAction(g) {
    if (g.phase !== 'action') return;
    const l = aliveGroups(g).filter(x => !gflag(x, 'ghost')), meet = l.some(x => !x.engaged && l.some(o => o !== x && zoneLoc(g, o) === zoneLoc(g, x)));
    if (meet && holdG(g, 'open')) return; // 有人还在做选择，等选完再判定；没有谁碰上的话不用等，其他组照常交行动
    g.late = null;
    if (meet) { g.step = 0; detectEncounters(g); return; }
    if (!actingGroups(g).length && !holdG(g, 'next')) nextStepOrPhase(g);
  }
  function actingGroups(g) { return aliveGroups(g).filter(x => x.ap > 0 && !x.engaged); }

  // ---------- 行动点：提交 ----------
  function validateAction(g, grp, a) {
    const loc = grp.loc;
    const usurper = grp.units.u;
    const blocked = g.round <= grp.noCardsUntil;
    switch (a.kind) {
      case 'scout': {
        const t = scoutTargets(g, loc, grp.scoutRange, grp); if ((a.target !== loc || a.extra) && (feared(g, grp) || scoutPin(g, grp))) throw new Error('能力写明你们不能侦查当前地点以外的地点');
        if (!t.main.includes(a.target)) throw new Error(grp.scoutRange > 1 ? '超出侦查范围' : '只能侦查当前或相邻地点');
        if (a.extra) {
          if (!t.extra.includes(a.extra)) throw new Error('额外侦查只能选当前地点下坠箭头指向的地点');
        }
        return `侦查 ${a.target}${a.extra ? ' + ' + a.extra : ''}`;
      }
      case 'move': {
        if (grp.noMoveR === g.round) throw new Error('你们本回合内无法移动'); if (gflag(grp, 'twoStep')) { if (a.mode !== 'adj') throw new Error('【“步伐”】写明你们只能走到相邻地点'); if (!stepCards(g, grp)) throw new Error('【“步伐”】：移动要弃置一张手牌，你们没有手牌'); } if (fearStop(g, grp)) throw new Error(FEAR(g, grp));
        if (a.mode === 'adj') {
          if (grp.adjMoved) throw new Error('本回合已经相邻移动过了');
          if (!adjMoves(g, loc, grp).some(m => m.to === a.to)) throw new Error(`${loc} 不能直接走到 ${a.to}`);
          return `移动到 ${a.to}`;
        }
        if (a.mode === 'free') { // 现代人：无视通行路径限制的相邻移动（每局一次，也算本回合的相邻移动）
          if (!grp.freeMove) throw new Error('没有无视通行路径的移动机会');
          if (grp.adjMoved) throw new Error('本回合的相邻移动次数用完了');
          if (!freeMoves(g, loc).includes(a.to)) throw new Error(`${a.to} 和 ${loc} 不相连`);
          return `无视通行路径移动到 ${a.to}`;
        }
        if (a.mode === 'chain') { if (!chainMoves(g, loc, grp).includes(a.to)) throw new Error('这段锁链现在没有开放'); return `穿过锁链到 ${a.to}`; }
        if (a.mode === 'stronghold') { if (gflag(grp, 'noShMove')) throw new Error('能力写明你们不能进行据点移动'); if (!grp.strongholds.includes(a.to)) throw new Error('那里没有你的据点'); return `移动到据点 ${a.to}`; }
        if (a.mode === 'card' || a.mode === 'anywhere') {
          if (!mapOf(g).nodes.some(n => n.id === a.to)) throw new Error('没有这个地点');
          if (blocked) throw new Error('逃离后到下回合结束前不能使用卡牌');
          const c = g.cards[a.card];
          if (gflag(grp, 'noCardMove')) throw new Error('能力写明你们不能在行动阶段消耗地点牌移动');
          if (!isLoc(c) || usurper.dead || !locOwner(g, grp, a.card)) throw new Error('需要篡者手里的地点牌');
          if (frozenOn(g, c)) throw new Error('[冻结]的牌不能使用');
          if (a.mode === 'card') { if (!locOk(c, a.to)) throw new Error('地点牌和目的地不一致'); if (forestBar(g, grp, a.to)) throw new Error('那里是别组的[黑森林]，不能用地点牌进入'); return `打出地点牌移动到 ${a.to}`; }
          if (!locOk(c, loc)) throw new Error('要打出当前所在地点的地点牌才能去任意地点');
          return `打出当前地点牌，移动到 ${a.to}`;
        }
        throw new Error('移动方式不对');
      }
      case 'build': {
        if (blocked) throw new Error('逃离后到下回合结束前不能使用卡牌');
        const c = g.cards[a.card];
        if (!(locOk(c, loc) || (isLoc(c) && gflag(grp, 'locBuild'))) || usurper.dead || !locOwner(g, grp, a.card)) throw new Error('需要打出当前所在地点的地点牌'); // locBuild：任意一张地点牌都行
        if (frozenOn(g, c)) throw new Error('[冻结]的牌不能使用');
        if (c.noBuild) throw new Error('这张牌不能用来建立据点'); if ((g.hell || []).includes(loc)) throw new Error('这里有[雷虐炼狱]，无法建立据点');
        if (shCount(grp) >= shCap(grp)) {
          if (!grp.strongholds.includes(a.remove)) throw new Error(`据点已满（${shCap(grp)}个），要选一个拆掉`);
          if (!shAt(grp, a.remove).cap) throw new Error((grp.shKeep || []).includes(a.remove) ? '这个据点不能拆掉' : '这个据点不占上限，拆掉它也腾不出位置');
        }
        return `在 ${loc} 建立据点`;
      }
      case 'destroy': {
        if (!a.targets || !a.targets.length) return `拆除 ${loc} 的所有据点${shAt(grp, loc).out ? '（包括自己的）' : ''}`;
        // 指定拆谁的：自己的，或侦查到过的（在它所在地）
        const ts = a.targets.filter(id => id !== grp.id), own = a.targets.includes(grp.id);
        if (ts.some(id => !grp.known[id + '@' + loc])) throw new Error('只能拆除侦查到过的据点');
        if (own && !shAt(grp, loc).out) throw new Error(grp.strongholds.includes(loc) ? '你们在这里的据点不能拆掉' : '这里没有你们的据点');
        return own && !ts.length ? `拆除自己在 ${loc} 的据点` : `拆除 ${loc} 的已知据点（${(own ? ['自己'] : []).concat(ts.map(id => (G(g, id) || {}).name)).join('，')}）`;
      }
      case 'ability': {
        const u = grp.units[a.unit || 's']; const ab = u && u.abilities.find(x => x.id === a.abilityId);
        if (!ab) throw new Error('没有这项能力'); if (isOff(ab)) throw new Error(`【${ab.name}】现在失效，不能使用`);
        if (ab.cdLeft > 0) throw new Error(`【${ab.name}】还在CD（剩${ab.cdLeft}回合）`);
        if (scriptOf(ab)?.pick === 'foe' && a.target) checkMaster(g, u, U(g, a.target), scriptOf(ab));
        { checkCosts(a); const s = abilitySegment(ab, a); prePay(g, u, ab, s, { ...a }, null, stylePayment(grp, u, a)); const n = apNeed(u, ab, a.seg, xOf(g, u, ab, s, a), a); if (grp.ap < n) throw new Error(`【${ab.name}】需要${n}个行动点，你们只剩${grp.ap}个`); if (s && s.charge && (ab.charge || 0) < s.charge.need) throw new Error(`充能不足（${ab.charge || 0}/${s.charge.need}）`); const d = scriptOf(ab), atAct = d?.at === 'action', no = !d ? '' : d.can ? d.can(scriptCtx(g, u, ab, 'can', null, { o: Object.assign({ cards: [] }, a) })) : atAct ? '' : timingNo(g, s, null); if (no && (atAct ? /^逃离后/ : /^(只能在|逃离后)/).test(no)) throw new Error(`【${ab.name}】${no}`); } // 时机不对、逃离后不能用牌的当场拒绝，不白扣行动点
        return `使用【${ab.name}】${a.note ? '：' + a.note : ''}`;
      }
      case 'absorb': if (grp.units.s.dead) throw new Error('幻身已退场，不能吸收残灵'); if (grp.units.s.electronic) throw new Error('电子体无法吸收残灵'); if (!((g.spirits || {})[grp.loc] > 0)) throw new Error('当前地点没有残灵可以吸收'); return '吸收残灵';
      case 'akasha': {
        const A = g.akasha;
        if (!a.op) return a.note ? '阿克夏之钥：' + a.note : '阿克夏之钥';
        if (!A.loc) throw new Error('阿克夏之钥还没有降落');
        if (a.op === 'channel') {
          if (A.carrier) throw new Error(A.carrier === grp.id ? '携带中不能输入魔力，先放置' : '阿克夏之钥正被别人携带');
          if (A.loc !== loc) throw new Error(`要在阿克夏之钥所在的 ${A.loc} 才能输入魔力`);
          if (aliveGroups(g).some(y => gflag(y, 'noPour'))) throw new Error('有能力写明所有角色都不能输入魔力');
          if (gflag(grp, 'noPourU')) throw new Error('能力写明你们不能输入魔力');
          return '对阿克夏之钥输入魔力';
        }
        if (a.op === 'carry') {
          if (A.carrier) throw new Error('阿克夏之钥已经被携带了');
          if (A.loc !== loc) throw new Error(`阿克夏之钥在 ${A.loc}`);
          return '携带阿克夏之钥';
        }
        if (a.op === 'place') { if (A.carrier !== grp.id) throw new Error('你们没有携带阿克夏之钥'); return '放置阿克夏之钥'; }
        throw new Error('未知的阿克夏之钥行动');
      }
      case 'pass': return '放弃行动';
      default: throw new Error('未知行动');
    }
  }
  const ORDER = { scout: 0, ability: 2, build: 3, move: 4, destroy: 5, absorb: 6, akasha: 6, pass: 7 };

  // 只和看不到的组（气息遮断）交战：别人侦查到的是“在侦查”
  function quietWar(g, o) { const b = g.battles.find(x => x.id === o.battle && !x.over); return !!b && !gflag(o, 'hide') && b.groups.length > 1 && b.groups.every(id => id === o.id || gflag(G(g, id), 'hide')); }
  const topAct = grp => ['s', 'u'].some(k => !grp.units[k].dead && grp.units[k].abilities.some(a => { const d = scriptOf(a); return d && d.top && d.top(a, grp.units[k]); })); // 行动优先级最高
  let RESOLVING = false; // 正在结算行动点：这时的移动不作废已提交的行动
  function resolveStep(g) { RESOLVING = true; try { resolveStepCore(g); } finally { RESOLVING = false; } if (g.phase === 'action') flushLeaves(g); if (g.phase === 'action' && !holdG(g, 'step')) detectEncounters(g); }
  function resolveStepCore(g) {
    const acting = actingGroups(g);
    acting.forEach(grp => { if (!grp.submitted) grp.submitted = { kind: 'pass', desc: '放弃行动（未提交）' }; });
    const before = {}; aliveGroups(g).forEach(grp => before[grp.id] = grp.loc);
    const list = acting.slice().sort((a, b) => ORDER[a.submitted.kind] - ORDER[b.submitted.kind]);
    // 1) 侦查：盯住目标地点整个行动点——原本在那里的人和他们的行动、这期间离开的、进入的；结果在本行动点结算完后给出
    const scouting = list.filter(x => x.submitted.kind === 'scout').map(grp => ({ grp, targets: [grp.submitted.target, grp.submitted.extra].filter(Boolean) }));
    const actOf = {}; aliveGroups(g).forEach(o => { actOf[o.id] = o.engaged ? (quietWar(g, o) ? `侦查 ${o.loc}` : '交战中') : (o.submitted ? o.submitted.desc : '无行动'); });
    const firsts = list.filter(topAct), rest = list.filter(x => !firsts.includes(x));
    for (const list of firsts.length ? [firsts, rest] : [rest]) { // 优先级最高的组先把自己的行动结算完
    // 2) 能力
    for (const grp of list.filter(x => x.submitted.kind === 'ability')) {
      const a = grp.submitted; const u = grp.units[a.unit || 's'];
      try {
        const ab = useAbilityCore(g, grp, u, a.abilityId, Object.assign({}, a, { mp: a.mp || 0, cards: (a.cards || []).filter(c => grp.units.s.hand.includes(c) || grp.units.u.hand.includes(c)), hp: a.hp || 0 }));
        // 行动阶段用能力发动的攻击（炮击、射击）：战斗外攻击，等目标响应
        const seg = ab.fx && ab.fx.segs[+a.seg || 0];
        const atkE = a.attack && seg && seg.parts.flatMap(p => p.fx).find(e => e.k === 'attack');
        if (atkE) { try { abilityAttack(g, grp, u, ab, atkE, a); } catch (e) { log(g, `【攻击未能发动】${e.message}`, [grp.id]); } }
      }
      catch (e) { a.failed = true; log(g, `【能力未能使用】${e.message}`, [grp.id]); }
    }
    // 3) 据点移动
    for (const grp of list.filter(x => x.submitted.kind === 'move' && x.submitted.mode === 'stronghold')) {
      const a = grp.submitted; const from = grp.loc;
      if (!grp.strongholds.includes(a.to)) { log(g, `移动失败：${a.to} 的据点已经不在了`, [grp.id]); continue; }
      grp.loc = a.to; grp.absorb = 0;
      fx(g, { type: 'move', group: grp.id, from, to: a.to }, [grp.id]);
      log(g, `${from} → ${a.to}（回据点）`, [grp.id]); noteMove(g, grp, from, 'stronghold');
    }
    // 4) 建立据点
    for (const grp of list.filter(x => x.submitted.kind === 'build')) {
      const a = grp.submitted; const u = grp.units.u;
      if (!locOwner(g, grp, a.card)) { log(g, '建立据点失败：地点牌已不在手里', [grp.id]); continue; }
      const full = shCount(grp) >= shCap(grp); if (full && !shAt(grp, a.remove).cap) { log(g, '建立据点失败：没有可拆除的据点', [grp.id]); continue; }
      const thread = g.cards[a.card] && g.cards[a.card].thread;
      locUse(g, grp, a.card);
      if (full) razed(g, grp, a.remove, dropSh(grp, a.remove, 'cap'), null);
      grp.strongholds.push(grp.loc);
      if (thread) gainX(g, u, 1); // 伽蓝的丝线：以此建立据点时获得1额外MP
      const n = times(grp.strongholds, grp.loc);
      log(g, `在 ${grp.loc} 建立了${n > 1 ? `第${n}处` : ''}据点${full ? `（拆掉了 ${a.remove} 的据点）` : ''}${thread ? '；【伽蓝的丝线】篡者获得1额外MP' : ''}`, [grp.id]);
      fireGrp(g, grp, 'built', { loc: grp.loc, byCard: true });
    }
    // 5) 其他移动
    for (const grp of list.filter(x => x.submitted.kind === 'move' && x.submitted.mode !== 'stronghold')) {
      const a = grp.submitted; const from = grp.loc;
      if (a.mode === 'card' || a.mode === 'anywhere') {
        if (!locOwner(g, grp, a.card)) { log(g, '移动失败：地点牌已不在手里', [grp.id]); continue; }
        if (!gflag(grp, 'ghost')) locUse(g, grp, a.card); // ghost（[冥界行走]）：不消耗地点牌
      }
      if (a.mode === 'adj' || a.mode === 'free') { grp.adjUsed = (grp.adjUsed || 0) + 1; grp.adjMoved = grp.adjUsed >= (grp.adjMax != null ? grp.adjMax : 1); }
      if (a.mode === 'free') grp.freeMove = 0;
      grp.loc = a.to;
      grp.absorb = 0;
      fx(g, { type: 'move', group: grp.id, from, to: a.to }, [grp.id]);
      log(g, `${from} → ${a.to}（${{ adj: '相邻移动', free: '无视通行路径', chain: '锁链', stronghold: '回据点', card: '地点牌', anywhere: '当前地点牌' }[a.mode] || ''}）`, [grp.id]); noteMove(g, grp, from, a.mode);
    }
    // 6) 拆除据点
    for (const grp of list.filter(x => x.submitted.kind === 'destroy')) {
      const want = grp.submitted.targets && grp.submitted.targets.length ? grp.submitted.targets : null;
      if (want) want.filter(id => { const o = G(g, id); return !o || !o.alive || !o.strongholds.includes(grp.loc); }).forEach(id => { log(g, `拆除失败：${(G(g, id) || {}).name} 在 ${grp.loc} 的据点已经不在了`, [grp.id]); delete grp.known[id + '@' + grp.loc]; });
      const at = grp.loc, hit = razeAt(g, grp, at, want), mine = !want || want.includes(grp.id) ? dropSh(grp, at) : 0;
      if (mine) { hit.push([{ name: '自己' }, mine]); razed(g, grp, at, mine, null); }
      fireAll(g, 'wreck', { loc: at, by: grp });
      log(g, hit.length ? `拆除了 ${at} 的 ${shSum(hit)} 个据点（${hit.map(([o, n]) => o.name + (n > 1 ? ` ${n}处` : '')).join('，')}）` : `${at} 没有可拆除的据点`, [grp.id]);
    }
    // 7) 吸收残灵 / 阿克夏之钥 / 放弃
    for (const grp of list.filter(x => x.submitted.kind === 'absorb')) absorbStep(g, grp);
    }
    akashaSync(g); // 携带者移动后，阿克夏之钥跟着走
    const AK = g.akasha; AK.progress = AK.progress || {};
    // 输入魔力要连续：这个行动点没在输魔的组，进度清零
    for (const grp of list) if (!(grp.submitted.kind === 'akasha' && grp.submitted.op === 'channel') && AK.progress[grp.id]) { delete AK.progress[grp.id]; log(g, '输入魔力中断，进度清零', [grp.id]); }
    let akWin = null;
    const akActions = list.filter(x => x.submitted.kind === 'akasha');
    akActions.sort((x, y) => Number(x.submitted.op === 'channel') - Number(y.submitted.op === 'channel'));
    for (const grp of akActions) {
      const a = grp.submitted;
      if (!a.op) { log(g, `${grp.name} 阿克夏之钥行动：${a.note || ''}`, 'gm'); continue; }
      if (a.op === 'carry') {
        if (AK.carrier || AK.loc !== grp.loc) { log(g, '没能携带阿克夏之钥（已被别人带走）', [grp.id]); continue; }
        AK.carrier = grp.id; AK.progress = {}; delete AK.secret;
        log(g, '你们携带了阿克夏之钥（携带中无法输入魔力）', [grp.id]); log(g, `阿克夏之钥在 ${grp.loc} 被人带走了，所有输入魔力的进度清零`); log(g, `${grp.name} 携带了阿克夏之钥`, 'gm');
        continue;
      }
      if (a.op === 'place') {
        if (AK.carrier !== grp.id) continue;
        AK.carrier = null; AK.loc = grp.loc;
        fx(g, { type: 'akasha', loc: grp.loc, place: true });
        log(g, `阿克夏之钥被放置在 ${grp.loc}`); log(g, `${grp.name} 放置了阿克夏之钥`, 'gm');
        continue;
      }
      if (a.op === 'channel') {
        if (AK.carrier || AK.loc !== grp.loc) { delete AK.progress[grp.id]; log(g, '阿克夏之钥不在这里了，输入魔力失败', [grp.id]); continue; }
        const need = pourNeed(g, grp); grp.poured = 1;
        AK.progress[grp.id] = (AK.progress[grp.id] || 0) + 1 + (SC ? sum1(g, grp.units.s, 'pourUp') + sum1(g, grp.units.u, 'pourUp') : 0);
        log(g, `对阿克夏之钥输入魔力 ${AK.progress[grp.id]}/${need}`, [grp.id]);
        log(g, `${grp.name} 输入魔力 ${AK.progress[grp.id]}/${need}`, 'gm');
        if (AK.progress[grp.id] >= need && !akWin) akWin = grp;
      }
    }
    // 侦查要在胜负前给出（结算顺序不变），胜利放到本行动点最后
    // 侦查结果：这个行动点里目标地点发生的进出
    for (const { grp, targets } of scouting) {
      if (gflag(grp, 'eyeScout')) { fireGrp(g, grp, 'eyeScout'); continue; } // 侦查被能力换成别的效果
      if (gflag(grp, 'oneScout')) { if (scoutOut(g, grp)) { log(g, '【巨目】：本回合已经侦查过，这次侦查被自动反制', [grp.id]); continue; } scoutAdd(g, grp); }
      for (const loc of targets) {
        { const z = loc !== before[grp.id] && scoutPin(g, grp) ? '这次侦查没有结果' : smogAt(g, grp, loc); if (z) { log(g, `侦查 ${loc}：${z}`, [grp.id]); continue; } }
        const others = aliveGroups(g).concat((g.groups || []).filter(o => !o.alive && before[o.id] === loc)).filter(o => o.id !== grp.id && !gflag(o, 'hide'));
        const at0 = o => shadowAt(g, o) || before[o.id], at1 = o => shadowAt(g, o) || o.loc, real = o => o.loc === loc;
        const units = others.filter(o => at0(o) === loc);
        const left = units.filter(o => at1(o) !== loc || !o.alive);
        const entered = others.filter(o => o.alive && at0(o) !== loc && at1(o) === loc);
        const sh = aliveGroups(g).filter(o => o.id !== grp.id && o.strongholds.includes(loc));
        const parts = [], face = new Map(units.concat(entered).map(o => [o, maskOf(g, grp, o)]));
        parts.push(units.length ? units.map(o => `${face.get(o).name}（${actOf[o.id] || '无行动'}${left.includes(o) ? (o.alive ? '，已离开' : '，已退场') : ''}）`).join('，') : '原本没有人');
        if (entered.length) parts.push('进入：' + entered.map(o => face.get(o).name).join('，'));
        const intel = { r: g.round, s: g.step, loc, units: units.map(o => ({ id: face.get(o).id, name: face.get(o).name, action: actOf[o.id] || '', left: left.includes(o) || undefined })), entered: entered.map(o => ({ id: face.get(o).id, name: face.get(o).name })), strongholds: sh.map(o => shSeen(o, loc)) };
        grp.intel.push(intel);
        sh.forEach(o => { grp.known[o.id + '@' + loc] = true; });
        fx(g, { type: 'scout', group: grp.id, loc, found: units.length + entered.length }, [grp.id]);
        log(g, `侦查 ${loc}：${parts.join('；')}${sh.length ? `；据点：${sh.map(o => shName(o, loc)).join('，')}` : '；没有别人的据点'}`, [grp.id]);
        offSync(g);
        const foes = units.filter(o => o.alive && !left.includes(o)).concat(entered).filter(real), seen = foes.concat(left.filter(o => o.alive && before[o.id] === loc)); // seen：离开了的也侦查到了
        fireGrp(g, grp, 'scouted', { loc, foes, seen, sh, saw: left.length + entered.length > 0 }); aliveGroups(g).filter(y => y !== grp && y.strongholds.includes(loc)).forEach(y => fireGrp(g, y, 'shSpied', { by: grp, loc })); seen.forEach(o => fireGrp(g, o, 'spied', { by: grp, loc }));
      }
    }
    for (const grp of list) { if (grp.submitted.kind !== 'absorb') grp.absorb = 0; grp.lastAction = grp.submitted; grp.lastAction.used = grp.submitted.kind === 'ability' && !grp.submitted.failed ? Math.min(grp.ap, grp.submitted.apNeed || 1) : 1; grp.ap -= grp.lastAction.used; if (grp.submitted.by) tally(g, grp.submitted.by, 'm', STEP_TALLY[grp.submitted.kind]); }
    log(g, `第${g.step}行动点结算完毕`, 'gm');
    acting.forEach(grp => { grp.submitted = null; });
    if (akWin) {
      g.phase = 'over'; g.winner = akWin.id;
      fx(g, { type: 'akashaWin', group: akWin.id, name: akWin.name, loc: AK.loc });
      log(g, `${akWin.name} 完成了输入魔力，唤醒阿克夏之钥并许愿——赢得了胜利！`);
      return;
    }
    for (const grp of list) {
      if (!grp.alive) continue; const act = grp.lastAction, n = act.used, alone = !aliveGroups(g).some(o => o !== grp && o.loc === grp.loc);
      if (act.kind !== 'pass') fireGrp(g, grp, 'apSpent', { n, act });
      fireGrp(g, grp, 'stepEnd', { n, act, alone });
    }
  }

  // ---------- 遭遇 / 宣战 ----------
  function detectEncounters(g, only) { // only：只看这些组所在的地点（行动阶段结束时的额外移动）
    if (g.phase === 'over') return;
    const byLoc = {};
    aliveGroups(g).forEach(grp => { if (!gflag(grp, 'ghost')) (byLoc[zoneLoc(g, grp)] = byLoc[zoneLoc(g, grp)] || []).push(grp); });
    let any = false;
    for (const loc in byLoc) {
      const here = byLoc[loc];
      if (here.length < 2 || (only && !here.some(x => only.includes(x.id)))) continue;
      const free = here.filter(x => !x.engaged);
      if (!free.length) continue;
      any = true;
      markMet(here);
      for (const grp of free) {
        grp.metR = g.round;
        grp.encounter = { loc, others: here.filter(o => o.id !== grp.id).map(o => o.id), decided: false, targets: [] };
        fx(g, { type: 'encounter', loc }, [grp.id]);
        log(g, `遭遇！${loc} 还有：${here.filter(o => o.id !== grp.id).map(o => o.name + (o.engaged ? '（交战中）' : '')).join('，')}`, [grp.id]);
      }
    }
    // 不在一起的组，相处计数清零
    aliveGroups(g).forEach(grp => { for (const o in grp.co) { const og = G(g, o); if (!og || og.loc !== grp.loc) delete grp.co[o]; } });
    if (!any) { aliveGroups(g).forEach(x => { delete x.rush; }); nextStepOrPhase(g); return; }
    g.phase = 'encounter'; log(g, '有组别遭遇，等待宣战或放弃', 'gm');
    for (const grp of aliveGroups(g)) if (grp.encounter && grp.alive) {
      const foes = grp.encounter.others.map(id => G(g, id)).filter(o => o.alive);
      if (grp.rush) { grp.encounter.targets = foes.map(o => o.id); if (grp.rush === 'force') grp.encounter.force = foes.map(o => o.id); grp.encounter.decided = true; log(g, `你们立即对 ${foes.map(o => o.name).join('，')} 宣战`, [grp.id]); }
      if (!aliveGroups(g).some(o => o !== grp && o.loc === grp.loc && o.hush === g.round + '/' + g.step)) fireGrp(g, grp, 'met', { foes, justMoved: !!grp.mv && grp.mv.r === g.round && grp.mv.step === g.step });
    }
    aliveGroups(g).forEach(x => { delete x.rush; });
    if (g.phase === 'encounter' && aliveGroups(g).every(x => !x.encounter || x.encounter.decided)) resolveEncounters(g);
  }
  function resolveEncounters(g) {
    const decls = [];
    for (const grp of aliveGroups(g).filter(x => x.encounter)) for (const o of grp.encounter.others.map(id => G(g, id))) {
      if (o.alive && !o.engaged && o.encounter && !(o.encounter.said || o.encounter.targets).includes(grp.id)) { (grp.encounter.said ||= grp.encounter.targets.slice()); if (o.hush !== g.round + '/' + g.step) fireGrp(g, grp, 'snub', { foe: o }); } // 遭遇了，但对方没有对你们宣战
    }
    aliveGroups(g).forEach(grp => { if (grp.encounter && grp.encounter.targets.length) decls.push({ from: grp.id, to: grp.encounter.targets.slice(), loc: grp.encounter.loc, dash: grp.encounter.charge || [], force: grp.encounter.force || [] }); });
    // 没有宣战的同处组：计数；连续2行动点未宣战 → 强制互相宣战
    const forced = [];
    aliveGroups(g).forEach(grp => {
      if (!grp.encounter) return;
      for (const oid of grp.encounter.others) {
        const o = G(g, oid);
        if (o.engaged || !o.alive || gflag(o, 'noWar') || gflag(grp, 'noWar')) continue;
        const involved = decls.some(d => (d.from === grp.id && d.to.includes(oid)) || (d.from === oid && d.to.includes(grp.id)));
        if (involved) { delete grp.co[oid]; continue; }
        if (!g.step) continue; // 第1行动点之前的那次遭遇，不算“连续两个行动点没宣战”
        grp.co[oid] = (grp.co[oid] || 0) + 1;
        if (grp.co[oid] >= 2 && grp.id < oid) forced.push([grp.id, oid, grp.loc]);
      }
    });
    const met = aliveGroups(g).filter(grp => grp.encounter);
    aliveGroups(g).forEach(grp => { grp.encounter = null; });
    const stop1 = (y, hook, foe) => ['s', 'u'].some(k => !y.units[k].dead && fireScript(g, y.units[k], hook, null, { foe, first: true }));
    for (const d of decls) d.to = d.to.filter(tid => { const t = G(g, tid), y = G(g, d.from); if (!t || !t.alive || !y.alive || t.engaged || t.loc !== d.loc || !stop1(t, 'warStop', y)) return true; log(g, `${t.name} 取消了 ${y.name} 的宣战`, [t.id, y.id]); return false; });
    g.decls = [];
    for (const d of decls) {
      const from = G(g, d.from);
      for (const tid of d.to) {
        const t = G(g, tid);
        if (!t || !t.alive || !from.alive || zoneLoc(g, t) !== d.loc) continue;
        if (gflag(t, 'noWar')) { log(g, `${t.name} 现在无法被宣战`, [from.id, t.id]); continue; }
        fireGrp(g, t, 'declared', { foe: from });
        const mutual = decls.some(z => z.from === tid && z.to.includes(d.from)); from.chose = g.round; if (mutual) t.chose = g.round;
        if (d.force.includes(tid)) { joinBattle(g, d.loc, [from.id, t.id], from.id); log(g, `${from.name} 对 ${t.name} 宣战，视为对方迎战`, [from.id, t.id]); continue; }
        if (d.dash.includes(tid)) { // 冲阵：对方无条件迎战，并跳过备战环节
          t.skipPrep = g.round; joinBattle(g, d.loc, [from.id, t.id], from.id); log(g, `${from.name} 冲阵宣战，${t.name} 无条件迎战，并跳过备战环节`, [from.id, t.id]); fireGrp(g, from, 'dashed', { foe: t }); continue;
        }
        if (mutual) { if (!from.engaged || !t.engaged) { joinBattle(g, d.loc, [from.id, t.id], [from.id, t.id]); log(g, `${from.name} 与 ${t.name} 互相宣战，${d.loc} 将进入战斗`, [from.id, t.id]); } continue; }
        if (t.engaged) { joinBattle(g, (g.battles.find(z => z.id === t.battle && !z.over) || d).loc, [from.id], from.id); log(g, `${from.name} 加入了 ${d.loc} 的战斗`, battleVis(g, d.loc)); continue; }
        let x = g.decls.find(z => z.to === tid);
        if (!x) { x = { to: tid, from: [], loc: d.loc, status: 'await' }; g.decls.push(x); }
        if (!x.from.includes(from.id)) x.from.push(from.id);
      }
    }
    for (const [a, b, loc] of forced) {
      log(g, `${G(g, a).name} 与 ${G(g, b).name} 在 ${loc} 连续两个行动点未宣战，强制互相宣战（强迫战斗）`, [a, b]);
      log(g, `强迫战斗：${G(g, a).name} vs ${G(g, b).name} @${loc}`, 'gm');
      G(g, a).co = {}; G(g, b).co = {};
      joinBattle(g, loc, [a, b], [a, b], true);
    }
    // 强迫战斗已确定，移除冲突的待回应宣战，保留其他组之间的宣战。
    const committed = new Set(forced.flatMap(([a, b]) => [a, b]));
    for (const x of g.decls) x.from = x.from.filter(id => !committed.has(id));
    g.decls = g.decls.filter(x => !committed.has(x.to) && x.from.length);
    for (const x of g.decls) {
      const t = G(g, x.to);
      absorbInterrupt(g, t, '被宣战');
      log(g, `${x.from.map(id => G(g, id).name).join('，')} 对你宣战！选择迎战或逃离`, [t.id]);
      x.from.forEach(id => log(g, `你对 ${t.name} 宣战了，等待对方回应`, [id]));
    }
    for (const grp of met) if (grp.alive && !grp.engaged && !decls.some(d => d.from === grp.id || d.to.includes(grp.id))) { const l0 = grp.loc; fireGrp(g, grp, 'peace'); if (grp.loc !== l0) (g.late ||= []).push(grp.id); }
    if (g.decls.length) g.phase = 'answer';
    else nextStepOrPhase(g);
  }
  function battleVis(g, loc) { const b = g.battles.find(x => x.loc === loc && !x.over); return b ? b.groups.slice() : 'all'; }
  function canFlee(g, grp) {
    if (gflag(grp, 'noFlee')) return { ok: false, why: '能力写明无法逃离' }; if (fearStop(g, grp)) return { ok: false, why: FEAR(g, grp) };
    const locCards = grp.units.u.hand.filter(id => g.cards[id].kind === 'loc');
    if (!locCards.length && !grp.strongholds.length) return { ok: false, why: '没有地点牌也没有据点' };
    if (grp.fledRound === g.round - 1 || grp.fledRound === g.round) return { ok: false, why: '上回合内已经逃离过' };
    if (g.round <= grp.noCardsUntil) return { ok: false, why: '逃离后的限制期间' };
    const all = mapOf(g).nodes.map(n => n.id); // 伽蓝的丝线可以当任意地点牌
    const dests = [...new Set(locCards.flatMap(id => g.cards[id].loc === '*' ? all : [g.cards[id].loc]).concat(grp.strongholds))].filter(l => l !== grp.loc && all.includes(l));
    return dests.length ? { ok: true, dests } : { ok: false, why: '没有其他可逃离的地点' };
  }
  function answer(g, grp, a) {
    const x = g.decls.find(z => z.to === grp.id && z.status === 'await');
    if (!x) throw new Error('没有需要回应的宣战');
    if (a.choice === 'flee') {
      const f = canFlee(g, grp); if (!f.ok) throw new Error('不能逃离：' + f.why);
      if (!f.dests.includes(a.to)) throw new Error('只能逃到弃置的地点牌对应地点或自己的据点');
      const u = grp.units.u;
      const locs = u.hand.filter(id => g.cards[id].kind === 'loc');
      const names = locs.map(id => g.cards[id].name).join('、');
      locs.forEach(id => discardCard(u, id));
      const stopper = x.from.map(id => G(g, id)).find(y => y && y.alive && ['s', 'u'].some(k => !y.units[k].dead && fireScript(g, y.units[k], 'fleeStop', null, { foe: grp, first: true })));
      if (stopper) { // 逃离被反制：照常弃掉地点牌，改为迎战
        x.status = 'fight'; joinBattle(g, x.loc, [grp.id].concat(x.from), x.from);
        log(g, `${grp.name} 的逃离被 ${stopper.name} 反制了，${x.loc} 将进入战斗`, [grp.id].concat(x.from)); maybeEndAnswer(g); return;
      }
      const from = grp.loc, saw = [...new Set(onSite(g, grp).concat(x.from))];
      grp.loc = a.to; grp.fledRound = g.round; grp.noCardsUntil = g.round + 1; grp.ap = 0; akashaSync(g);
      x.status = 'fled';
      const shy = gflag(grp, 'hide'), seen = shy ? [grp.id] : saw; if (shy) log(g, `${grp.name} 逃离了！（没有公开弃置的地点牌）`, saw.filter(id => id !== grp.id));
      fx(g, { type: 'move', group: grp.id, from: x.loc, to: a.to, flee: true }, seen);
      if (!shy) log(g, `${grp.name} 逃离时弃置了 ${locs.length} 张地点牌${names ? `（${names}）` : ''}`, saw);
      log(g, `${grp.name} 逃往 ${a.to}`, seen); if (!shy) trail(g, saw, grp, from, a.to, '逃离'); noteMove(g, grp, from, 'flee');
      log(g, `${grp.name} 从 ${from} 逃往 ${a.to}`, 'gm');
      // 追击：宣战方篡者仍有移动方式时，可以立刻移动一次，并对新地点的组宣战（对方不能再逃）
      for (const did of x.from) {
        const dg = G(g, did);
        if (!dg || !dg.alive || dg.engaged || !pursueWays(g, dg).length) continue;
        (g.pursuits = g.pursuits || []).push({ from: did, fled: grp.id, status: 'await' });
        log(g, `${grp.name} 逃离了。你们可以立刻移动一次追击，并对新地点的组宣战（被宣战的组不能逃离）`, [did]);
      }
    } else {
      x.status = 'fight'; grp.chose = g.round;
      joinBattle(g, x.loc, [grp.id].concat(x.from), x.from);
      log(g, `${grp.name} 迎战！${x.loc} 将进入战斗`, [grp.id].concat(x.from));
    }
    maybeEndAnswer(g);
  }
  function maybeEndAnswer(g) {
    if (g.phase !== 'answer') return;
    if (g.decls.every(z => z.status !== 'await') && !(g.pursuits || []).some(p => p.status !== 'done')) { g.decls = []; g.pursuits = []; nextStepOrPhase(g); }
  }
  // 追击可用的移动方式：相邻（本回合还没走过）、锁链、回据点、地点牌
  const stepCards = (g, grp) => ['s', 'u'].reduce((n, k) => { const u = grp.units[k]; return n + (!u.dead && flag(u, 'twoStep') ? u.hand.filter(id => !frozenOn(g, g.cards[id])).length : 0); }, 0);
  function pursueWays(g, grp) {
    if (gflag(grp, 'twoStep')) return grp.adjMoved || !stepCards(g, grp) ? [] : adjMoves(g, grp.loc, grp).map(m => ({ mode: 'adj', to: m.to }));
    const loc = grp.loc; const out = []; const seen = new Set();
    const add = w => { if (w.to !== loc && !seen.has(w.to)) { seen.add(w.to); out.push(w); } };
    if (!grp.adjMoved) adjMoves(g, loc, grp).forEach(m => add({ mode: 'adj', to: m.to }));
    chainMoves(g, loc, grp).forEach(to => add({ mode: 'chain', to }));
    if (!gflag(grp, 'noShMove')) grp.strongholds.forEach(to => add({ mode: 'stronghold', to }));
    if (!grp.adjMoved && grp.freeMove) freeMoves(g, loc).forEach(to => add({ mode: 'free', to }));
    if (g.round > grp.noCardsUntil && !grp.units.u.dead && !(gflag(grp, 'noCardMove') && PH(g.phase) === 'action')) grp.units.u.hand.concat(grp.units.s.dead ? [] : grp.units.s.hand.filter(id => (g.cards[id] || {}).anyLoc)).forEach(id => { const c = g.cards[id]; if (!isLoc(c) || frozenOn(g, c)) return;
      if (c.anyLoc) mapOf(g).nodes.forEach(n => add({ mode: 'card', to: n.id, card: id })); else if (c.loc === '*' || c.loc === loc) mapOf(g).nodes.forEach(n => add({ mode: c.loc === '*' ? 'card' : 'anywhere', to: n.id, card: id })); else if (!forestBar(g, grp, c.loc)) add({ mode: 'card', to: c.loc, card: id }); });
    return out;
  }
  function pursue(g, grp, a) {
    if (g.phase !== 'answer') throw new Error('现在不能追击');
    const pu = (g.pursuits || []).find(p => p.from === grp.id && p.status !== 'done');
    if (!pu) throw new Error('没有可以追击的对象');
    if (pu.status === 'await') {
      if (a.skip) { pu.status = 'done'; log(g, '不追击', [grp.id]); return maybeEndAnswer(g); }
      const w = pursueWays(g, grp).find(x => x.to === a.to);
      if (!w) throw new Error('不能这样移动');
      if (w.card && !locUse(g, grp, w.card)) throw new Error('没有这张地点牌');
      if (w.mode === 'free') grp.freeMove = 0;
      if (w.mode === 'adj' || w.mode === 'free') { grp.adjUsed = (grp.adjUsed || 0) + 1; grp.adjMoved = grp.adjUsed >= (grp.adjMax != null ? grp.adjMax : 1); }
      const from = grp.loc; grp.loc = w.to; grp.absorb = 0; akashaSync(g);
      fx(g, { type: 'move', group: grp.id, from, to: w.to }, [grp.id]);
      log(g, `追击：${from} → ${w.to}`, [grp.id]); noteMove(g, grp, from, w.mode);
      const here = aliveGroups(g).filter(o => o.id !== grp.id && o.loc === w.to);
      pu.at = w.to; pu.others = here.map(o => o.id); pu.status = here.length ? 'declare' : 'done';
      if (!here.length) log(g, `${w.to} 没有其他组`, [grp.id]);
      return maybeEndAnswer(g);
    }
    // 到了新地点：宣战（被宣战的组不能以任何形式离开，直接进入战斗）
    const ts = (a.targets || []).filter(id => pu.others.includes(id) && G(g, id).alive && G(g, id).loc === pu.at);
    if (ts.length) {
      const b = joinBattle(g, pu.at, [grp.id].concat(ts), grp.id);
      b.lockedIds = [...new Set((b.lockedIds || []).concat(ts))];
      log(g, `${grp.name} 追击到 ${pu.at}，对 ${ts.map(id => G(g, id).name).join('，')} 宣战！被追击宣战不能逃离，将进入战斗`, [grp.id].concat(ts));
      log(g, `追击宣战：${grp.name} → ${ts.map(id => G(g, id).name).join('，')} @${pu.at}`, 'gm');
    } else log(g, '到了之后不宣战', [grp.id]);
    pu.status = 'done';
    maybeEndAnswer(g);
  }
  // 见过面的组（遭遇或同场战斗）：用于持续展示见面信息（人造物的范型组合等）
  function markMet(list) {
    for (const a of list) for (const b of list) if (a !== b) { a.met = a.met || {}; a.met[b.id] = true; }
  }
  function joinBattle(g, loc, gids, declarer, forced) {
    let b = g.battles.find(x => x.loc === loc && !x.over);
    if (!b) { if (loc === MIX) b = g.battles.find(x => !x.over && !x.started && gids.some(id => G(g, id).battle === x.id)); if (!b) b = { id: 'b' + (g.nextId++), loc, groups: [], declarer: [].concat(declarer)[0], forced: !!forced, started: false, over: false, round: 0, order: [], cur: 0, actionsLeft: 0, damaged: false, pending: null, rolls: {}, post: {}, log: [] }; g.battles.push(b); }
    b.declarers = [...new Set((b.declarers || [b.declarer]).concat(declarer))];
    if (forced) {
      b.forced = true;
      b.forcedIds = [...new Set((b.forcedIds || []).concat(gids))];
    }
    for (const id of gids) {
      if (!b.groups.includes(id)) b.groups.push(id); const grp = G(g, id); absorbInterrupt(g, grp, '进入战斗'); if (!grp.engaged) grp.apLeft = grp.ap; grp.engaged = true; grp.battle = b.id; grp.ap = 0; grp.absorb = 0; grp.foughtRound = g.round;
      const pr = g.akasha && g.akasha.progress; if (pr && pr[id]) { delete pr[id]; log(g, '进入战斗，对阿克夏之钥输入魔力中止，进度清零', [id]); }
    }
    markMet(b.groups.map(id => G(g, id)));
    return b;
  }
  function nextStepOrPhase(g) {
    g.phase = 'action';
    if (g.late && g.late.length) { const l = g.late; g.late = null; g.phase = 'action'; detectEncounters(g, l); return; } // 遭遇窗口之后又移动了的组：补一次遭遇判定
    if (actingGroups(g).length) { g.step++; log(g, `行动阶段 · 第${g.step}行动点`); return; } // 行动点多的组可以继续走
    if (g.actEnd !== g.round) { g.actEnd = g.round; for (const z of (g.doom || []).slice()) if (z.r <= g.round) { g.doom = g.doom.filter(q => q !== z); const t = U(g, z.t); if (t && !t.dead) { log(g, `【死亡新闻】${unitLabel(g, t)} 死亡，死因：${z.text}`, 'all'); t.lastHitBy = z.by; t.lastRef = ''; killUnit(g, t, null); } } fireAll(g, 'actionEnd'); }
    if (holdG(g, 'next')) return;
    if (g.late && g.late.length) { const l = g.late; g.late = null; detectEncounters(g, l); return; }
    // 行动阶段结束
    if (g.battles.some(b => !b.over)) { g.phase = 'preparation'; offSync(g); aliveGroups(g).forEach(x => x.ready = !x.engaged || x.skipPrep === g.round); log(g, '行动阶段结束，交战的组进入备战阶段'); if (aliveGroups(g).every(x => x.ready)) { startBattles(g); return; } aliveGroups(g).filter(x => x.engaged && x.skipPrep !== g.round).forEach(x => { fireTrig(g, x, 'preparation'); for (const k of ['s', 'u']) firePrepare(g, x, x.units[k]); }); }
    else { g.phase = 'end'; offSync(g); log(g, '行动阶段结束，本回合没有战斗'); }
  }

  // ---------- 战斗 ----------
  function startBattles(g) {
    if (SC && g.eveR !== g.round) { g.eveR = g.round; aliveGroups(g).filter(x => !x.engaged).forEach(x => fireGrp(g, x, 'battleEve', {})); }
    if (holdG(g, 'eve')) return; if (g.phase === 'preparation' && aliveGroups(g).some(x => !x.ready)) return;
    g.phase = 'battle'; offSync(g);
    for (const b of g.battles.filter(x => !x.over && !x.started)) {
      b.started = true; b.round = 1;
      b.groups.forEach(id => { const x = G(g, id); x.prevBattleRound = x.battleRound; x.battleRound = g.round; x.vs ||= {}; b.groups.forEach(o => { if (o !== id) x.vs[o] = g.round; }); });
      b.groups.forEach(id => { b.rolls[id] = 1 + Math.floor(rngNext(g) * 100); });
      if (SC) b.groups.slice().forEach(id => { const w = G(g, id).units; fireAll(g, 'd100', { w: w.s.dead ? w.u : w.s, n: b.rolls[id] }); }); // 排先后手投的也是100面骰
      computeOrder(g, b);
      if (b.order.length < 2) { finishBattle(g, b, '对手不在了'); continue; }
      emitEvent(g, 'BATTLE_START', { battle: b.id, loc: b.loc, order: b.order }, b.groups);
      fx(g, { type: 'battleStart', loc: b.loc, order: b.order.slice(), rolls: Object.assign({}, b.rolls), agi: Object.fromEntries(b.order.map(id => [id, agiOf(G(g, id))])) }, b.groups);
      log(g, `${b.loc} 战斗开始！行动顺序：${b.order.map(id => G(g, id).name).join(' → ')}${b.forced ? '（强迫战斗：双方篡者最后一划秘钥不可使用）' : ''}`, b.groups);
      for (const id of b.order) {
        const grp = G(g, id);
        for (const u of Object.values(grp.units)) {
          if (u.dead || !hasAb(u, '勇者之证')) continue;
          const n = Object.values(u.attrs).filter(rank => rank <= 1).length;
          if (!n) continue;
          applyStat(g, grp, u, 'dmg', n);
          (u.tmpStats ||= []).push({ stat: 'dmg', n, until: 'battleEnd', src: '勇者之证' });
          log(g, `【勇者之证】${unitLabel(g, u)}伤害基准+${n}，持续到战斗结束`, [id]);
        }
        fireTrig(g, grp, 'battleStart');
      }
      for (const id of b.order.slice()) for (const k of ['s', 'u']) if (!b.over) fireScript(g, G(g, id).units[k], 'battleBegin', b);
      fireTurnBegin(g, b);
      if (!hold(g, b, 'draw')) roundDraw(g, b);
    }
    log(g, '战斗阶段开始', 'gm');
    for (const x of aliveGroups(g)) if (!x.engaged) fireGrp(g, x, 'battleBegin');
    checkBattlePhaseOver(g);
  }
  function computeOrder(g, b) {
    const live = b.groups.filter(id => G(g, id).alive);
    b.order = live.sort((x, y) => {
      const fx1 = flag(G(g, x).units.s, 'first'), fy1 = flag(G(g, y).units.s, 'first'); if (fx1 !== fy1) return fx1 ? -1 : 1;
      const ax = agiAs(b, G(g, x)), ay = agiAs(b, G(g, y));
      if (ay !== ax) return ay > ax ? 1 : -1;
      const ds = b.declarers || [b.declarer];
      if (ds.includes(x) !== ds.includes(y)) return ds.includes(x) ? -1 : 1;
      return b.rolls[x] - b.rolls[y];
    });
    b.cur = 0;
  }
  function agiOf(grp) { const s = grp.units.s; return s.dead ? (grp.heirAgi != null ? grp.heirAgi : -1) : (s.attrs.agi || 0); }
  // 排行动顺序时的敏捷：有的能力视为无穷大 / 无穷小
  function agiAs(b, grp) { const s = grp.units.s; if (!s.dead) for (const a of s.abilities) { const d = scriptOf(a), v = d && d.agiAs ? d.agiAs(b, a, CUR_G) : null; if (v != null) return v; } return agiOf(grp); }
  function drawForBattleRound(g, b) {
    for (const id of b.order) for (const u of Object.values(G(g, id).units)) {
      if (u.dead || !hasAb(u, '缠战不息') || u.hand.length >= b.round) continue;
      const n = draw(g, u, b.round - u.hand.length);
      if (n) log(g, `【缠战不息】摸${n}张牌`, [id]);
    }
  }
  function beginTurn(g, b) {
    const grp = G(g, b.order[b.cur]);
    emitEvent(g, 'TURN_START', { battle: b.id, round: b.round, group: grp.id }, b.groups);
    const s = grp.units.s;
    b.actionsLeft = s.dead ? Math.max(1, grp.units.u.actions || 1) : s.actions;
    const gu = grp.units.u; b.uLeft = !gu.dead && gu.ownActions ? gu.ownActions : 0; // 魔眼使：篡者独立的动作
    if (b.round === 1) {
      const loss = u => u.interference?.round === g.round && !hasAb(u, '目醒') ? u.interference.count : 0;
      b.actionsLeft = Math.max(0, b.actionsLeft - loss(s.dead ? gu : s));
      b.uLeft = Math.max(0, b.uLeft - loss(gu));
    }
    b.actionsLeft = Math.max(0, b.actionsLeft + (fireScript(g, s.dead ? gu : s, 'actions', b) || 0));
    if (b.preN) { b.actionsLeft = 1; b.uLeft = 0; log(g, `${grp.name} 抢先行动一次`, b.groups); fx(g, { type: 'turn', group: grp.id, actions: 1, round: b.round }, b.groups); return; }
    for (const y of [s, gu]) if (y.actDebt) { b.actionsLeft = Math.max(0, b.actionsLeft - y.actDebt); delete y.actDebt; } // 先付掉的动作
    if (b.uLeft) b.uLeft = Math.max(0, b.uLeft + (fireScript(g, gu, 'actions', b) || 0));
    if (SC) for (const y of aliveGroups(g)) if (y.loc === b.loc) for (const k of ['s', 'u']) { const n = fireScript(g, y.units[k], 'actsOf', null, { who: grp }) || 0; if (n < 0 && y !== grp && flag(s.dead ? gu : s, 'noActLoss')) continue; b.actionsLeft = Math.max(0, b.actionsLeft + n); if (b.uLeft) b.uLeft = Math.max(0, b.uLeft + n); }
    { const z = fireScript(g, s.dead ? gu : s, 'actFix', b, { first: true }); if (z != null && z !== undefined) b.actionsLeft = z; } // actFix：动作数恒定为多少
    if (b.only1) { delete b.only1; b.actionsLeft = 1; b.uLeft = 0; } // 【金光护体】的额外行动
    log(g, `轮到 ${grp.name}（动作 ${b.actionsLeft}${b.uLeft ? `，篡者独立动作 ${b.uLeft}` : ''}）`, b.groups);
    fx(g, { type: 'turn', group: grp.id, actions: b.actionsLeft, round: b.round }, b.groups);
    if (SC) for (const id of b.groups.slice()) if (!b.over && G(g, id).alive) fireGrpIn(g, G(g, id), 'anyTurn', b, { who: grp }); // 有组开始行动时
  }
  function curGroup(g, b) { return G(g, b.order[b.cur]); }
  function endTurn(g, b) {
    if (b.pending) throw new Error('还有没结算完的攻击');
    if (b.preN) { const y = curGroup(g, b), t = y.units.s.dead ? y.units.u : y.units.s; if (b.actionsLeft < 1) t.actDebt = (t.actDebt || 0) + 1; b.preN--; b.order.splice(b.cur, 1); b.cur--; if (!b.preN) delete b.preN; }
    // 找下一个活着的组
    let n = b.cur + 1;
    while (n < b.order.length && !G(g, b.order[n]).alive) n++;
    if (n < b.order.length) { b.cur = n; beginTurn(g, b); return; }
    // 一个战斗轮结束
    for (const id of b.groups) { const y = G(g, id); y.fullTurn = g.round; } // 本回合至少打满过一轮
    for (const id of b.groups) if (G(g, id).alive) for (const k of ['s', 'u']) { fireScript(g, G(g, id).units[k], 'turnEnd', b); revertTmp(g, G(g, id).units[k], 'turnEnd'); }
    if (!hold(g, b, 'tail')) roundTail(g, b);
  }
  // b.cut={by}：正在行动的组立即结束行动（它是本轮最后一组时，出手的一方多一次1动作的行动）；{skip}：自己跳过这次行动
  function cutTurn(g, b) {
    const z = b.cut; delete b.cut; if (b.over || !b.order.length) return; const cur = curGroup(g, b);
    if (z.skip) { if (cur.id === z.skip) endTurn(g, b); return; }
    const me = G(g, z.by); if (!me || !me.alive || cur === me) return;
    delete b.abilitySeries; b.queue = (b.queue || []).filter(q => q.from.split(':')[0] !== cur.id);
    log(g, `${cur.name} 的行动被 ${me.name} 终止了`, b.groups);
    let n = b.cur + 1; while (n < b.order.length && !G(g, b.order[n]).alive) n++;
    if (n < b.order.length) { b.cur = n; beginTurn(g, b); return; }
    b.order = b.order.filter(id => id !== me.id).concat(me.id); b.cur = b.order.length - 1; b.only1 = 1; beginTurn(g, b);
  }
  // 把一组从战斗里移到别处（不算战术撤离）
  function ejectNow(g, b, id, to) {
    const y = G(g, id); if (!y || !y.alive || b.over || b.lockedIds?.includes(id) || !b.groups.includes(id)) return;
    const cur = b.order[b.cur], i = b.order.indexOf(id), last = i === b.order.length - 1, from = y.loc;
    log(g, `${y.name} 被移动到了别处，离开了战斗`, b.groups); (b.leavers ||= []).push({ id: y.id, name: y.name, how: '被移离战场', round: b.round }); b.order = b.order.filter(z => z !== id); b.groups = b.groups.filter(z => z !== id);
    y.engaged = false; y.battle = null; y.absorb = 0; y.loc = to; akashaSync(g); fx(g, { type: 'move', group: id, from, to }, [id]); log(g, `你们被移动：${from} → ${to}`, [id]); noteMove(g, y, from, 'pull');
    if (!b.started) return; if (b.groups.filter(z => G(g, z).alive).length < 2) { finishBattle(g, b, `${y.name} 被移离战场`); return; }
    if (cur !== id) b.cur = Math.max(0, b.order.indexOf(cur)); else if (last) { b.cur = b.order.length - 1; endTurn(g, b); } else { b.cur = i; beginTurn(g, b); }
  }
  function roundTail(g, b) {
    if (b.queue && b.queue.length && !b.over) { b.tailQ = 1; return; } // 轮末追加的攻击先打完
    const live = b.groups.filter(id => G(g, id).alive);
    if (b.last && b.round >= b.last && live.length > 1) { finishBattle(g, b, `能力写明战斗在第${b.last}轮结束时结束`); return; }
    if (b.arena && live.length > 1) { if (b.round % 4 === 0) { log(g, '【决斗场】每4轮一次的准备阶段补给', b.groups); live.forEach(id => ['s', 'u'].forEach(k => supplyOne(g, G(g, id).units[k]))); } }
    else if ((!b.damaged && !(b.long && b.round < b.long)) || live.length < 2) { finishBattle(g, b, live.length < 2 ? '只剩一组' : '本轮没有造成伤害的有色攻击'); return; }
    b.round++; if (b.jump) { if (b.jump > b.round) { log(g, `跳过第${b.round}轮到第${b.jump - 1}轮`, b.groups); b.round = b.jump; } delete b.jump; } b.damaged = false; offSync(g);
    computeOrder(g, b);
    log(g, `${b.loc} 第${b.round}战斗轮`, b.groups);
    fireTurnBegin(g, b);
    if (!hold(g, b, 'draw')) roundDraw(g, b);
  }
  function roundDraw(g, b) { drawForBattleRound(g, b); const e = (b.early || []).filter(id => G(g, id).alive); delete b.early; if (e.length) { b.order = e.concat(b.order); b.preN = e.length; } beginTurn(g, b); }
  function fireTurnBegin(g, b) { for (const id of b.order) for (const k of ['s', 'u']) fireScript(g, G(g, id).units[k], 'turnBegin', b); }
  function finishBattle(g, b, why) {
    if (b.chain) {
      b.chain.window = null;
      // 强制撤退或 GM 结束战斗时，尚未执行的帧也要有对应的出栈记录。
      while (b.chain.frames.length) {
        const f = Chain.popNext(b.chain);
        f.status = 'negated';
        chainEvent(g, b, 'CHAIN_NEGATED', f);
        chainEvent(g, b, 'CHAIN_POP', f);
      }
    }
    b.over = true; b.pending = null; delete b.abilitySeries; delete b.queue;
    for (let d; (d = nextDying(g, b));) fieldDeath(g, d);
    const deadNames = b.groups.map(id => G(g, id)).filter(x => x && !x.alive).map(x => x.name);
    const fullWhy = why === '只剩一组' && deadNames.length ? `${deadNames.join('、')} 已退场，战斗结束`
      : why === '本轮没有造成伤害的有色攻击' ? '本轮没有造成伤害的有色攻击（规则判定自动休战）'
      : why;
    b.why = fullWhy;
    b.endRound = b.round;
    b.summary = {
      groups: b.groups.map(id => {
        const y = G(g, id);
        if (!y) return null;
        return {
          id: y.id, name: y.name, alive: !!y.alive,
          s: { hp: y.units.s.hp, hpMax: y.units.s.hpMax, dead: !!y.units.s.dead },
          u: { hp: y.units.u.hp, hpMax: y.units.u.hpMax, dead: !!y.units.u.dead },
        };
      }).filter(Boolean),
      leavers: (b.leavers || []).map(x => Object.assign({ id: x.id, name: x.name, how: x.how, round: x.round }, x.to ? { to: x.to } : {})), // to：看得到方向的才有
    };
    emitEvent(g, 'BATTLE_END', { battle: b.id, why: fullWhy, endRound: b.endRound, summary: b.summary }, b.groups);
    fx(g, { type: 'battleEnd', loc: b.loc, why: fullWhy }, b.groups);
    for (const id of b.groups) { const gg = G(g, id); for (const k of ['s', 'u']) revertTmp(g, gg.units[k], 'battleEnd'); }
    offSync(g);
    log(g, `${b.loc} 的战斗结束（${fullWhy}）。可以选择战术撤离，并进行能力替换`, b.groups);
    for (const id of b.groups) {
      const grp = G(g, id); if (!grp.alive) continue;
      const may = grp.replacements > 0 && !grp.units.s.dead && !swapBan(g, grp.units.s);
      const offer = may ? drawPool(g, 2 + (grp.offerExtra || 0) + (gflag(grp, 'moreOffer') ? 1 : 0)).concat((grp.held || []).filter(p => offerItem(g, p))) : [];
      // 在大奖地点击杀了幻身：这次替换额外把该地点的大奖作为选项
      const zl = (b.prizeFor || {})[id];
      if (zl && may) prizesAt(g, zl).forEach(z => offer.push(z.pid));
      b.post[id] = { retreat: null, offer, replaced: offer.length ? null : 'skip' };
      if (!offer.length) fireGrp(g, grp, 'noReplace', {});
    }
    if (b.arena) arenaOver(g, b);
    checkBattlePhaseOver(g);
  }
  // ---------- 地点大奖 ----------
  function prizesAt(g, loc) { return (g.prizes || []).filter(z => z.location === loc && !z.holder); }
  function offerItem(g, pid) { return g.pool.find(x => x.pid === pid) || (g.prizes || []).find(z => z.pid === pid && !z.holder) || null; }
  const RULE_MEMO = new Map();
  const poolRule = p => { const k = p.name + '\n' + p.body; let r = RULE_MEMO.get(k); if (r === undefined) { r = AN ? AN.analyze(p.name, p.body || '', p.fx || '') : {}; r = { noPool: !!r.noPool }; RULE_MEMO.set(k, r); } return r; };
  // 现在不能替换的原因（整名幻身）
  const swapBan = (g, s) => (flag(s, 'noSwap') ? '有能力写明你无法替换技能或宝具' : aliveGroups(g).some(y => ['s', 'u'].some(k => !y.units[k].dead && y.units[k].abilities.some(a => { const d = scriptOf(a); return d && d.banSwap && d.banSwap(g); }))) ? '有能力写明现在所有幻身都不能替换技能和宝具' : '');
  // 这项能力不能被换下的原因
  function swapBlock(g, s, old, opt) { // opt = 要换上的那项（有 location 的是大奖）
    if (!old) return '要选一项被替换的能力';
    if (old.name === '库洛之书' || old.name === '夜天之书' || (old.name === '电子之躯' && s.electronic)) return '这项能力不可替换';
    if (old.type === 'class') return '职阶能力不能被替换';
    const kp = (rawScript(old) || {}).keep; if ((old.off || []).some(e => e.seal)) return '进入茧封的能力不可替换';
    if ((typeof kp === 'function' ? kp(g, s, opt) : kp) || (old.sv && old.sv.keep) || (old.fx && old.fx.keep) || old.tempAb) return '这项能力不可替换';
    return swapBan(g, s);
  }
  const canGain = (g, s, opt) => { const nd = SC && SC.get(SC.find(opt.name, opt.body)); return nd && nd.notCls === s.cls ? `【${opt.name}】写明${s.cls}不能替换上它` : ''; };
  const swapOlds = (g, s, only) => s.abilities.filter(a => (!only || a.id === only) && !swapBlock(g, s, a));
  // 没用上的选项放回地图；gone 直接移除；有【残箱吞噬】这类能力时移除并回血
  function releaseOffer(g, grp, pids, gone) {
    const s = grp.units.s, scrap = flag(s, 'scrap'); let n = 0;
    for (const pid of pids) {
      const x = g.pool.find(y => y.pid === pid); if (!x || (grp.held || []).includes(pid)) continue;
      x.offered = false; if (gone || scrap) { g.pool = g.pool.filter(y => y !== x); n++; }
    }
    if (n) log(g, `${n}项没有用上的技能/宝具被移除，不会回到地图`, [grp.id]);
    if (n && scrap) scrapHeal(g, s, n);
  }
  function scrapHeal(g, s, n) { const h = s.hp; s.hp = Math.min(s.hpMax, s.hp + healAmt(g, s, 2 * n)); if (s.hp > h) { log(g, `${unitLabel(g, s)} 回复${s.hp - h}HP`, [s.ref.split(':')[0]]); healed(g, s, s.hp - h); } }
  // 技能给的替换：从 pids 里选一项，换掉自己的一项能力。
  // o.free 不消耗次数；o.old 只换这一项；o.must 必须换；o.times 最多换几次；o.goneOld 换下来的移除；o.gone 没用上的和换下来的都移除；o.hold 不换也先留着
  function offerSwap(g, u, a, pids, o = {}) {
    const grp = grpOfUnit(g, u), s = grp.units.s; pids = pids.filter(p => offerItem(g, p));
    if (!pids.length) return false;
    pids.forEach(p => { const x = g.pool.find(y => y.pid === p); if (x) x.offered = true; });
    const no = s.dead ? '已退场' : !o.free && grp.replacements < 1 ? '没有替换次数了' : swapOlds(g, s, o.old).length ? '' : swapBan(g, s) || '没有能替换下的能力', opts = pids.filter(p => !canGain(g, s, offerItem(g, p)));
    if (no || !opts.length) { log(g, `【${a.name}】：${no || '没有能换上的选项'}，这次不替换`, [grp.id]); if (!o.hold) releaseOffer(g, grp, pids, o.gone || o.goneNew); return false; }
    askSwap(g, u, a, '#new', opts.map(p => [p, itemLabel(offerItem(g, p))]), Object.assign({}, o, { pids }), Object.fromEntries(opts.map(p => [p, itemInfo(offerItem(g, p))])));
    return true;
  }
  const itemLabel = x => `${x.hr ? '★' : ''}【${x.name}】`;
  const itemInfo = x => ({ type: x.type, hr: !!x.hr, loc: x.location || '', who: x.character || '', body: x.body || '' });
  function askSwap(g, u, a, then, opts, d, infos) {
    const grp = grpOfUnit(g, u), hb = liveBattle(g, grp), x0 = grp.units.s;
    const left = d.free ? '不消耗替换次数' : `消耗1次替换次数（剩${grp.replacements}次）`;
    const k = { id: 'Q' + (g.askSeq = (g.askSeq || 0) + 1), unit: x0.ref, src: u.ref, ab: a.id, name: a.name, then, min: 1, max: 1, skip: !d.must, dump: false, b: hb ? hb.id : null, t: null, from: null, pn: null, opts, infos, data: d,
      text: then === '#new' ? (d.text ? d.text + '。' : '') + `选一项换上（${left}${(d.times || 1) > 1 ? `，还能换${d.times}次` : ''}）` : `换上【${(offerItem(g, d.pick) || {}).name}】，要换掉哪一项？` };
    if (then === '#new') { const v = p => { const x = offerItem(g, p); return (x.location ? 2 : 0) + (x.hr ? 1 : 0); }, best = opts.map(o => o[0]).sort((p, q) => v(q) - v(p))[0]; // AI：有大奖或高稀有才换
      k.ai = d.must || d.old || (v(best) && swapOlds(g, x0).some(y => !y.hr)) ? [best] : []; }
    else k.ai = [(swapOlds(g, x0, d.old).find(y => !y.hr) || swapOlds(g, x0, d.old)[0] || {}).id];
    if (d.must && opts.length === 1) { swapStep(g, k, [opts[0][0]]); return; }
    enqueueAsk(g, k); if (then === '#old') g.asks.unshift(g.asks.pop());
  }
  function swapStep(g, k, pick) {
    const d = k.data, u = U(g, k.src), grp = grpOfUnit(g, u), s = grp.units.s, a = { id: k.ab, name: k.name };
    const end = () => { if (!d.hold) releaseOffer(g, grp, d.pids, d.gone || d.goneNew); };
    if (s.dead || !pick.length) { end(); return; }
    if (k.then === '#new') {
      const olds = swapOlds(g, s, d.old), nd = Object.assign({}, d, { pick: pick[0] }); if (!olds.length || !offerItem(g, nd.pick)) { end(); return; }
      if (d.old) { swapStep(g, Object.assign({}, k, { then: '#old', data: nd }), [olds[0].id]); return; }
      askSwap(g, u, a, '#old', olds.map(y => [y.id, itemLabel(y)]), nd, Object.fromEntries(olds.map(y => [y.id, itemInfo(y)]))); return;
    }
    const opt = offerItem(g, d.pick); if (!opt || (!d.free && grp.replacements < 1)) { end(); return; }
    doReplace(g, grp, opt, pick[0], !!d.free, d.gone || d.goneOld);
    d.pids = d.pids.filter(p => p !== d.pick);
    if ((d.times || 1) > 1 && d.pids.length) offerSwap(g, u, a, d.pids, Object.assign({}, d, { times: d.times - 1 })); else end();
  }
  // 两名幻身互换随机 n 项能力（不算各自的替换次数）
  function tradeAbs(g, x, y, n, only) {
    const list = t => shuffle(g, t.abilities.filter(a => !swapBlock(g, t, a))), l1 = only ? [only] : list(x), l2 = list(y), out = [];
    const give = (from, a, to) => { const pid = a.prizePid; dropAb(g, from, a); return () => { const na = addAbility(g, to, { name: a.name, body: a.body, fx: a.fxExtra, type: a.type, hr: a.hr, character: a.character }), z = pid && (g.prizes || []).find(q => q.pid === pid); if (z) { z.holder = to.ref.split(':')[0]; na.prizePid = pid; } }; };
    for (let i = 0; i < Math.min(n, l1.length, l2.length); i++) { const f = give(x, l1[i], y), h = give(y, l2[i], x); f(); h(); out.push([l1[i].name, l2[i].name]); }
    shuffle(g, x.deck); shuffle(g, y.deck); return out;
  }
  // 用 opt（普通池或大奖）替换幻身的能力 old
  function doReplace(g, grp, opt, oldId, free, goneOld) {
    const s = grp.units.s;
    const old = s.abilities.find(x => x.id === oldId);
    { const no = swapBlock(g, s, old, opt) || canGain(g, s, opt); if (no) throw new Error(no); }
    lostHook(g, s, old, opt);
    onLose(g, s, old);
    s.abilities = s.abilities.filter(x => x.id !== old.id);
    for (const zone of ['deck', 'hand', 'discard']) s[zone] = s[zone].filter(id => g.cards[id].abilityId !== old.id);
    // 换下来的能力：大奖回到对应地点的奖池，其他回普通替换池
    const oz = old.prizePid && (g.prizes || []).find(z => z.pid === old.prizePid);
    if (oz) { oz.holder = null; log(g, `地点大奖【${oz.name}】回到了 ${oz.location} 的奖池`, 'all'); }
    else if (goneOld || flag(s, 'scrap')) { log(g, `换下来的【${old.name}】被移除，不会回到地图`, [grp.id]); if (flag(s, 'scrap')) scrapHeal(g, s, 1); }
    else g.pool.push({ pid: 'p' + (g.nextId++), name: old.name, body: old.body, fx: old.fxExtra || '', type: old.type, hr: old.hr, character: old.character });
    const isPrize = !!opt.location;
    if (!isPrize) g.pool = g.pool.filter(x => x.pid !== opt.pid);
    const na = addAbility(g, s, { name: opt.name, body: opt.body, fx: opt.fx, type: opt.type, hr: opt.hr, character: opt.character });
    if (isPrize) {
      opt.holder = grp.id; na.prizePid = opt.pid;
      fx(g, { type: 'prize', loc: opt.location, name: opt.name });
      log(g, `有人获得了 ${opt.location} 的地点大奖【${opt.name}】`, 'all');
    }
    shuffle(g, s.deck);
    if (!free) grp.replacements--;
    log(g, `能力替换：【${old.name}】→【${na.name}】${free ? '（不消耗次数）' : `（剩余替换次数 ${grp.replacements}）`}`, [grp.id]);
    log(g, `${grp.name} 进行了能力替换`, 'gm');
    s.swaps = (s.swaps || 0) + 1; // 替换过几次技能/宝具
    fireScript(g, s, 'swapped', liveBattle(g, grp), { old, now: na }); fireAll(g, 'sawSwap', { t: s });
    return na;
  }
  // 回合结束：战斗外在大奖地点完成击杀、且本回合没进战斗的组，获得一次只能选大奖的替换
  function prizeRoundEnd(g) {
    for (const grp of aliveGroups(g)) {
      const z = grp.prizeLate; if (!z) continue;
      grp.prizeLate = null;
      if (z.r !== g.round || grp.foughtRound === g.round) continue;
      const offer = prizesAt(g, z.loc).map(x => x.pid);
      if (!offer.length) continue;
      grp.prizeOffer = { loc: z.loc, offer };
      log(g, `战斗外在 ${z.loc} 完成了击杀：获得一次额外的能力替换机会（只能选 ${z.loc} 的地点大奖）`, [grp.id]);
    }
  }
  function drawPool(g, n, f) { // f：只抽符合条件的
    const idx = g.pool.map((_, i) => i).filter(i => !g.pool[i].offered && !poolRule(g.pool[i]).noPool && (!f || f(g.pool[i])));
    shuffle(g, idx);
    const out = idx.slice(0, n).map(i => { g.pool[i].offered = true; return g.pool[i].pid; });
    return out;
  }
  function checkBattlePhaseOver(g) {
    if (g.phase !== 'battle') return;
    const allDone = g.battles.every(b => b.over && Object.values(b.post).every(p => p.retreat !== null && p.replaced !== null));
    if (allDone) { g.phase = 'end'; log(g, '战斗阶段结束，进入结束阶段'); fireAll(g, 'phaseEnd'); }
  }

  // 战斗外的攻击（射击、炮击、备战环节的范围宝具……）：不占战斗回合，挂在 g.strikes 上，等目标各自响应
  function fieldStrikes(g) { return g.strikes || (g.strikes = []); }
  // 找到现在等 grp 处理的那次攻击（战斗内的 b，或战斗外的 strike）
  function holderFor(g, grp, type) {
    const b = g.battles.find(x => x.id === grp.battle && !x.over);
    const list = (b ? [b] : []).concat(g.strikes || []);
    return list.find(h => { const p = h.pending; if (!p || p.type !== type) return false; const ref = type === 'respond' ? p.queue[p.idx] : p.unit; return groupOfRef(g, ref).id === grp.id; }) || null;
  }
  // 能力自带的攻击（战斗内外通用）
  function nextSeriesAttack(g, b) {
    const series = b.abilitySeries;
    const u = U(g, series.unit);
    const grp = u && grpOfUnit(g, u);
    const targets = series.targets.filter(ref => {
      const other = groupOfRef(g, ref);
      return other?.alive && other.loc === grp?.loc && !U(g, ref).dead;
    });
    if (!u || u.dead || !grp?.alive || !targets.length || series.done >= series.total) {
      delete b.abilitySeries;
      return false;
    }
    series.done++;
    const nightmare = series.kind === 'nightmare';
    attack(g, grp, {
      unit: u.ref.split(':')[1], source: 'ability', abilityId: series.ability,
      color: nightmare ? 'b' : 'none', targets, difficulty: nightmare ? series.done : 1,
      bonus: nightmare ? series.missBonus : 0, mpCost: 0,
      aoe: !nightmare, note: `第${series.done}/${series.total}击`,
    }, { seriesContinuation: true });
    return true;
  }
  function abilityAttack(g, grp, u, ab, atkE, a, freeResponse = false) {
    const at = a.attack || {};
    // 响应难度：玩家可以改（GM判定）；“本回合已使用的技能/宝具数量”这类随局面变化的由引擎算
    let diff = atkE.diff || 1;
    if (atkE.diffDyn === 'used') diff = Math.max(1, Math.min(atkE.diffMax || 99, u.usedRound || 0));
    if (at.diff != null && at.diff !== '') diff = Math.max(1, +at.diff || 1);
    // 同时持有某些能力时改色（如同时持有红宝石与蓝宝石视为红蓝双色）
    if (atkE.color === 'rainbow' && at.declared && !['r', 'g', 'b'].includes(at.declared)) throw new Error('万色攻击只能宣言红、绿或蓝');
    let color = atkE.color === 'rainbow' ? (at.declared || 'r') : atkE.color;
    const norm = s => String(s).replace(/[\s☆★·・]/g, '');
    if (atkE.alt && atkE.alt.need.every(n => u.abilities.some(x => norm(x.name).includes(norm(n))))) color = atkE.alt.color;
    const inBattle = g.phase === 'battle' && g.battles.some(x => x.id === grp.battle && !x.over);
    attack(g, grp, { unit: u.ref.split(':')[1], source: 'ability', abilityId: ab.id, color, targets: at.targets, loc: inBattle ? undefined : at.loc, difficulty: diff, amount: u.dmg * (atkE.mul || 1), mul: atkE.mul || 1, bonus: atkE.bonus || 0, dmgType: atkE.type || 'normal', mpCost: 0, note: atkE.aoe ? '范围攻击' : '', aoe: !!atkE.aoe }, { freeResponse });
  }
  // 被战斗外攻击打到、还没响应的组，不能先结束本阶段
  function strikeBlock(g, grp) {
    const s = (g.strikes || []).find(x => x.pending && (x.pending.type === 'respond' ? groupOfRef(g, x.pending.queue[x.pending.idx]).id === grp.id : groupOfRef(g, x.pending.unit).id === grp.id) || (x.srcGroup === grp.id && x.pending));
    if (s) throw new Error(s.srcGroup === grp.id ? '你们发起的攻击还在等对方响应' : '先处理打到你们的攻击');
  }
  const AMMO = {
    '燧发枪子弹': { cap: 8, ability: '燧发枪' },
    '缎带弹': { cap: 6, ability: '缎带之网' },
    '帷幕弹': { cap: 4, ability: '魔弹的帷幕' },
    '灰色子弹': { cap: 8 }, '鸣响子弹': { cap: 4 }, '审判子弹': { cap: 4 }, '罪罚子弹': { cap: 2 }, '好礼子弹': { cap: 6 }, '粉红子弹': { cap: 6 }, '魔力穿透子弹': { cap: 7 }, '炎枪子弹': { cap: 99, once: true },
    '失落子弹': { cap: 1 }, // 【失落的子弹】：可以当其他子弹用
    '通用子弹': { cap: 9 }, // 【快速装填】：1枚当1枚其他子弹用
  };
  function ammoLoad(ab, seg) {
    const name = Object.keys(AMMO).find(n => AMMO[n].ability === ab.name);
    if (!name || !ab.body.includes(name)) return null;
    if (name === '帷幕弹' && seg?.cd !== 1) return null;
    return { name, cap: AMMO[name].cap };
  }
  // 子弹相关的加成：bulUp 一次多装2枚、上限+4；bulFull 装填时直接装满
  const bulFlag = (u, k) => u.abilities.some(a => (scriptOf(a) || {})[k]), ammoCap = (u, name) => AMMO[name].cap + (!AMMO[name].once && bulFlag(u, 'bulUp') ? 4 : 0);
  const ammoLeft = u => Object.values(u.ammo || {}).reduce((n, k) => n + k, 0) + (((u.statuses || {})['左轮子弹'] || {}).n || 0);
  function loadAmmo(g, u, name, n, b) {
    const was = (u.ammo || {})[name] || 0, cap = ammoCap(u, name), to = Math.max(was, !AMMO[name].once && bulFlag(u, 'bulFull') ? cap : Math.min(cap, was + n + (bulFlag(u, 'bulUp') ? 2 : 0)));
    setAmmo(u, name, to); fireScript(g, u, 'loaded', b || liveBattle(g, grpOfUnit(g, u)), { bullet: name, n: to - was }); return to;
  }
  function setAmmo(u, name, count) {
    if (!Object.hasOwn(AMMO, name) || !Number.isInteger(count) || count < 0 || count > ammoCap(u, name)) throw new Error('弹药数量无效');
    (u.ammo ||= {})[name] = count;
  }
  const anyAmmo = (u, name) => (u.ammo?.[name] || 0) > 0 || (((u.ammo?.['通用子弹'] || 0) > 0 || (u.ammo?.['失落子弹'] || 0) > 0) && hasAb(u, AMMO[name].ability));
  function spendAmmo(g, u, name) {
    if (!(u.ammo[name] > 0)) name = u.ammo['通用子弹'] > 0 ? '通用子弹' : '失落子弹';
    const left = u.ammo[name] - 1;
    setAmmo(u, name, left); ammoOut(g, u, name, left);
  }
  function ammoOut(g, u, name, left) { // 用掉了一枚子弹
    if (!left && name !== '通用子弹' && hasAb(u, '枪械华尔兹')) draw(g, u, 1);
    if (!hasAb(u, 'Tiro Finale')) return;
    u.tiroAmmo = (u.tiroAmmo || 0) + 1;
    if (u.tiroAmmo < 6) return;
    u.tiroAmmo = 0;
    const recycled = u.discard.filter(id => g.cards[id]?.name === 'Tiro Finale');
    if (recycled.length) {
      u.discard = u.discard.filter(id => !recycled.includes(id));
      u.deck = shuffle(g, u.deck.concat(recycled));
    }
  }
  // 【月杯之权】：他所在地点有不少于两组其他角色时，别组的攻击目标必须包含他
  function lures(g, grp, b) {
    return aliveGroups(g).filter(o => o !== grp && o.loc === grp.loc && (!b || b.groups.includes(o.id)) && aliveGroups(g).filter(y => y !== o && y.loc === o.loc).length >= 2)
      .flatMap(o => [o.units.s, o.units.u]).filter(t => flag(t, 'lure')).map(t => t.ref);
  }
  function lureCheck(g, grp, targets, b) {
    const l = lures(g, grp, b); if (!l.length || targets.some(t => l.includes(t)) || !targets.some(t => groupOfRef(g, t).loc === grp.loc)) return;
    throw new Error(`【月杯之权】：攻击目标必须包含${l.map(r => unitLabel(g, U(g, r))).join('或')}`);
  }
  const charmed = u => (((u.statuses || {})['魅惑'] || {}).n || 0) > 0;
  // bonusEach（【福尔·韦瑟】）：每项给过增伤的其他能力再多1点；常驻的那些由脚本记在 sv.l，这里只补攻击时才算出来的
  const eachUp = (g, u, m, seen) => { const z = m.by && u && (u.abilities || []).find(a => (scriptOf(a) || {}).bonusEach); if (!z) return; const l = Object.keys(m.by).filter(id => id !== z.id && u.abilities.some(y => y.id === id) && !((z.sv || {}).l || []).includes(id) && !seen.includes(id)); seen.push(...l); m.bonus += l.length; };
  const pairOf = (g, b, ref) => { const z = (b.pair || []).find(y => y.includes(ref)), o = z && z.find(y => y !== ref); return o && !U(g, o).dead && b.groups.includes(o.split(':')[0]) ? o : null; }; // b.pair：[[甲,乙]…] 本场战斗里手牌攻击只能互相指定
  // ---------- 战斗连锁 ----------
  const chainEnabled = g => g.chainMode === 'auto' || g.chainMode === 'strict';
  function setChainMode(g, mode) {
    if (!['off', 'auto', 'strict'].includes(mode)) throw new Error('未知的连锁模式');
    if (g.battles.some(b => b.chain?.frames.length || b.chain?.resolving)) throw new Error('连锁结算完才能切换模式');
    g.chainMode = mode;
  }

  function counterTarget(g, b, grp, frameId) {
    const us = grp.units.u;
    if (!grp.counterKey || (us.dead && !us.ghostKey) || !keyCan(g, grp, 1) || keyBanned(g, grp) || banned(g, grp, 'style')) return null;
    return b.chain?.frames.findLast(f => f.status === 'pending' && (!frameId || frameId === f.id)
      && (f.kind === 'attack' || f.kind === 'style') && !f.payload.a.script?.handOnly
      && f.targets.some(ref => ref.split(':')[0] === grp.id));
  }

  // 自动模式只做可行性筛查，不试放技能、不消耗资源或随机数。具体选牌和目标仍由原入口验证。
  function possiblePayment(g, b, grp, u, ab, seg) {
    const def = scriptOf(ab) || {}, us = grp.units.u;
    if (def.at && def.at !== 'battle' || !def.at && !def.can && timingNo(g, seg, b)) return false;
    if (ab.prepaid?.r === g.round && ab.prepaid.seg === seg.i) return true;
    if (seg.charge && (ab.charge || 0) < chNeed(ab, seg)) return false;
    if (!seg.cost || seg.noCost || def.free || def.selfPay || def.noCost) return true;
    const costs = seg.cost.alts || [costLv(seg.cost, { stage: 1 })];
    return costs.some(cost => {
      const n = costAt(cost, hasX(cost) ? xRange(g, u, ab, b)[0] : 0);
      if (n.ap || n.keys && !keyCan(g, grp, n.keys) || n.hpMax >= u.hpMax || n.hp >= u.hp && !flag(u, 'rose')) return false;
      const mp = Math.max(0, (n.mp || 0) - (ab.mpCut || 0) - Number(!!flag(u, 'mpLess')));
      const mate = u === us ? grp.units.s : us, both = !!payMate(g, u, ab); // 宝具可以两个人凑
      const has = p => mpAll(g, p) + (flag(p, 'hpMp') ? Math.floor((p.hp - 1) / 3) : 0) + Math.floor((p.statuses?.['熔切']?.n || 0) / 5);
      const pool = has(u) + (both ? has(us) : !mate.dead && gflag(grp, 'shareMp') ? mpAll(g, mate) : 0);
      if (u.extraMp + (both ? us.extraMp : 0) < (n.extraMp || 0) || pool < mp + (n.extraMp || 0)) return false;
      if (!n.cards) return true;
      const colors = [];
      if (g.round > grp.noCardsUntil) for (const t of Object.values(grp.units)) {
        for (const id of t.hand) {
          const card = g.cards[id];
          if (cardUseBlocked(g, t, card, !!def.payShield, true)) continue;
          colors.push(card.dp ? 'rainbow' : card.color);
          const extra = scriptOf(abilityOfCard(g, card))?.extraPay;
          if (extra) colors.push(extra.col || 'rainbow');
        }
      }
      if (u !== us && !us.dead && !us.styleUsed && ['r', 'g', 'b', 'rainbow'].includes(us.style)) {
        colors.push(...Array(us.styleOne ? 1 : 2).fill(us.style));
      }
      const count = c => colors.filter(col => colHas(col, c)).length;
      return colors.length >= n.cards && (!n.colored || colors.filter(c => c !== 'none' && c !== 'unknown').length >= n.colored)
        && (!n.same || ['r', 'g', 'b', 'none', 'white', 'black'].some(c => count(c) >= n.same))
        && Object.entries(n.colorCards || {}).every(([c, k]) => count(c) >= k || c === 'r' && flag(u, 'payRed'));
    });
  }

  function canChain(g, b, grp) {
    if (counterTarget(g, b, grp)) return true;
    if (purple(g) || banned(g, grp, 'free') || b.preN && curGroup(g, b) === grp) return false;
    return Object.values(grp.units).some(u => !u.dead && onAbs(u).some(ab =>
      !(ab.cdLeft > 0) && !Chain.hasUsedFree(b.chain, u.ref, ab.id) &&
      ab.fx?.segs?.some(seg => seg.free && !seg.passive && !seg.card && possiblePayment(g, b, grp, u, ab, seg))));
  }

  function chainEvent(g, b, type, f, extra) {
    const { id, kind, srcGroup, srcUnit, name, color, targets, status } = f;
    emitEvent(g, type, { battle: b.id, chainId: b.chain.id, frameId: id, kind, srcGroup, srcUnit, name, color, targets, status, ...extra }, b.groups);
  }

  function declareAbility(g, b, grp, u, ab, seg, data) {
    const quiet = scriptOf(ab)?.quietUse;
    const targets = data.series?.targets || data.o.attack?.targets || [data.o.target];
    const refs = quiet ? [] : [].concat(targets).filter(t => typeof t === 'string' && U(g, t)?.ref === t);
    declareFrame(g, b, grp, u, seg?.free ? 'free' : 'ability', quiet ? '能力' : ab.name, null, refs, data);
  }

  function declareFrame(g, b, grp, u, kind, name, color, targets, data) {
    if (!b.chain?.frames.length && !b.chain?.resolving) b.chain = Chain.create(b.id + '/C' + (g.chainSeq = (g.chainSeq || 0) + 1));
    const chain = b.chain;
    // 记录宣言时已经存在的响应。若上层另开攻击，原栈须等新攻击完全结束。
    const payload = clone(data);
    if (b.pending) payload.respondTo = b.pending.n ?? b.pending.unit;
    const f = Chain.push(chain, { kind, srcGroup: grp.id, srcUnit: u.ref, name, color, targets: targets.slice(), payload });
    chainEvent(g, b, 'CHAIN_PUSH', f);
    const order = b.order.filter(id => b.groups.includes(id) && G(g, id)?.alive);
    const eligible = order.filter(id => g.chainMode === 'strict' || id !== grp.id && canChain(g, b, G(g, id)));
    const start = order.indexOf(grp.id) + 1;
    const next = order.slice(start).concat(order.slice(0, start)).find(id => eligible.includes(id));
    const w = Chain.openWindow(chain, eligible, next, name);
    if (w) {
      if (kind === 'free') Chain.markUsedFree(chain, u.ref, data.o.abilityId);
      chainEvent(g, b, 'CHAIN_OPEN', f, { windowId: w.id, priorityGroup: w.priorityGroup, eligibleGroups: eligible });
    } else drainChain(g, b);
  }

  function passChain(g, b, gid) {
    const chain = b.chain, w = chain.window;
    const { closed } = Chain.pass(chain, gid);
    emitEvent(g, 'CHAIN_PASS', { battle: b.id, chainId: chain.id, windowId: w.id, group: gid, closed, priorityGroup: chain.window?.priorityGroup || null }, b.groups);
    if (closed) drainChain(g, b);
  }

  function negateFrame(b, frameId) {
    if (!b?.chain?.window || !Chain.negate(b.chain, frameId)) throw new Error('没有可无效化的待结算帧');
  }

  function resolveFrame(g, b, f, grp, u) {
    const data = f.payload;
    if (f.kind === 'attack' || f.kind === 'style') {
      data.sc.to = f.targets.slice();
      return resolveAttack(g, b, grp, u, f.targets, data);
    }
    if (f.kind === 'key') {
      if (data.frameId) Chain.negate(b.chain, data.frameId);
      else resolveKey(g, grp, data.a, 0);
      return;
    }
    const ab = u.abilities.find(a => a.id === data.o.abilityId);
    resolveAbility(g, grp, u, ab, data);
    if (data.series) {
      b.abilitySeries = data.series;
      nextSeriesAttack(g, b);
    } else if (data.atkE) {
      // 动作已随能力付清，内置攻击仍走正常宣言与响应。
      const free = f.kind === 'free';
      if (!free) b[data.pool] += 1;
      abilityAttack(g, grp, u, ab, data.atkE, data.o, free);
    }
  }

  function drainChain(g, b) {
    const chain = b.chain;
    if (chain.resolving || chain.window) return;
    chain.resolving = true;
    try {
      while (chain.frames.length && !chain.window && !asking(g, b) && !awaitingGM(g)) {
        const top = chain.frames.at(-1);
        if (b.pending && top.payload.respondTo !== (b.pending.n ?? b.pending.unit)) break;
        const f = Chain.popNext(chain), grp = G(g, f.srcGroup), u = U(g, f.srcUnit);
        const attackFrame = f.kind === 'attack' || f.kind === 'style';
        const valid = t => U(g, t) && !U(g, t).dead && b.groups.includes(t.split(':')[0]);
        if (attackFrame) f.targets = f.targets.filter(valid);
        if (f.payload.atkE) {
          const at = f.payload.o.attack;
          at.targets = at.targets.filter(valid);
          if (!at.targets.length) f.status = 'negated';
        }
        if (b.over || !grp?.alive || !b.groups.includes(grp.id) || !u || u.dead && !(f.kind === 'key' && u.ghostKey)
          || attackFrame && !f.targets.length || f.payload.o && !u.abilities.some(a => a.id === f.payload.o.abilityId)) f.status = 'negated';
        if (f.status === 'negated') {
          chainEvent(g, b, 'CHAIN_NEGATED', f);
          if (attackFrame && b.held) heldBack(g, b, false);
          if (attackFrame && b.abilitySeries) nextSeriesAttack(g, b);
        } else {
          chainEvent(g, b, 'CHAIN_RESOLVE', f);
          resolveFrame(g, b, f, grp, u);
          f.status = 'resolved';
        }
        chainEvent(g, b, 'CHAIN_POP', f);
      }
    } finally {
      chain.resolving = false;
    }
  }

  function attack(g, grp, a, options = {}) {
    const freeResponse = options.freeResponse;
    checkCosts(a);
    const b0 = g.battles.find(x => x.id === grp.battle && !x.over);
    const inBattle = !!(b0 && g.phase === 'battle') && !(a.script && a.script.far); // far：打战斗外（别的地点）的人
    let b;
    if (inBattle) {
      b = b0;
      if (b.pending) throw new Error('上一次攻击还没结算完');
      if (!a.script && !freeResponse && curGroup(g, b).id !== grp.id) throw new Error('还没轮到你们');
    } else {
      if (['lobby', 'over'].includes(g.phase)) throw new Error('现在不能攻击');
      if (!a.script && grp.engaged && g.phase === 'battle') throw new Error('你们在战斗中，战斗里的攻击要轮到你们才能进行');
      if (fieldStrikes(g).some(s => s.srcGroup === grp.id)) throw new Error('你们上一次攻击还没结算完');
      b = { id: 'S' + (g.strikeSeq = (g.strikeSeq || 0) + 1), field: true, srcGroup: grp.id, groups: [grp.id], pending: null, damaged: false };
    }
    const u = grp.units[a.unit || 's'];
    if (!u || u.dead) throw new Error('这个角色不能行动');
    const cost = inBattle && !options.seriesContinuation && !freeResponse ? (a.source === 'style' ? 0 : 1) + (+a.extraActions || 0) : 0;
    const pool = inBattle && u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft'; // 魔眼使：篡者用自己的动作
    let color, fromRainbow = false, cardId = null, src, neon = false;
    if (a.source === 'style') {
      if (u.role !== 'usurper') throw new Error('只有篡者有战术风格');
      if (u.styleUsed) throw new Error('本回合已经用过战术风格');
      if (u.style === 'rainbow') { if (!['r', 'g', 'b'].includes(a.declared)) throw new Error('万色战术风格要宣言一种颜色'); color = a.declared; fromRainbow = true; }
      else if (['r', 'g', 'b'].includes(u.style)) color = u.style;
      else throw new Error('这个篡者没有可用的战术风格颜色');
      src = `战术风格（视为${COLOR_NAME[color]}击）`;
    } else if (a.source === 'ability') {
      const virt = a.script && a.script.virt, ab = virt ? { name: virt } : u.abilities.find(x => x.id === a.abilityId); if (!ab) throw new Error('没有这项能力'); if (!virt && isOff(ab)) throw new Error(`【${ab.name}】现在失效`);
      color = a.color || 'none'; src = `【${ab.name}】`;
    } else {
      if (g.round <= grp.noCardsUntil) throw new Error('逃离后的限制期间不能使用卡牌');
      cardId = a.card;
      if (!u.hand.includes(cardId)) throw new Error('手里没有这张牌');
      const c = g.cards[cardId];
      if (cardUseBlocked(g, u, c)) throw new Error(frozenOn(g, c) ? '[冻结]的牌不能使用' : shieldOn(g, c) ? '[护盾]的牌只能用来响应' : '这张牌不能使用');
      color = c.color;
      if (color === 'rainbow') { if (!['r', 'g', 'b'].includes(a.declared)) throw new Error('万色牌要宣言一种颜色'); color = a.declared; fromRainbow = true; }
      else if (c.kind === 'base' && flag(u, 'neon')) { neon = fromRainbow = true; if (['r', 'g', 'b'].includes(a.declared)) color = a.declared; } // 普通牌攻击时视为万色
      src = cardFake(g, cardId) || c.name;
    }
    let targets = (a.targets || [a.target]).filter(Boolean);
    // 战斗外可以指定地点：该地点所有其他组的角色都是目标（炮火阵列、饱和炮击这类）
    if (!inBattle && a.loc) {
      if (!mapOf(g).nodes.some(n => n.id === a.loc)) throw new Error('没有这个地点');
      targets = aliveGroups(g).filter(o => o.id !== grp.id && o.loc === a.loc).flatMap(o => ['s', 'u'].filter(k => !o.units[k].dead).map(k => o.units[k].ref));
      if (!targets.length) throw new Error(`${a.loc} 没有其他组的角色`);
    }
    if (!targets.length) throw new Error('要选择目标');
    for (const t of targets) {
      const tu = U(g, t); const tg = groupOfRef(g, t);
      if (!tu || tu.dead || !tg || !tg.alive) throw new Error('目标不存在或已退场');
      if (inBattle && !b.groups.includes(tg.id)) throw new Error('目标不在这场战斗里');
      if (tg.id === grp.id && !(a.script && a.script.self)) throw new Error('不能攻击自己组');
    }
    if (!a.script && !a.loc) lureCheck(g, grp, targets, inBattle ? b : null);
    if (!inBattle) b.groups = [...new Set([grp.id].concat(targets.map(t => groupOfRef(g, t).id)))];
    // 特殊牌（技能牌/衍生牌）牌面上的攻击效果
    const cfx = cardId && !isOff(abilityOfCard(g, g.cards[cardId])) ? g.cards[cardId].cfx : null; // 能力失效时，它的牌只当普通颜色牌用
    const atk = (cfx && cfx.atk) || {};
    const tiro = cardId && g.cards[cardId].name === 'Tiro Finale' && /2X/.test(abilityOfCard(g, g.cards[cardId])?.body || '');
    const auto = [];
    const ammo = Array.isArray(a.ammo) ? [...new Set(a.ammo)] : [];
    const fake = cardFake(g, cardId), ordinary = !!cardId && plainAtk(g.cards[cardId]);
    for (const name of ammo) {
      if (!['燧发枪子弹', '缎带弹'].includes(name) || !anyAmmo(u, name) || ammo.filter(n => !(u.ammo[n] > 0)).length > (u.ammo['通用子弹'] || 0) + (u.ammo['失落子弹'] || 0)) throw new Error('没有可消耗的弹药');
      if (name === '燧发枪子弹' && !ordinary) throw new Error('燧发枪子弹只能用于普通攻击');
    }
    const shot = ammo.includes('燧发枪子弹');
    const seal = cardId && g.cards[cardId].name === '封印之仪';
    if (seal && targets.some(ref => ref.endsWith(':u'))) throw new Error('封印之仪不能指定篡者');
    const claw = a.source === 'ability' && src === '【深渊之爪】';
    const fist = a.source === 'ability' && src === '【勇者之拳】';
    const finalShot = ammo.length > 0 && ammoLeft(u) === ammo.length && hasAb(u, '前辈的从容');
    if (ammo.includes('缎带弹')) { color = 'r'; fromRainbow = false; }
    if (ammo.length) auto.push('消耗' + ammo.join('、'));
    if (shot) auto.push('MP消耗−1，增伤+1');
    if (tiro) auto.push('Tiro Finale 第 ' + ((u.tiroUses || 0) + 1) + ' 次');
    if (finalShot) auto.push('前辈的从容：伤害基准+4');
    if (atk.diff) auto.push(`响应难度+${atk.diff}`); if (atk.base) auto.push(`伤害基准+${atk.base}`); if (atk.bonus) auto.push(`${atk.bonus}点增伤`);
    if (atk.mul) auto.push(`伤害基准×${atk.mul}`); if (atk.type) auto.push(DMG_TYPES[atk.type].n); if (atk.mp) auto.push(`额外消耗${atk.mp}MP`);
    const mpCost = (a.source === 'style' ? 0 : (a.mpCost != null && a.mpCost !== '' ? +a.mpCost : (a.source === 'ability' ? 0 : 1))) + (seal ? 2 : (atk.mp || 0));
    const usedAb = a.source === 'ability' ? u.abilities.find(x => x.id === a.abilityId) : cardId ? abilityOfCard(g, g.cards[cardId]) : null;
    color = fireScript(g, u, 'tint', b, { card: cardId || null, color }) || fireScript(g, grp.units[u.role === 'servant' ? 'u' : 's'], 'mateTint', b, { card: cardId || null }) || color; // 攻击颜色被能力改掉
    const sc = { // 这次攻击的概况，给技能脚本看
      act: cost, mp: Math.max(0, mpCost - (shot ? 1 : 0)), ordinary: !!ordinary || fist || src === '【夺取圆环之理】' || !!(a.script && a.script.ordinary), colors: colorSet(color),
      kind: cardId ? g.cards[cardId].kind : a.source, special: !!cardId && !fake && isSpecial(g.cards[cardId]), cardColor: cardId ? (neon ? 'rainbow' : g.cards[cardId].color) : '', to: targets.slice(), abType: usedAb ? usedAb.type : '', abId: usedAb ? usedAb.id : '', card: cardId, mpBefore: u.mp, paid: (a.script && a.script.paid) || 0, xpaid: (a.script && a.script.xpaid) || 0, yDraw: (a.script && a.script.yDraw) || 0,
    };
    if (SC) for (const z of u.abilities) { const k = (scriptOf(z) || {}).onlyCol; if (k && !sc.colors.includes(k)) throw new Error(`【${z.name}】写明你不能进行非${COLOR_NAME[k]}色的攻击`); }
    if (SC) for (const z of u.abilities) { const f = (scriptOf(z) || {}).noAtk, no = f && f(scriptCtx(g, u, z, 'can', b, { s: sc })); if (no) throw new Error(`【${z.name}】${no}`); }
    if (inBattle && (g.shun || []).some(z => shunOn(g, z) && z.w === u.ref && targets.some(r => (r.ref || r) === z.t))) throw new Error('【马格南婚礼】：现在不能以这个角色为目标');
    if (inBattle && !a.script && charmed(u) && !stNull(g, u) && !sc.ordinary) throw new Error('[魅惑]：只能进行普通攻击');
    if (a.source === 'style' && targets.some(r => lockCut(U(g, r), u))) throw new Error('[空间封锁]：战术风格不能指定这个目标');
    if (usedAb && targets.some(r => warded(g, U(g, r), usedAb, u))) throw new Error(`【${usedAb.name}】对这个目标不生效`);
    if (inBattle && b.duel && b.round <= 1 && targets.some(r => b.duel.includes(r) !== b.duel.includes(u.ref))) throw new Error('首轮结束前，【扬旌沙场】的双方只能互相指定，别人也不能指定他们');
    if (inBattle && cardId) { const z = pairOf(g, b, u.ref); if (z && (targets.length !== 1 || targets[0] !== z)) throw new Error('【六本木决斗】：手牌攻击只能以对方为唯一目标'); }
    if (cardId && usedAb && usedAb.type === 'noble' && u.nobUp && u.nobUp.r === g.round) sc.mp += u.nobUp.n;
    if (duelOn(g, u) && targets.some(x => U(g, x).role === 'usurper')) throw new Error('【决斗时间！】：现在不能攻击御主');
    if (u.role === 'usurper' && cardId && targets.some(x => duelOn(g, U(g, x)))) throw new Error('【决斗时间！】：这名幻身不能成为御主卡牌的目标（可以用战术风格）');
    for (const ref of targets) {
      const tu = U(g, ref);
      const area = (!inBattle && a.loc) || (a.aoe && targets.includes(grpOfUnit(g, tu).units.s.ref));
      if (!area && !a.script?.canHitU) {
        const ab = a.source === 'ability' && u.abilities.find(x => x.id === a.abilityId);
        checkMaster(g, u, tu, ab && scriptOf(ab));
      }
    }
    const undoCost = scriptCost(g, grp, u, b, sc);
    if (inBattle && (b[pool] || 0) < sc.act) { undoCost(); throw new Error(pool === 'uLeft' ? '篡者的独立动作不够' : '动作不够'); }
    if (a.hpPay && sc.ordinary && sc.mp > 0) { // 【理智不清】：普通攻击的MP改用HP付
      const n = 3 * sc.mp; if (!flag(u, 'hpPay') || u.hp <= n) { undoCost(); throw new Error(flag(u, 'hpPay') ? `HP不够（要付${n}HP）` : '没有能用HP付MP的能力'); }
      u.hp -= n; sc.mp = 0; sc.hpPaid = n; log(g, `${unitLabel(g, u)} 用${n}HP代替了这次攻击的MP`, b.groups); fireScript(g, u, 'drop', b, { n, kind: 'cost' });
    }
    sc.xmp = Math.min(u.extraMp, Math.max(0, sc.mp - u.mp)); mpFill(g, u, sc.mp, sc); if (u.mp + u.extraMp < sc.mp) undoCost();
    spendMp(u, sc.mp); spentMp(g, grp, u, sc.mp, b, sc.abType ? 'ab' : 'atk');
    if (inBattle) { b[pool] -= sc.act; acted(g, grp, u, b, sc.act); }
    else fieldStrikes(g).push(b);
    const snapC = cardId ? cardSnap(g, cardId) : null; if (fake) Object.assign(snapC, { name: fake, kind: 'base' });
    if (cardId) discardCard(u, cardId, true);
    if (a.source === 'style') { useStyle(u); fireGrpIn(g, grp, 'styleUse', b, { how: 'atk', who: u }); }
    ammo.forEach(name => spendAmmo(g, u, name));
    emitEvent(g, 'ATTACK_DECLARE', { battle: b.id, from: u.ref, name: src, color, targets }, b.groups);
    if (usedAb && !fake) showAb(g, u, usedAb, b.groups, 'use', b);
    const data = { a, color, fromRainbow, src, atk, finalShot, seal, claw, fist, shot, tiro, auto, cfx, sc, cardId, snapC, ordinary };
    if (inBattle && chainEnabled(g)) {
      declareFrame(g, b, grp, u, a.source === 'style' ? 'style' : 'attack', src, color, targets, data);
      return;
    }
    resolveAttack(g, b, grp, u, targets, data);
  }

  function resolveAttack(g, b, grp, u, targets, data) {
    const { a, color, fromRainbow, src, atk, finalShot, seal, claw, fist, shot, tiro, auto, cfx, sc, cardId, snapC, ordinary } = data;
    const inBattle = !b.field;
    const dmgBase = u.dmg + (atk.base || 0) + (finalShot ? 4 : 0);
    const base = seal ? dmgBase * 2 : (a.amount != null && a.amount !== '' ? +a.amount : dmgBase * (atk.mul || 1)) * (claw && u.hp < u.hpMax / 2 ? 2 : 1);
    const rawBonus = (+a.bonus || 0) + (atk.bonus || 0) + (u.bonus || 0) + (u.hp <= u.hpMax / 2 && hasAb(u, '目醒') ? 2 : 0) + (shot ? 1 : 0) + (tiro ? 2 * (u.tiroUses || 0) : 0);
    if (tiro) u.tiroUses = (u.tiroUses || 0) + 1;
    const bonus = Math.min(rawBonus, dmgBase * 2 > 0 ? dmgBase * 2 : rawBonus); // 增伤上限 = 伤害基准×2
    const dmgType = a.dmgType && a.dmgType !== 'normal' ? a.dmgType : (atk.type || a.dmgType || 'normal');
    chaosTrack(g, u, color); // 这次攻击之后才算“进行过”
    b.pending = { type: 'respond', n: (g.atkSeq = (g.atkSeq || 0) + 1), from: u.ref, color, fromRainbow, src, base, bonus, dmgType, difficulty: Math.max(1, +a.difficulty || 1) + (tiro ? 1 : (atk.diff || 0)), note: [a.note, auto.length ? '牌面：' + auto.join('，') : ''].filter(Boolean).join('；'), queue: orderTargets(g, targets), idx: 0, results: [], unrespondable: !!a.unrespondable, aoe: !!(a.aoe || a.loc), onHit: (cfx && cfx.onHit) || [], srcGroup: grp.id };
    Object.assign(b.pending, {
      more: a.script && a.script.more, fixD: (a.script && a.script.fixD) || 0, xResp: (a.script && a.script.xResp) || 0, apart: !!(a.script && a.script.apart), hideK: (a.script && a.script.hideK) || null, noDmg: !!(a.script && a.script.noDmg), ordinary: sc.ordinary, unrespondable: !!(a.script && a.script.sure), handOnly: !!(a.script && a.script.handOnly), at: a.loc || groupOfRef(g, targets[0]).loc,
      baseDifficulty: Math.max(1, +a.difficulty || 1) + (tiro ? 1 : (atk.diff || 0)),
      seal: !!seal, claw: !!claw, fist: fist ? (u.hp < u.hpMax / 2 ? 'before' : 'responded') : null,
    });
    if (seal) b.pending.dmgType = 'pierce';
    {
      const p = b.pending, m = scriptMods(), x = { p, s: sc, m }; m.bonus += world(g, 'wBonus', { w: u });
      fireScript(g, u, 'atk', b, x); fireScript(g, grp.units[u.role === 'servant' ? 'u' : 's'], 'mateAtk', b, x);
      fireSc(g, u, sc, 'atk', b, x); p.ups = []; eachUp(g, u, m, p.ups);
      p.sc = sc; p.mul = +a.mul || atk.mul || 1; p.rawBonus = rawBonus + m.bonus; p.cap = (dmgBase + m.base) * 2;
      p.base += m.base * p.mul + m.flat; p.bonus = p.cap > 0 ? Math.min(p.rawBonus, p.cap) : p.rawBonus;
      p.baseDifficulty += m.diff + (p.color === 'black' ? 1 : 0); p.difficulty = p.baseDifficulty; if (m.type) p.dmgType = m.type;
      Object.assign(p, { bonusMul: m.bonusMul, noDr: !!m.noDr, noAc: !!m.noAc, min: m.min, noRainbow: !!m.noRainbow }); if (m.sure) p.unrespondable = true;
      const tr = trkRound(g, u), tt = trkTurn(g, u, b);
      tt.atks++; tr.atks = (tr.atks || 0) + 1; for (const k of sc.colors) (tt.cols ||= {})[k] = (tt.cols[k] || 0) + 1; if (sc.ordinary) tt.ords++; sc.nthOrd = tt.ords; if (!tt.first) tt.first = sc.colors; if (cardId) tt.cards++;
      for (const k of sc.colors) { tr.cols[k] = (tr.cols[k] || 0) + 1; if (fieldB(b)) tr.bcols[k] = (tr.bcols[k] || 0) + 1; }
    }
    if (inBattle && g.rev === g.round) b.pending.rev = 1;
    prepareAttackTarget(g, b);
    if (cfx) {
      const ab = abilityOfCard(g, g.cards[cardId]);
      if (cfx.onAttack && cfx.onAttack.length) b.pending.queue.forEach(t => runFx(g, grp, u, ab, cfx.onAttack, { target: t }).forEach(x => log(g, `${snapC.name}：${x}`, b.groups)));
      if (snapC.name !== '哈皮！' && cfx.onUse && cfx.onUse.length) { const d = runFx(g, grp, u, ab, cfx.onUse, {}); if (d.length) log(g, `${snapC.name}：${d.join('，')}`, [grp.id]); }
      if (!tiro && !seal && snapC.name !== '哈皮！' && cfx.gm && cfx.gm.length) log(g, `GM请结算：${grp.name} 的【${snapC.name}】${cfx.gm.join('；')}`, 'gm');
    }
    fx(g, { type: 'attack', from: u.ref, targets: b.pending.queue.slice(), card: snapC || { name: src, color, kind: a.source }, color, src }, b.groups);
    log(g, `${unitLabel(g, u)} 用 ${src} 发起${inBattle ? '' : '（战斗外）'}${colorLabel(color)}攻击 → ${b.pending.queue.map(t => unitLabel(g, U(g, t))).join('，')}${b.pending.difficulty > 1 ? `（响应难度${b.pending.difficulty}）` : ''}${b.pending.note ? '：' + b.pending.note : ''}`, b.groups);
    if (!inBattle) log(g, `${grp.name} 发起战斗外攻击（${src}），等待目标响应`, 'gm');
    // 攻击触发的被动
    if (ordinary) emit(g, u, 'normalAttack');
    if (cardId) cardUsed(g, grp, u, cardId);
    emit(g, u, 'attack');
    fireScript(g, u, 'after', b, { p: b.pending, s: sc });
    fireSc(g, u, sc, 'after', b, { p: b.pending, s: sc });
    fireScript(g, grp.units[u.role === 'servant' ? 'u' : 's'], 'mateAfter', b, { p: b.pending, s: sc, from: u }); if (flag(u, 'noTrace')) fireGrpIn(g, grp, 'anyAtk', b, { w: u, s: sc, at: b.field ? grp.loc : b.loc }); else fireAll(g, 'anyAtk', { w: u, s: sc, at: b.field ? grp.loc : b.loc });
    yellowShow(g, u, b, sc);
    if (!awaitingGM(g)) autoRespondTarget(g, b);
  }
  function yellowShow(g, u, b, sc) {
    const p = b.pending; if (!SC || !p || p.type !== 'respond' || p.color !== 'yellow' || p.banCol || u.dead) return;
    const k = draw(g, u, 1 + (sc.yDraw || 0)); if (!k) return; const id = u.hand[u.hand.length - k], y = g.cards[id], col = y.color; y.rv = 1; // 只展示第一张
    const multi = col === 'rainbow' || colorSet(col).length > 1;
    p.banCol = multi ? ['yellow'] : [col];
    if (multi) discardCard(u, id);
    log(g, `黄色攻击：${unitLabel(g, u)} 摸了${k}张牌，展示【${y.name}】${multi ? '并弃置' : ''}，响应要用${p.banCol[0] === 'yellow' ? '有颜色的牌' : `${colorLabel(col)}以外的颜色`}`, b.groups);
  }
  // 按组的敏捷排；同组的幻身、篡者排在一起（幻身在前）——范围攻击时同组只响应一次
  function orderTargets(g, refs) { return refs.slice().sort((x, y) => (agiOf(groupOfRef(g, y)) - agiOf(groupOfRef(g, x))) || (x.split(':')[0] < y.split(':')[0] ? -1 : x.split(':')[0] > y.split(':')[0] ? 1 : 0) || (x.endsWith(':s') ? -1 : 1)); }
  // 范围攻击：同组另一名角色还在后面排队时，跟着这次的结果走
  function sharePartner(p, tref, hit) {
    if (!p.aoe) return;
    const [gid, k] = tref.split(':'); const mate = gid + ':' + (k === 's' ? 'u' : 's');
    if (p.queue.indexOf(mate) > p.idx) p.share = { ref: mate, hit };
  }

  // 目标组做出响应
  const canDouble = (g, c) => c && c.dbl && !(g && isOff(abilityOfCard(g, c)));
  const needN = (d, cards, g = CUR_G) => (cards.some(c => c && c.ace) ? 1 : Math.max(1, d - cards.filter(c => c && c.ease).length - cards.filter(c => canDouble(g, c)).length));
  const dblN = (d, cards, g) => (cards.some(c => c.ace) ? 0 : Math.max(0, Math.min(cards.filter(c => canDouble(g, c)).length, d - cards.filter(c => c.ease).length - cards.length))); // dbl：多付1MP当2张；这次有几张要这样用 // ace 无视难度；ease 每张让难度-1
  const respSeen = (g, b, tref, cols) => { const y = groupOfRef(g, tref), k = fieldB(b) ? b.id + '/' + b.round : g.round + 'a'; if (!y.rc || y.rc.k !== k) y.rc = { k, l: [] }; y.rc.l = [...new Set(y.rc.l.concat(cols))]; }; // 本轮 / 本行动阶段响应用过的颜色
  function respond(g, grp, a) {
    checkCosts(a);
    const b = holderFor(g, grp, 'respond');
    if (!b) throw new Error('现在没有需要你们响应的攻击');
    const p = b.pending; const tref = p.queue[p.idx];
    if (a.take) { const w0 = U(g, p.from), t0 = U(g, tref); if (w0 && flag(w0, 'mustResp') && !isBot(grp, tref.split(':')[1]) && canAnswer(g, p, t0)) throw new Error('能力写明：手里有能响应这次攻击的牌，必须响应'); takeHit(g, b, '不响应'); return; }
    if (p.handOnly && (a.counter || a.style)) throw new Error('这次攻击只能用手牌响应');
    if (a.counter && banned(g, grp, 'style')) throw new Error('这次攻击结算期间不能使用反制');
    // 圣堂代行者：用1枚秘钥反制一次打向自己组的攻击（每局一次）
    if (a.counter) {
      const us = grp.units.u;
      if (!grp.counterKey) throw new Error('没有反制机会了（每局一次）');
      if ((us.dead && !us.ghostKey) || us.keys < 1) throw new Error('没有秘钥了'); if (!keyCan(g, grp, 1)) throw new Error('能力写明本回合不能使用秘钥');
      us.keys--; grp.counterKey = 0; keysOut(g, grp, 1, 'use');
      fx(g, { type: 'keyUse', unit: us.ref, keys: us.keys, note: '反制攻击' }, [grp.id]);
      styleTry(g, b, us, 'counter', `【圣堂代行者】${unitLabel(g, us)}用1枚秘钥反制了这次攻击`);
      return;
    }
    if (a.style) {
      const us = grp.units.u;
      if (us.dead || us.styleUsed) throw new Error('篡者本回合已用过战术风格'); if (p.noMate === p.idx) throw new Error('能力写明篡者不能协助响应这次攻击');
      const beat = colorSet(p.color).map(c => beats(p)[c]).filter(Boolean);
      const ok = us.style === 'rainbow' ? beat.length > 0 : beat.includes(us.style);
      if (!ok) throw new Error(us.style === 'rainbow' || ['r', 'g', 'b'].includes(us.style) ? `战术风格克制不了${colorLabel(p.color)}攻击` : '这个篡者没有可用的战术风格');
      // 武术家：战术风格响应只算支付了一张牌，响应难度更高时还要补牌
      let extra = [];
      if (us.styleOne && p.difficulty > 1) {
        if (g.round <= grp.noCardsUntil) throw new Error('逃离后的限制期间不能使用卡牌');
        const ru = grp.units[a.unit || tref.split(':')[1]];
        if (!ru || ru.dead) throw new Error('这个角色不能补牌');
        if (ru.role === 'usurper' && tref.endsWith(':s')) throw new Error('篡者不能替幻身响应');
        extra = (a.cards || []).slice(0, p.difficulty - 1);
        if (extra.length < p.difficulty - 1) throw new Error(`战术风格只算一张，响应难度${p.difficulty}还要再选${p.difficulty - 1}张牌`);
        for (let i = 0; i < extra.length; i++) {
          const c = g.cards[extra[i]];
          if (!ru.hand.includes(extra[i])) throw new Error('手里没有这张牌');
          if (cardUseBlocked(g, ru, c, true) || c.kind === 'burden' || (c.kind === 'loc' && !c.hued)) throw new Error(`${c.name}不能用来响应`);
          if (!respCard(p, c, (a.declared || [])[i]).ok) throw new Error(`${c.name}（${colorLabel(c.color)}）不能响应${colorLabel(p.color)}攻击`);
        }
        const mp = respCost(g, extra);
        if (mp) { spendMp(ru, mp); spentMp(g, grp, ru, mp, b, 'resp'); }
        extra.forEach(id => discardCard(ru, id)); curseSync(g);
      }
      useStyle(us); respSeen(g, b, tref, [us.style === 'rainbow' ? beat[0] : us.style]);
      fx(g, { type: 'respond', unit: us.ref, target: tref, cards: [{ name: '战术风格', color: us.style === 'rainbow' ? beat[0] : us.style, kind: 'style' }] }, b.groups);
      styleTry(g, b, us, 'style', `${unitLabel(g, us)}用战术风格响应成功${extra.length ? `（另弃${extra.length}张）` : ''}`);
      return;
    }
    const resp = grp.units[a.unit || tref.split(':')[1]];
    if (!resp || resp.dead) throw new Error('这个角色不能响应');
    if (resp.role === 'usurper' && tref.endsWith(':s')) throw new Error('篡者不能替幻身响应');
    if (resp.role === 'servant' && tref.endsWith(':u') && flag(resp, 'noCover')) throw new Error('有能力写明你无法代替篡者进行响应');
    if (g.round <= grp.noCardsUntil) throw new Error('逃离后的限制期间不能使用卡牌');
    const cards = a.cards || [];
    if (cards.length < (p.color === 'black' ? p.difficulty : needN(p.difficulty, cards.map(id => g.cards[id]), g))) throw new Error(`响应难度${p.difficulty}，需要${p.difficulty}张牌`);
    for (let i = 0; i < cards.length; i++) {
      const id = cards[i];
      if (!resp.hand.includes(id)) throw new Error('手里没有这张牌');
      const c = g.cards[id];
      if ((c.kind === 'loc' && !c.hued) || cardUseBlocked(g, resp, c, true)) throw new Error(c.name + (frozenOn(g, c) ? '被[冻结]了' : '不能使用或消耗'));
      if (p.noShield && shieldOn(g, c)) throw new Error('这次攻击不能用[护盾]的牌响应'); if (p.noRv && revealOn(c)) throw new Error('这次攻击只能用没有[揭示]的牌响应');
      let r = respCard(p, c, (a.declared || [])[i]);
      if (!r.ok && shieldOn(g, c) && colorSet(c.color).some(k => colorSet(p.color).includes(k)) && fireScript(g, resp, 'shieldSame', b, { p })) r = { ok: true }; // 【善良米塔的献身】[护盾]牌可以响应同色
      if (!r.ok && !a.override) throw new Error(`${c.name}（${colorLabel(c.color)}）不能响应${colorLabel(p.color)}攻击`);
    }
    if (p.color === 'black' && !a.override && (cards.length !== p.difficulty || !responseSet(g, p, cards))) throw new Error('响应黑色攻击必须使用等于难度张颜色各异的有色牌');
    if (p.sameCol && cards.length > 1 && !sameCol(cards.map(id => g.cards[id].color))) throw new Error('能力写明：用来响应这次攻击的牌颜色要全部一致');
    if (p.xResp) { if (resp.extraMp < p.xResp) throw new Error(`响应这次攻击须额外消耗${p.xResp}点额外MP`); if (respCost(g, cards, p.difficulty) > resp.mp + resp.extraMp - p.xResp) throw new Error('MP不足'); spendExtra(resp, p.xResp); log(g, `${unitLabel(g, resp)} 为响应额外消耗${p.xResp}点额外MP`, [grp.id]); }
    if (respCost(g, cards, p.difficulty) > resp.mp + resp.extraMp) throw new Error(`这些牌响应时要额外消耗${respCost(g, cards, p.difficulty)}MP，MP不足`);
    fx(g, { type: 'respond', unit: resp.ref, target: tref, cards: cards.map(id => cardSnap(g, id)) }, b.groups);
    { const n = respCost(g, cards, p.difficulty); if (n) { spendMp(resp, n); spentMp(g, grp, resp, n, b, 'resp'); log(g, `${unitLabel(g, resp)} 为响应用的牌额外消耗${n}MP`, [grp.id]); } }
    p.respShield = cards.filter(id => shieldOn(g, g.cards[id])).length;
    cards.forEach(id => discardCard(resp, id)); curseSync(g);
    // 牌面上“响应成功后…”的效果
    for (const id of cards) {
      const c = g.cards[id]; const cfx = c && c.cfx; if (!cfx || isOff(abilityOfCard(g, c))) continue;
      const list = (cfx.onRespond || []).concat(c.name === '哈皮！' ? [] : (cfx.onUse || []));
      if (list.length) { const d = runFx(g, grp, resp, abilityOfCard(g, c), list, {}); if (d.length) log(g, `${c.name}：${d.join('，')}`, [grp.id]); }
      const gmx = (cfx.gm || []).filter(x => /响应/.test(x));
      if (gmx.length) log(g, `GM请结算：${grp.name} 的【${c.name}】${gmx.join('；')}`, 'gm');
    }
    emit(g, resp, 'respond');
    const rt = trkTurn(g, resp, b), rx = { p, cards, from: U(g, p.from) }; p.respCols = cards.flatMap(id => colorSet(g.cards[id].color)); respSeen(g, b, tref, p.respCols); rt.resp++; rt.cards += cards.length; rt.rcards = (rt.rcards || 0) + cards.length;
    fireScript(g, resp, 'resp', b, rx);
    cards.forEach(id => fireCard(g, resp, id, 'resp', b, rx));
    cards.forEach(id => cardUsed(g, grp, resp, id));
    missCurrent(g, b, `${unitLabel(g, resp)} 用 ${cards.map(id => g.cards[id].name).join('、')} 响应成功${a.override ? '（GM判定/特殊响应）' : ''}`);
  }
  function discardRandomBase(g, b, u, reason) {
    const choices = u.hand.filter(id => g.cards[id]?.kind === 'base');
    if (!choices.length) return;
    discardCard(u, pickR(g, choices));
    log(g, `【${reason}】${unitLabel(g, u)}随机弃置一张普通牌`, b.groups);
  }
  function prepareAttackTarget(g, b) {
    const p = b.pending;
    const target = U(g, p.queue[p.idx]);
    if (!target) return;
    if (p.baseDifficulty != null) {
      p.difficulty = p.baseDifficulty + (p.seal && target.hp < target.hpMax / 2 ? 2 : 0)
        + (hasAb(target, '必须开辟的……生路') ? 1 : 0);
      p.alsoCols = target.noneAny ? ['none'] : null; p.sameCol = false;
      const m = scriptMods(), shooter = U(g, p.from), x = { p, m, s: p.sc || { colors: colorSet(p.color) }, t: target, tg: groupOfRef(g, target.ref), from: shooter };
      fireScript(g, shooter, 'aim', b, x); fireScript(g, target, 'aimed', b, x); if (SC && fieldB(b)) for (const id of b.groups) if (G(g, id).alive) fireGrpIn(g, G(g, id), 'aimAny', b, x); // aimAny：战斗里任何人的攻击
      p.capD = m.maxDiff || 0;
      if (p.un0 === undefined) p.un0 = !!p.unrespondable; p.unrespondable = p.un0 || !!m.sure;
      p.difficulty = Math.max(1, Math.min(m.maxDiff || Infinity, m.setDiff || p.difficulty + m.diff)); if (p.fixD) p.difficulty = p.fixD; // 响应难度恒定
    }
    if (p.fist === 'before') discardRandomBase(g, b, target, '勇者之拳');
  }
  // 按已抵消的难度保留最省MP的组合。黑色攻击用颜色位集区分状态，
  // 因此双色和万色都可以换色让位，每张实体牌至多使用一次。
  function responseSet(g, p, ids) {
    const black = p.color === 'black', d = p.difficulty;
    const sets = p.sameCol && d > 1 ? [...RESPONSE_COLORS, 'none'].map(k => ids.filter(id => colHas(g.cards[id].color, k))) : [ids];
    let best;
    for (const set of sets) {
      const dp = new Map([[0, { ids: [], mp: 0 }]]);
      for (const id of set) {
        const c = g.cards[id], n = 1 + Number(!!c.ease);
        const ways = black ? blackColors(p, c).map(k => [1 << RESPONSE_COLORS.indexOf(k), 0])
          : c.ace ? [[d, 0]] : canDouble(g, c) ? [[n, 0], [n + 1, 1]] : [[n, 0]];
        for (const [key, prev] of [...dp]) for (const [step, extra] of ways) {
          if (black && (key & step)) continue;
          const next = black ? key | step : Math.min(d, key + step);
          const mp = prev.mp + (c.respMp || 0) + extra;
          if (dp.has(next) && dp.get(next).mp <= mp) continue;
          const pick = { ids: [...prev.ids, id], mp };
          dp.set(next, pick);
          if ((black ? pick.ids.length === d : next === d) && (!best || mp < best.mp)) best = pick;
        }
      }
    }
    return best;
  }
  function responsePlan(g, p, u) {
    if (p.unrespondable || g.round <= grpOfUnit(g, u).noCardsUntil || u.extraMp < (p.xResp || 0)) return null;
    const declared = new Map();
    for (const id of u.hand) {
      const c = g.cards[id];
      if ((c.kind === 'loc' && !c.hued) || cardUseBlocked(g, u, c, true) || (p.noShield && shieldOn(g, c)) || (p.noRv && revealOn(c))) continue;
      const color = RGB.find(k => respCard(p, c, k, g).ok);
      if (color) declared.set(id, color);
    }
    const ids = [...declared.keys()].sort((x, y) => Number(g.cards[x].kind !== 'base') - Number(g.cards[y].kind !== 'base'));
    const best = responseSet(g, p, ids);
    if (!best || best.mp + (p.xResp || 0) > u.mp + u.extraMp) return null;
    return { cards: best.ids, declared: best.ids.map(id => declared.get(id)) };
  }
  function canAnswer(g, p, u) {
    return !!responsePlan(g, p, u);
  }
  function heldBack(g, b, hit) { // 反击打完，回到原来的攻击
    const h = b.held; delete b.held; const w = U(g, h.from), t = U(g, h.queue[h.idx]); if (!w || w.dead) return false;
    b.pending = h; if (hit) h.dodge = h.idx; if (!t || t.dead) advancePending(g, b); else autoRespondTarget(g, b); return true;
  }
  function autoRespondTarget(g, b) {
    if (b.rip) { const q = b.rip, u = U(g, q.from); delete b.rip; let ok = false; try { if (u && !u.dead && qCardOk(g, q, u)) { queuedAttack(g, q, u); ok = !!(b.pending || b.chain?.frames.length); } } catch (e) { log(g, `反击没有发动：${e.message}`, [q.from.split(':')[0]]); } if (!ok && b.held) { b.pending = null; heldBack(g, b, false); } return; }
    const p = b.pending;
    if (!p || p.type !== 'respond') return;
    if (hold(g, b, 'target')) return;
    if ((p.off || []).includes(p.queue[p.idx])) { advancePending(g, b); return; } // 取消了对他的指定
    const target = U(g, p.queue[p.idx]);
    if (p.defended !== p.idx) { // 每个目标确定要不要响应之前，问一次它的能力
      p.defended = p.idx; p.respCols = []; const dx = { p, s: p.sc || { colors: colorSet(p.color) }, t: target, from: U(g, p.from) }; dx.cant = !canAnswer(g, p, target); fireScript(g, target, 'defend', b, dx); if (p.noMate !== p.idx) fireScript(g, grpOfUnit(g, target).units[target.role === 'servant' ? 'u' : 's'], 'mateDefend', b, dx);
      if (hold(g, b, 'target')) return; if ((p.off || []).includes(p.queue[p.idx])) { advancePending(g, b); return; } if (p.defended == null) { autoRespondTarget(g, b); return; } // 目标换人了，重新问一遍
    }
    if (p.dodge === p.idx && !p.handOnly) missCurrent(g, b, `${unitLabel(g, target)} 用能力响应了这次攻击`);
    else if (p.difficulty <= 0) missCurrent(g, b, `${unitLabel(g, target)} 不需要出牌就响应了这次攻击（响应难度0）`);
    else if (p.unrespondable) takeHit(g, b, '无法响应');
    else if (target?.electronic && !p.handOnly && p.ordinary && p.color === 'r') missCurrent(g, b, '【电子体】自动响应红色普通攻击');
    else if (!p.handOnly && fireScript(g, target, 'autoResp', b, { p, s: p.sc || { colors: colorSet(p.color) }, first: true })) missCurrent(g, b, `${unitLabel(g, target)} 自动响应了这次攻击`);
    else if (!p.handOnly && p.noMate !== p.idx && fireScript(g, grpOfUnit(g, target).units[target.role === 'servant' ? 'u' : 's'], 'mateAutoResp', b, { p, s: p.sc || { colors: colorSet(p.color) }, first: true })) missCurrent(g, b, `${unitLabel(g, target)} 自动响应了这次攻击`);
  }
  // 确定要被打中了：先问一次目标的能力（willHit），再算伤害
  function takeHit(g, b, why) {
    const p = b.pending, t = U(g, p.queue[p.idx]);
    if (p.warned !== p.idx) { p.warned = p.idx; p.why = why; const wx = { p, s: p.sc || { colors: colorSet(p.color) }, t, from: U(g, p.from) }, m = grpOfUnit(g, t).units[t.role === 'servant' ? 'u' : 's']; fireScript(g, t, 'willHit', b, wx); if (!m.dead) fireScript(g, m, 'mateWillHit', b, wx); if (hold(g, b, 'take')) return; }
    if (p.evade === p.idx) { missCurrent(g, b, `${unitLabel(g, t)} 回避了这次攻击（不算响应）`); return; }
    hitCurrent(g, b, why);
  }
  // 篡者用战术风格 / 反制响应：攻击方可以无效它（styled，c.p.sty.off = 1），无效后目标要另外响应
  function styleTry(g, b, us, kind, text) {
    const p = b.pending, w = U(g, p.from); p.sty = { by: us.ref, kind, text };
    if (w) fireGrpIn(g, grpOfUnit(g, w), 'styled', b, { p, s: p.sc || { colors: colorSet(p.color) }, who: us, t: U(g, p.queue[p.idx]) });
    if (!hold(g, b, 'style')) styleEnd(g, b);
  }
  function styleEnd(g, b) {
    const p = b.pending, z = p.sty; delete p.sty; if (!z) return;
    if (z.off) { log(g, `${unitLabel(g, U(g, z.by))} 的${z.kind === 'style' ? '战术风格' : '反制'}被无效，要另外响应这次攻击`, b.groups); return; }
    const us = U(g, z.by); if (z.kind === 'style') trkTurn(g, us, b).resp++;
    missCurrent(g, b, z.text); if (z.kind === 'style') { emit(g, us, 'respond'); fireGrpIn(g, grpOfUnit(g, us), 'styleUse', b, { how: 'resp', who: us }); }
  }
  function missCurrent(g, b, text) {
    const p = b.pending; const tref = p.queue[p.idx];
    emitEvent(g, 'ATTACK_MISS', { battle: b.id, from: p.from, target: tref }, b.groups);
    if (!p.share && !p.apart && !gflag(groupOfRef(g, tref), 'noShare')) sharePartner(p, tref, false);
    p.results.push({ t: tref, hit: false });
    { const x = { p, s: p.sc || { colors: colorSet(p.color) }, t: U(g, tref) }, w = U(g, p.from); fireScript(g, w, 'missed', b, x); fireSc(g, w, p.sc, 'missed', b, x); if (w && !w.dead) fireScript(g, grpOfUnit(g, w).units[w.role === 'servant' ? 'u' : 's'], 'mateMissed', b, Object.assign({}, x, { from: w })); }
    const target = U(g, tref);
    if (p.difficulty >= 3 && hasAb(target, '必须开辟的……生路')) draw(g, target, 2);
    if (p.fist === 'responded') discardRandomBase(g, b, U(g, tref), '勇者之拳');
    fx(g, { type: 'miss', unit: tref }, b.groups);
    log(g, text, b.groups);
    advancePending(g, b);
  }
  function hitCurrent(g, b, why) {
    const p = b.pending; const tref = p.queue[p.idx];
    if (!p.share && !p.apart && !gflag(groupOfRef(g, tref), 'noShare')) sharePartner(p, tref, true);
    const tu = U(g, tref);
    // 目标身上的层数状态：[蝎毒] 类加伤、[伤害免疫] 类防止
    let extra = 0; const stNote = [];
    let prevented = false;
    for (const name of stNull(g, tu) ? [] : Object.keys(tu.statuses || {})) {
      const d = statusDef(g, name); const st = tu.statuses[name];
      if (d.dmgPerStack && (!d.fromSrc || st.src === p.srcGroup)) { extra += st.n * d.dmgPerStack; stNote.push(`[${name}]×${st.n} 伤害+${st.n * d.dmgPerStack}`); if (d.consume) addStatus(g, tu, name, -st.n); }
    }
    const shooter = U(g, p.from), m = scriptMods(); m.dr += world(g, 'wDr', { t: tu, w: shooter });
    const hx = { p, m, s: p.sc || { colors: colorSet(p.color), ordinary: p.ordinary }, t: tu, tg: groupOfRef(g, tref), from: shooter };
    { m.flat += world(g, 'wFlat', { t: tu, w: shooter, s: hx.s, p }); fireScript(g, shooter, 'dealt', b, hx); eachUp(g, shooter, m, (p.ups || []).slice()); fireScript(g, tu, 'taken', b, hx); if (shooter !== tu && flag(tu, 'noMore')) { extra = 0; m.flat = Math.min(0, m.flat); } /* 受到的伤害不能被增加 */ }
    if (p.tB && p.tB[tref]) m.bonus += p.tB[tref]; // 只对这个目标的增伤
    let dtype = p.bluntFor === tref ? 'blunt' : m.type || p.dmgType; const cap = (p.cap || 0) + m.base * 2;
    const bonusNow = p.rawBonus == null ? p.bonus + m.bonus : cap > 0 ? Math.min(p.rawBonus + m.bonus, cap) : p.rawBonus + m.bonus;
    const bonusUse = stOff(shooter, 'bonus') ? Math.min(0, bonusNow) : Math.round(bonusNow * (p.bonusMul == null ? 1 : p.bonusMul) * m.bonusMul), drNow = (tu.dr || 0) + m.dr;
    if (dtype === 'loss') { g.lossBy = p.from; m.flat -= lossCut(g, tu, b); delete g.lossBy; } if (dtype === 'true') m.flat += world(g, 'wTrue', { t: tu, w: shooter });
    const r = applyDamage(g, tu, p.base + extra + m.base * (p.mul || 1) + m.flat + vuln(g, tu), bonusUse, dtype, { forceBlunt: p.bluntFor === tref, prevent: m.prevent, stNote, dr: m.dr, noDr: p.noDr || m.noDr, noAc: p.noAc || m.noAc, from: shooter, sc: p.sc, p, conv: m.conv, noGuard: p.noGuard, fin: m.fin, max: m.max });
    prevented = !!r.prevented;
    if (r.type) dtype = r.type; p.bUse = (DMG_TYPES[dtype] || {}).bonus && !prevented ? bonusUse : 0; // 这次伤害计入的增伤
    const least = prevented ? 0 : Math.max(m.min, p.min || 0); if (r.hp < least) { tu.hp -= least - r.hp; r.hp = least; }
    damageEvent(g, tu, r);
    const damage = dtype !== 'loss';
    const deferHit = damage && tu.hp <= 0;
    if (damage && !deferHit) recordHit(g, shooter, tu, r.hp, dtype, b);
    if (r.hp > 0) fireScript(g, tu, 'drop', b, { n: r.hp, kind: damage ? 'dmg' : 'loss' });
    p.results.push({ t: tref, hit: true, dmg: r.hp });
    if (damage && !prevented) soulPress(g, b, tu);
    fx(g, { type: 'hit', unit: tref, dmg: r.hp, absorbed: r.absorbed, reduced: r.reduced, hp: tu.hp, hpMax: tu.hpMax, dmgType: dtype }, b.groups);
    { const s = `${unitLabel(g, tu)} ${why}，受到${DMG_TYPES[dtype].n} ${r.hp}${stNote.length ? `（${stNote.join('，')}）` : ''}${r.absorbed ? `（AC吸收${r.absorbed}）` : ''}${r.reduced ? `（减伤${r.reduced}）` : ''}`; log(g, `${s}，HP ${tu.hp}/${tu.hpMax}`, b.groups, { own: [grpOfUnit(g, tu).id], pub: s }); }
    // 命中后的效果（牌面上的“命中后令目标获得N层…”）
    if (p.onHit && p.onHit.length && tu.hp > 0) {
      p.onHit.forEach(e => { if (e.k === 'status') { const got = addStatus(g, tu, e.name, e.n, p.srcGroup); log(g, `${unitLabel(g, tu)} 获得${got}层[${e.name}]（${stText(tu)}）`, b.groups); } });
    }
    const colored = !['none', 'unknown'].includes(p.color);
    const roundDamage = damage || (p.dmgType !== 'loss' && (flag(shooter, 'allLoss') || flag(tu, 'allLoss')));
    if (r.hp > 0) { tu.lastHitBy = p.from.split(':')[0]; tu.lastRef = p.from; }
    const attacker = U(g, p.from);
    if (hasAb(attacker, '封印之仪') && r.before >= tu.hpMax / 2 && tu.hp < tu.hpMax / 2 && r.hp > 0) {
      const marked = attacker.sealTargets ||= [];
      if (!marked.includes(tref) && !attacker.hand.some(id => g.cards[id]?.name === '封印之仪')) {
        const zone = [attacker.deck, attacker.discard].find(z => z.some(id => g.cards[id]?.name === '封印之仪'));
        if (zone) {
          const i = zone.findIndex(id => g.cards[id]?.name === '封印之仪');
          attacker.hand.push(zone.splice(i, 1)[0]);
          marked.push(tref);
          log(g, '【封印之仪】检索该牌加入手牌', [p.srcGroup]);
        }
      }
    }
    if (hasAb(attacker, '夺取圆环之理') && tu.hand.length) {
      const count = attacker.circleHits?.round === g.round ? attacker.circleHits.count : 0;
      if (count < 2) {
        g.cards[pickR(g, tu.hand)].temp = true;
        attacker.circleHits = { round: g.round, count: count + 1 };
      }
    }
    emit(g, attacker, 'hit', { target: tref });
    if (r.hp > 0 && tu.hp > 0) emit(g, tu, 'hpLoss');
    const ax = { p, s: hx.s, t: tu, tg: hx.tg, from: attacker, dmg: r.hp, dtype, gotBonus: DMG_TYPES[dtype].bonus && bonusUse > 0, drNow };
    fireScript(g, attacker, 'hit', b, ax); { const m = grpOfUnit(g, attacker).units[attacker.role === 'servant' ? 'u' : 's']; if (m && !m.dead) fireScript(g, m, 'mateHit', b, ax); }
    fireSc(g, attacker, hx.s, 'hit', b, ax);
    if (p.more && !prevented && !attacker.dead) { const z = scriptCtx(g, attacker, { id: 'st:v', name: p.src.replace(/[【】]/g, ''), body: '', sv: {}, cdLeft: 0 }, 'hit', b, ax); p.more.forEach(([n, k]) => { if (tu.hp > 0) z.hurt(n, tu, k); }); if (z.notes.length) log(g, `${p.src}：${z.notes.join('，')}`, b.groups); }
    if (damage && !prevented) fireScript(g, tu, 'struck', b, Object.assign({}, ax, { reduced: r.reduced, absorbed: r.absorbed }));
    if (damage && r.hp > 0 && tu.hp > 0) fireScript(g, tu, 'hurt', b, ax);
    if (tu.quiet && !tu.dead) killUnit(g, tu, b);
    if (tu.dead) { if (r.hp > 0) { if (damage) groupDamage(g, shooter, tu, r.hp); if (colored && roundDamage) b.damaged = true; } p.queue = p.queue.filter((z, i) => i <= p.idx || groupOfRef(g, z).alive); advancePending(g, b); return; } // 被直接击杀
    if (tu.hp <= 0) fatalSave(g, tu, b, { p, loss: !damage, from: attacker, before: r.before });
    if (tu.hp > 0 && p.difficulty >= 3 && hasAb(tu, '必须开辟的……生路')) draw(g, tu, 2);
    if (tu.hp <= 0 && hasAb(tu, '电子之躯') && !tu.electronic) {
      tu.electronic = true;
      tu.hp = Math.min(8, tu.hpMax);
      tu.dmg -= 2;
      { const s = `【电子之躯】${unitLabel(g, tu)}防止死亡`; log(g, `${s}，HP回复至${tu.hp}`, b.groups, { own: [grpOfUnit(g, tu).id], pub: s }); }
    }
    // 致命一击等秘钥①决定后再累计，避免回滚时覆盖其他攻击的记录。
    const credit = (damage || (colored && roundDamage)) && r.hp > 0 ? { from: p.from, n: r.hp, damage, colored: colored && roundDamage, deferred: deferHit && dtype } : null;
    if (tu.hp <= 0) { emitEvent(g, 'UNIT_DYING', { unit: tref }, b.groups); b.pending = { type: 'death', unit: tref, prevHp: r.before, resume: p, credit }; log(g, `${unitLabel(g, tu)} 濒死！`, b.groups); return; }
    if (deferHit) recordHit(g, shooter, tu, r.hp, dtype, b);
    if (credit) { if (credit.damage) groupDamage(g, shooter, tu, r.hp); if (credit.colored) b.damaged = true; }
    advancePending(g, b);
  }
  function advancePending(g, b) {
    if (awaitingGM(g) || asking(g, b)) { b.gmAdvance = true; return; }
    delete b.gmAdvance;
    const p = b.pending;
    const dy = nextDying(g, b); if (dy) { dy.resume = p; b.pending = dy; return; } // 技能扣血造成的濒死先处理
    if (p.queue && !b.field && !b.held && (b.cut && b.cut.by || (g.endAll && g.endCut))) p.queue = p.queue.slice(0, p.idx + 1); // 当前结算被终止
    p.idx++;
    while (p.idx < p.queue.length && (U(g, p.queue[p.idx]).dead || (!b.field && !b.groups.includes(p.queue[p.idx].split(':')[0])) || (p.off || []).includes(p.queue[p.idx]))) p.idx++; // 中途退场的目标跳过
    if (p.idx >= p.queue.length) {
      b.pending = null;
      { const w = U(g, p.from), x = { p, s: p.sc || { colors: colorSet(p.color) } }; fireScript(g, w, 'done', b, x); fireSc(g, w, p.sc, 'done', b, x); }
      if (p.claw && p.results.every(x => !x.dmg)) { const u = U(g, p.from); if (u && !u.dead) u.mp = Math.min(u.mpMax, u.mp + 2); }
      if (b.held && heldBack(g, b, p.results.some(z => z.hit))) return;
      if (b.field) { g.strikes = (g.strikes || []).filter(s => s !== b); log(g, `战斗外攻击结算完毕：${p.results.map(r => `${unitLabel(g, U(g, r.t))}${r.hit ? `受到${r.dmg}` : '响应成功'}`).join('，')}`, b.groups); return; }
      if (b.abilitySeries) {
        const series = b.abilitySeries;
        if (series.kind === 'nightmare') series.missBonus = p.results.some(x => !x.hit) ? 2 : 0;
        if (nextSeriesAttack(g, b)) return;
      }
      if (pump(g, b) && b.pending) return;
      checkBattleEndAfterKill(g, b); return;
    }
    // 范围攻击：同组只响应一次，队友跟着同一个结果
    if (p.share && p.share.ref === p.queue[p.idx]) { const s = p.share; delete p.share; if (s.hit) takeHit(g, b, '随队友一起承受（范围攻击同组只响应一次）'); else missCurrent(g, b, `范围攻击：${unitLabel(g, U(g, s.ref))}随队友一起响应成功`); return; }
    delete p.share;
    prepareAttackTarget(g, b);
    autoRespondTarget(g, b);
  }
  // 将要受到伤害：本人的 guard、同组另一名角色的 mateGuard 可以减免（c.cut）、增加（c.more）或由某人替承受（c.cover）；
  // 替承受的部分在本次伤害之后单独结算，不会再被替代；c.post(f) 在这些都结算完后再执行
  function guardDamage(g, u, amt, type, o) {
    const x = { t: u, n: amt, dtype: type, from: o.from || null, s: o.sc || null, p: o.p || null, covered: o.covered, shifts: [], posts: [], lates: [] };
    if (!SC || amt <= 0 || u.dead || type === 'true' || type === 'loss' || o.noGuard) return x; // noGuard：无法被防止
    x.cut = k => { k = Math.max(0, Math.min(x.n, Math.floor(k))); x.n -= k; return k; };
    x.more = k => { x.n += Math.max(0, Math.floor(k)); };
    x.cover = (k, who, noDr) => { k = Math.max(0, Math.min(x.n, Math.floor(k))); if (o.covered || !k || !who || who.dead || who === u) return 0; x.n -= k; x.shifts.push({ who, k, noDr }); return k; };
    x.post = f => { x.posts.push(f); };
    x.late = f => { x.lates.push(f); };
    const grp = grpOfUnit(g, u), m = grp && grp.units[u.role === 'servant' ? 'u' : 's'], b = grp && liveBattle(g, grp);
    fireScript(g, u, 'guard', b, x); if (!o.covered && m && !m.dead) fireScript(g, m, 'mateGuard', b, x);
    return x;
  }
  // 直伤和代承伤害没有攻击队列，用可存档的参数在选择后继续结算。
  function offerBlunt(g, t, b, data) {
    const ab = t.abilities.find(y => scriptOf(y)?.divinity);
    return ab && runHook(g, t, ab, 'willHit', b, { p: { dmgType: data.type }, incoming: { ...data, divinity: true } });
  }
  function resumeDamage(g, t, b, data, blunt) {
    const from = data.from && U(g, data.from);
    if (data.orig) return coverHit(g, t, data.n, data.type, data.noDr, U(g, data.orig), from, blunt);
    const ab = from.abilities.find(y => y.id === data.skill) || { id: data.skill, name: data.name };
    const c = scriptCtx(g, from, ab, 'direct', b, {});
    c.hurt(data.n, t, data.type, data.noSrc, { ...data, blunt });
    if (c.notes.length) log(g, `【${data.name}】${c.notes.join('，')}`, b?.groups || [grpOfUnit(g, t).id]);
  }
  function coverHit(g, who, k, type, noDr, orig, from, blunt) {
    const grp = grpOfUnit(g, who), b = liveBattle(g, grp), before = who.hp;
    if (blunt == null && offerBlunt(g, who, b, { n: k, type, noDr, orig: orig.ref, from: from?.ref })) return;
    if (blunt) type = 'blunt';
    else if (flag(who, 'allTrue')) type = 'true';
    const r = applyDamage(g, who, k, 0, type, { covered: true, forceBlunt: blunt, noDr, from });
    damageEvent(g, who, r);
    type = r.type || type;
    if (!r.prevented) soulPress(g, b, who);
    groupDamage(g, from, who, r.hp);
    { const s = `${unitLabel(g, who)} 替${unitLabel(g, orig)}承受了${r.hp}点${(DMG_TYPES[type] || DMG_TYPES.normal).n}${r.absorbed ? `（AC吸收${r.absorbed}）` : ''}${r.reduced ? `（减伤${r.reduced}）` : ''}`; log(g, `${s}，HP ${who.hp}/${who.hpMax}`, b ? b.groups : [grp.id], { own: [grpOfUnit(g, who).id], pub: s }); }
    if (r.hp > 0) { fireScript(g, who, 'drop', b, { n: r.hp, kind: 'dmg' }); if (who.hp > 0) fireScript(g, who, 'hurt', b, { t: who, from, dmg: r.hp, dtype: type, cover: true }); }
    dropCheck(g, who, before, b, { from });
  }
  const primeFor = (g, u, n = g.round) => isPrime(n) || (n > 0 && n % 2 === 0 && flag(u, 'evenPrime')) || (n > 0 && (n === 1 || n % 3 === 0) && flag(u, 'prime3')); // 【无言的期盼】：偶数也算质数；prime3：1和3的倍数也算
  // 公屏有能力被展示：annR 记在角色和整局上，announced 通知所有人
  function annMark(g, u, a) { u.annR = g.round; g.annR = Math.max(1, g.round); if (a && a.id && !/^st:/.test(a.id)) fireAll(g, 'announced', { ab: a, w: u }); }
  const abSeen = (g, u, id) => { if (!u.abR || u.abR.r !== g.round) u.abR = { r: g.round, l: [] }; if (!u.abR.l.includes(id)) u.abR.l.push(id); }; // 本回合使用 / 触发过的能力
  // 别组展示过的能力：名字和正文对在场的其他组公开（规则书：使用、触发时必须展示），记在看到的那一组身上，之后随时能查。返回这一轮里头一次看到的组
  // how：use 使用 · on 触发 · pub 公屏展示（不写是谁的，u 传 null）
  const hidAb = ab => /无法获悉本/.test(ab.body || '') || !!(scriptOf(ab) || {}).quietUse; // 正文写明别组不能得知的，什么时候都不展示
  const shyAb = ab => hidAb(ab) || /不公示|不展示来源|秘密|暗中/.test(ab.body || ''); // 正文写明要保密的，触发时不展示
  const pubUse = ab => /公屏(?:宣告)?使用|公屏(?:宣告|宣言|解放|释放|进行|选择|选定|创造|揭示并使用)|并于公屏展示本/.test(ab.body || ''); // 使用时要向所有人公开的（只在开局、触发时展示的不算）
  function showAb(g, u, ab, gids, how, b) {
    if (!ab || !ab.id || /^st:/.test(ab.id) || hidAb(ab)) return [];
    const own = u && grpOfUnit(g, u).id, w = u ? u.ref : '', k = [g.round, b ? b.id : '', b && b.started ? b.round + '/' + b.cur : g.phase].join('/'), fresh = [];
    for (const id of new Set(gids)) {
      const me = id !== own && G(g, id); if (!me) continue;
      const l = (me.saw ||= []); let y = l.find(z => z.id === ab.id && z.u === w);
      if (y && y.k === k && how !== 'use') continue; // 同一轮里触发很多次只算一次
      if (!y) l.push(y = { id: ab.id, u: w, n: 0 });
      Object.assign(y, { name: ab.name, type: ab.type, body: ab.body, n: y.n + 1, r: g.round, how, k, q: (g.sawSeq = (g.sawSeq || 0) + 1) });
      fresh.push(id);
    }
    return fresh;
  }
  const isPrime = n => { if (n < 2 || n % 1) return false; for (let i = 2; i * i <= n; i++) if (n % i === 0) return false; return true; };
  // 在保底伤害、保留 HP 等修正之后记录，避免把后续触发的治疗计入伤害。
  function damageEvent(g, t, r) {
    if (!t.ref) return;
    const own = t.ref.split(':')[0], y = G(g, own), b = (y && liveBattle(g, y)) || fieldStrikes(g).find(s => s.groups.includes(own));
    // 扣了几点对参战各方公开（战报也是这样）；before/after 只留给受伤的那组，见 filterEvents
    emitEvent(g, 'DAMAGE_DEALT', { target: t.ref, before: r.before, after: r.before - r.hp, dmg: r.hp,
      absorbed: r.absorbed || 0, reduced: r.reduced || 0, dmgType: r.type }, [...new Set([own].concat(b ? b.groups : []))]);
  }
  function applyDamage(g, u, base, bonus, type, o = {}) {
    let T = DMG_TYPES[type] || DMG_TYPES.normal;
    let amt = Math.max(0, base + (T.bonus ? bonus : 0));
    if (!o.forceBlunt && o.from && !['true', 'loss'].includes(type) && primeFor(g, o.from, amt) && flag(o.from, 'primeTrue')) { type = 'true'; T = DMG_TYPES.true; }
    if (type !== 'true' && type !== 'loss' && !o.noGuard) {
      const shield = !stNull(g, u) && Object.keys(u.statuses || {}).find(name => u.statuses[name].n > 0 && (statusDef(g, name).prevent || SC?.status(name)?.prevent));
      if (shield) { addStatus(g, u, shield, -1); o.stNote?.push(`[${shield}]防止了这次伤害`); }
      if (shield || o.prevent) return { hp: 0, absorbed: 0, reduced: 0, before: u.hp, type, prevented: true };
    }
    const gd = type === 'true' || type === 'loss' ? { n: amt, shifts: [], posts: [], lates: [] } : guardDamage(g, u, amt, type, o);
    amt = gd.n;
    const before = u.hp; let absorbed = 0, reduced = 0;
    if (T.ac && u.ac > 0 && !o.noAc) { absorbed = Math.min(u.ac, Math.max(0, amt - 1)); u.ac -= absorbed; amt -= absorbed; if (absorbed && u.ref) { const z = trkTurn(g, u, null); z.acUsed = (z.acUsed || 0) + absorbed; } }
    { const y = T.ac && amt > 0 && !o.noAc && u.ref ? grpOfUnit(g, u) : null; if (y && y.acPool && y.acPool.r === g.round && y.acPool.n > 0) { const k = Math.min(y.acPool.n, Math.max(0, amt - 1)); y.acPool.n -= k; absorbed += k; amt -= k; } } // 整组共用的[临时]AC
    const own = (u.dr || 0) + Math.max(0, o.dr || 0); // minDr：这点减伤不和其他减伤叠加；pen：来源无视2点减伤
    const ubw = u.role === 'servant' && u.ref && inUbw(CUR_G || {}, (grpOfUnit(g, u) || {}).loc) || !!(u.ref && o.from && inDuo(CUR_G || {}, (grpOfUnit(g, u) || {}).loc) && o.from.ref === CUR_G.duo.w);
    const dr = o.noDr || ubw || stOff(u, 'dr') ? 0 : (flag(u, 'minDr') ? Math.max(1, own) : own) + Math.min(0, o.dr || 0) - (o.from && o.from !== u ? (flag(o.from, 'pen3') ? 3 : flag(o.from, 'pen') ? 2 : 0) : 0) - (((u.statuses || {})['流血'] || {}).n > 0 && !stNull(g, u) ? 1 : 0); // [流血]：忽略1点减伤
    if (T.dr && dr > 0 && amt > 0) { reduced = Math.min(amt, Math.max(0, dr - (hasAb(u, '必须开辟的……生路') ? 3 : 0))); amt -= reduced; }
    if (type !== 'loss' && !ubw && hasAb(u, '精灵加护')) amt = Math.min(amt, Math.ceil(u.hpMax / 4));
    if (type !== 'loss' && !ubw && hasAb(u, '护身鎏金')) amt -= Math.min(3, Math.floor(amt / 2));
    if (o.fin) amt = Math.floor(amt * o.fin); if (o.max != null) amt = Math.min(amt, o.max);
    gd.lates.forEach(f => { gd.n = amt; f(amt); amt = gd.n; });
    if (o.conv && amt > 0) { const k = addStatus(g, u, o.conv.name, amt, o.conv.src), z = grpOfUnit(g, u); log(g, `${unitLabel(g, u)} 受到的${amt}点伤害转化为${k}层[${o.conv.name}]`, [z.id, o.conv.src]); amt = 0; }
    if (o.from && o.from !== u && amt > 0 && amt >= u.hp && u.hp > 0 && flag(o.from, 'spare')) { if (u.hp > 1) amt = u.hp - 1; else { amt = 1; u.quiet = 1; } } // spare：致命伤害改为剩1HP；目标只剩1HP时直接死亡，不触发死亡相关的效果
    if (amt > 0 && flag(u, 'rose')) amt = type === 'loss' ? 0 : 1;
    u.hp -= amt; u.byLoss = type === 'loss';
    gd.shifts.forEach(z => coverHit(g, z.who, z.k, type, z.noDr, u, o.from || null)); gd.posts.forEach(f => f());
    return { hp: amt, absorbed, reduced, before, type };
  }
  function deathChoice(g, grp, a) {
    const b = holderFor(g, grp, 'death');
    const p = b && b.pending;
    if (!p) throw new Error('现在没有需要你处理的濒死');
    const tu = U(g, p.unit);
    const us = grp.units.u;
    if (a.useKey) {
      if ((us.dead && !us.ghostKey) || us.keys < 1) throw new Error('没有秘钥了');
      if (keyBanned(g, grp)) throw new Error('能力写明你们无法使用秘钥'); if (keyBar(g, tu)) throw new Error('能力写明这个角色现在不能成为秘钥的目标');
      us.keys--; tu.hp = p.prevHp; keysOut(g, grp, 1, 'use'); fireGrp(g, grp, 'key', { use: 'save', t: tu }); keyAim(g, grp, tu); fireScript(g, tu, 'saved', b, {});
      fx(g, { type: 'key', unit: tu.ref, keys: us.keys }, b.groups);
      log(g, `${unitLabel(g, us)} 使用秘钥，防止了这次致命伤害（剩余秘钥 ${us.keys}）`, b.groups);
    } else {
      if (p.credit) {
        const { from, n, damage: isDmg = true, colored, deferred } = p.credit;
        if (deferred) recordHit(g, U(g, from), tu, n, deferred, b);
        if (isDmg) groupDamage(g, U(g, from), tu, n);
        if (colored) b.damaged = true;
      }
      killUnit(g, tu, b);
    }
    b.pending = p.resume;
    if (!p.resume) { // 不是被攻击打倒的：没有要继续结算的攻击
      if (b.field) { g.strikes = fieldStrikes(g).filter(s => s !== b); return; }
      if (!(pump(g, b) && b.pending)) checkBattleEndAfterKill(g, b);
      return;
    }
    if (!grp.alive) { // 整组退场，后续目标里移除这组
      b.pending.queue = b.pending.queue.filter((t, i) => i <= b.pending.idx || groupOfRef(g, t).alive);
    }
    advancePending(g, b);
  }
  // 战斗打完之后才退场的组：撤离和替换不用再选，不然其他组会一直等
  function closePost(g, grp) {
    for (const b of g.battles) { const p = b.over && b.post[grp.id]; if (!p) continue; if (p.retreat === null) p.retreat = ''; if (p.replaced === null) { releaseOffer(g, grp, p.offer); p.replaced = 'skip'; } }
  }
  function killUnit(g, u, b) {
    const other = grpOfUnit(g, u).units[u.role === 'servant' ? 'u' : 's'], lone = !other.dead && (flag(u, 'lone') || flag(other, 'lone') || (u.role === 'usurper' ? flag(other, 'solo') : flag(u, 'heir'))), gone = u.role === 'servant' ? !u.dead : !lone && !other.dead; // lone：另一方不随之退场；gone：这次有一名幻身退场
    if (u.dying) return; // 正在结算“死亡时”，别的能力又要他死：只死一次
    if (!u.dead && !u.quiet) { u.dying = 1; try { fireScript(g, u, 'died', b, { by: u.lastHitBy ? G(g, u.lastHitBy) : null }); } finally { delete u.dying; } } // 死亡时（能力还在）
    if (!u.dead) g.deadN = (g.deadN || 0) + 1; // 第几名死亡的角色（幻身、篡者都算，随之退场的不算）
    if (!u.dead) emitEvent(g, 'UNIT_DEFEATED', { unit: u.ref });
    u.dead = true; u.hp = Math.min(u.hp, 0);
    const grp = groupOfRef(g, u.ref);
    if (gone) (g.deaths ||= []).push({ r: g.round, gid: grp.id });
    const killerId = u.lastHitBy; u.outBy = other.outBy = (killerId && u.lastRef) || ''; // 因谁造成的伤害退场（随之退场的也算）
    const killer = killerId && G(g, killerId);
    fx(g, { type: 'death', unit: u.ref, name: unitLabel(g, u) });
    log(g, `${unitLabel(g, u)} 死亡${killer ? `，击杀者：${killer.name}` : ''}`, 'all', { own: onSite(g, grp, b).concat(killer ? killer.id : []), pub: `${unitLabel(g, u)} 死亡` });
    // 一方死亡，所在组另一方立即退场（特殊能力由GM处理）
    if (lone) log(g, `${unitLabel(g, other)} 没有随之退场，如常行动`, 'all');
    else if (!other.dead) { other.dead = true; emitEvent(g, 'UNIT_DEFEATED', { unit: other.ref, with: u.ref }); log(g, `${unitLabel(g, other)} 随之退场`, 'all'); }
    if (gone) { g.servantGone = (g.servantGone || 0) + 1; sproutDecay(g); } // 幻身离场计数（初萌之芽）
    if (!lone) { grp.alive = false; grp.engaged = false; closePost(g, grp); }
    // 地点大奖：持有者死亡后回到对应地点的奖池
    if (gone) (g.prizes || []).filter(z => z.holder === grp.id).forEach(z => { z.holder = null; log(g, `地点大奖【${z.name}】回到了 ${z.location} 的奖池`, 'all'); });
    // 在大奖所在地点击杀：战斗中的击杀 → 这场战斗后的替换多出大奖选项；战斗外的击杀 → 回合结束时（本回合没进战斗的话）多一次只能选大奖的替换
    const killLoc = b && !b.field ? b.loc : grp.loc;
    if (gone && killLoc && killLoc !== ARENA) {
      g.spirits = g.spirits || {};
      g.spirits[killLoc] = (g.spirits[killLoc] || 0) + 1;
      g.spiritOf = g.spiritOf || {}; (g.spiritOf[killLoc] = g.spiritOf[killLoc] || []).push(grp.id); // 谁留下的：地图上画它的职阶
      log(g, `${killLoc} 留下了残灵`, 'all');
    }
    const noRw = !!killer && gflag(killer, 'noReward'); // 【祈愿//梦想】：没有击杀奖励和地点大奖
    if (gone && killer && !noRw && killer.id !== grp.id && killer.loc === killLoc && prizesAt(g, killLoc).length) {
      if (b && !b.field) (b.prizeFor = b.prizeFor || {})[killer.id] = killLoc;
      else killer.prizeLate = { loc: killLoc, r: g.round };
    }
    if (gone && killer && killer.id !== grp.id) { ['s', 'u'].forEach(k => { emit(g, killer.units[k], 'kill'); fireScript(g, killer.units[k], 'kill', b, { t: u }); });
      killer.kills++; emitEvent(g, 'KILL', { group: killer.id, victim: grp.name, reward: !noRw }, [killer.id]); if (noRw) log(g, `击杀了 ${grp.name} 的幻身，能力写明你们不能获得击杀奖励`, [killer.id]); else { killer.replacements++;
      (killer.reward = killer.reward || []).push({ victim: grp.name, r: g.round }); for (const k of ['lone', 'moreReward']) if (gflag(killer, k)) killer.reward.push({ victim: grp.name, r: g.round, extra: true }); // 【单独显现】【狩猎的掠夺公主】：额外选一项
      fx(g, { type: 'killReward', group: killer.id, victim: grp.name }, [killer.id]);
      log(g, `击杀了 ${grp.name} 的幻身！现在就能领取击杀奖励：一名角色回满MP并补满手牌，再选一项额外奖励`, [killer.id]);
      log(g, `${killer.name} 击杀了 ${grp.name} 的幻身，等待领取击杀奖励`, 'gm'); }
      // 圣堂代行者：所在组击杀一名幻身后获得1枚秘钥
      const ku = killer.units.u;
      if (!ku.dead && !ku.noKeys && (ku.killKey || ku.arch === '圣堂代行者')) { ku.keys++; fireGrp(g, killer, 'keysIn', { n: 1 }); fx(g, { type: 'keyGain', unit: ku.ref, keys: ku.keys }, [killer.id]); log(g, `【圣堂代行者】击杀后获得1枚秘钥（现有 ${ku.keys}）`, [killer.id]); }
    }
    { const w = u.lastRef && U(g, u.lastRef); if (w && grpOfUnit(g, w) !== grp) w.killC = (w.killC || 0) + 1; } // 这个角色亲手杀死过几名角色（幻身、篡者都算）
    { const w = gone && u.role === 'servant' && u.lastRef && U(g, u.lastRef); if (w && grpOfUnit(g, w) !== grp) w.killN = (w.killN || 0) + 1; } // 这个角色亲手击杀过几名幻身
    if (gone && u.role === 'servant' && u.byLoss) for (const y of aliveGroups(g)) { // lossKill：因HP流失死亡的幻身也算自己击杀
      const w = y !== grp && y !== killer && ['s', 'u'].map(k => y.units[k]).find(z => flag(z, 'lossKill')); if (!w) continue;
      w.killN = (w.killN || 0) + 1; const lr = u.lastRef; u.lastRef = w.ref; ['s', 'u'].forEach(k => { emit(g, y.units[k], 'kill'); fireScript(g, y.units[k], 'kill', b, { t: u }); }); u.lastRef = lr;
      y.kills++; y.replacements++; (y.reward = y.reward || []).push({ victim: grp.name, r: g.round });
      for (const k of ['lone', 'moreReward']) if (gflag(y, k)) y.reward.push({ victim: grp.name, r: g.round, extra: true });
      fx(g, { type: 'killReward', group: y.id, victim: grp.name }, [y.id]); emitEvent(g, 'KILL', { group: y.id, victim: grp.name, reward: true }, [y.id]); log(g, `${grp.name} 因HP流失死亡，也算你们击杀的！现在就能领取击杀奖励`, [y.id]);
    }
    akashaSync(g); fireAll(g, 'anyDeath', { t: u });
    if (SC && lone && u.role === 'servant' && u.dead) forceHook(g, u, 'undead', b, {});
    const alive = aliveGroups(g); if (g.phase === 'over') return;
    if (alive.length <= 1) { g.phase = 'over'; if (alive.length) g.winner = alive[0].id; log(g, alive.length ? `只剩 ${alive[0].name}，获得阿克夏之钥，游戏结束！` : '无人生还'); }
  }
  // ---------- 击杀奖励 ----------
  // 一名角色回满MP、抽到手牌上限；再由一名角色（可同一名）从①~④选一项：
  // ①至多三项CD≥3的能力各清3点CD ②重洗牌堆（在抽牌前） ③回满HP ④（非法参战者）幻身2点属性提升
  const KILL_BONUS = { cd: '①清除CD', reshuffle: '②重洗牌堆', heal: '③回满HP', attrs: '④幻身属性+2', none: '不选' };
  const ATTR_STAT = { str: 'dmg', end: 'hpMax', agi: 'actions', mag: 'mpMax', luk: 'handLimit' };
  // 幻身属性等级提升（永久）：数值随等级表变化，耐久同步增加HP
  function raiseAttrs(g, s, attrs, over) { // over：超过上限的每1级，对应数值+1（HP上限+4）
    const us = s.role === 'usurper', A = us ? RULES.usurperAttrs.attrs : RULES.servantAttrs.attrs; const notes = [];
    for (const [k0, n] of Object.entries(attrs)) { const k = us && k0 === 'luk' ? 'act' : k0; // 篡者的手牌上限是“行动力”，没有敏捷
      const def = A.find(x => x.k === k); if (!def || !n) continue;
      const tbl = def.v; const old = s.attrs[k] || 0; const nw = Math.max(0, Math.min(tbl.length - 1, old + n));
      const st = us ? { str: 'dmg', end: 'hpMax', mag: 'mpMax', act: 'handLimit' }[k] : ATTR_STAT[k], d0 = lv(tbl, nw) - lv(tbl, old) + (over && n > 0 || over === 'under' && n < 0 ? (old + n - nw) * (st === 'hpMax' ? (over > 1 ? over : 4) : 1) : 0), d = st === 'hpMax' && d0 > 0 && flag(s, 'noHpMax') ? 0 : d0; s.attrs[k] = nw;
      const before = s.actions;
      s[st] += d; if (over === 'under') s[st] = Math.max(st === 'hpMax' ? 1 : 0, s[st]); if (st === 'hpMax') s.hp = Math.min(s.hpMax, s.hp + Math.max(0, d)); if (st === 'mpMax') s.mp = Math.min(s.mpMax, s.mp + Math.max(0, d));
      if (st === 'actions') adjustActions(g, grpOfUnit(g, s), s, s.actions - before);
      notes.push(`${def.n} ${RULES.servantAttrs.levels[old] || old}→${RULES.servantAttrs.levels[nw] || nw}（${STAT_CN[st] || st}${d >= 0 ? '+' : ''}${d}）`);
    }
    return notes;
  }
  // ---------- 残灵吸收 ----------
  // 连续3个行动点（Beast【兽之权能】-1）；被宣战/进入战斗/被迫离开会打断，残留进度留在原地，可以被其他组接手（抢夺）
  // 地点上的残灵变少之后，去掉多出来的归属（先留下的先被吸走）；地图开局自带的没有归属
  function trimSpirits(g, loc, taken) {
    const l = (g.spiritOf || {})[loc]; if (!l) return;
    const n = (g.spirits || {})[loc] || 0;
    l.splice(0, Math.max(taken || 0, l.length - n)); if (!l.length) delete g.spiritOf[loc];
  }
  const absorbNeed = grp => flag(grp.units.s, 'absorb1') ? 1 : Math.max(1, 3 - (hasAb(grp.units.s, '兽之权能') ? 1 : 0));
  function absorbInterrupt(g, grp, why) {
    if (!(grp.absorb > 0)) return;
    g.absorbLeft = g.absorbLeft || {};
    g.absorbLeft[grp.loc] = { n: grp.absorb, from: grp.id, r: g.round };
    log(g, `残灵吸收被打断（${why}），进度 ${grp.absorb}/${absorbNeed(grp)} 留在了 ${grp.loc}`, [grp.id]);
    grp.absorb = 0;
  }
  function absorbStep(g, grp) {
    if (!((g.spirits || {})[grp.loc] > 0)) {
      grp.absorb = 0;
      if (g.absorbLeft) delete g.absorbLeft[grp.loc];
      log(g, `${grp.loc} 已经没有残灵可以吸收`, [grp.id]);
      return;
    }
    const need = absorbNeed(grp);
    // 抢夺：从0开始吸收时，如果这里有别的组被迫离开留下的进度，就接着它
    const left = (g.absorbLeft || {})[grp.loc];
    if (!grp.absorb && left && left.from !== grp.id && left.r >= g.round - 1) {
      const o = G(g, left.from);
      if (!o || !o.alive || o.loc !== grp.loc || o.engaged) {
        grp.absorb = Math.min(left.n, need - 1); delete g.absorbLeft[grp.loc];
        log(g, `接手了 ${o ? o.name : '别的组'} 留在 ${grp.loc} 的残灵吸收进度（${grp.absorb}/${need}）`, [grp.id]);
        if (o && o.alive) log(g, `你们留在 ${grp.loc} 的残灵吸收进度被其他组夺走了`, [o.id]);
      }
    }
    grp.absorb = (grp.absorb || 0) + 1;
    emitEvent(g, 'SPIRIT_ABSORB', { group: grp.id, unit: grp.units.s.ref, loc: grp.loc, n: grp.absorb, need, done: grp.absorb >= need }, [grp.id]);
    if (grp.absorb >= need) {
      grp.absorb = 0; if (g.absorbLeft) delete g.absorbLeft[grp.loc];
      g.spirits[grp.loc] = Math.max(0, (g.spirits[grp.loc] || 0) - 1);
      if (g.spirits[grp.loc] <= 0) delete g.spirits[grp.loc];
      trimSpirits(g, grp.loc, 1);
      const free = hasAb(grp.units.s, '兽之权能');
      grp.absorbPick = { n: 3, free }; grp.souls = (grp.souls || 0) + 1;
      log(g, `残灵吸收完成！选择${free ? '3级属性提升（【兽之权能】可以任意分配）' : '三项不同的属性各上升1级'}`, [grp.id]);
      log(g, `${grp.name} 完成了残灵吸收`, 'gm');
      fx(g, { type: 'ability', unit: grp.units.s.ref, name: '残灵吸收完成' }, [grp.id]); acuOpen(g, grp);
    } else log(g, `吸收残灵 ${grp.absorb}/${need}`, [grp.id]);
  }
  function absorbPick(g, grp, a) {
    const z = grp.absorbPick; if (!z) throw new Error('现在没有要分配的残灵吸收');
    const s = grp.units.s; if (s.dead) throw new Error('幻身已退场');
    const attrs = {}; let tot = 0;
    for (const [k, n] of Object.entries(a.attrs || {})) { if (!ATTR_STAT[k] || !(+n > 0)) continue; attrs[k] = Math.floor(+n); tot += attrs[k]; }
    const max = RULES.servantAttrs.levels.length - 1;
    const room = Object.keys(ATTR_STAT).map(k => max - (s.attrs[k] || 0)).filter(n => n > 0);
    const want = Math.min(z.n, z.free ? room.reduce((t, n) => t + n, 0) : room.length); // 快到顶时能分多少算多少
    if (tot !== want) throw new Error(`要正好分配 ${want} 级`);
    if (!z.free && Object.values(attrs).some(n => n > 1)) throw new Error('要选三项不同的属性');
    for (const [k, n] of Object.entries(attrs)) if ((s.attrs[k] || 0) + n > max) throw new Error(`${RULES.servantAttrs.attrs.find(x => x.k === k).n} 已经到顶了`);
    const notes = raiseAttrs(g, s, attrs);
    grp.absorbPick = null; if (grp.absorbMore > 0) { grp.absorbMore--; grp.absorbPick = { n: 3, free: hasAb(s, '兽之权能') }; }
    log(g, `残灵吸收：${notes.join('，') || '属性都已到顶，没有提升'}`, [grp.id]);
    log(g, `${grp.name} 的幻身通过残灵吸收提升了属性`, 'gm');
  }
  function claimKillReward(g, grp, a) {
    if (!(grp.reward || []).length) throw new Error('没有待领取的击杀奖励'); const only = !!grp.reward[0].extra; // 只选一项额外奖励，没有基础奖励
    const u = grp.units[a.unit === 'u' ? 'u' : 's'];
    if (!u || u.dead) throw new Error('这个角色已退场，选另一名');
    const bonus = KILL_BONUS[a.bonus] ? a.bonus : 'none';
    const bu = grp.units[a.bonusUnit === 'u' ? 'u' : a.bonusUnit === 's' ? 's' : (a.unit === 'u' ? 'u' : 's')];
    const notes = [];
    // 先检查，全部合法再结算
    let cds = [];
    if (bonus === 'cd') {
      if (new Set(a.cds || []).size !== (a.cds || []).length) throw new Error('不能重复选择同一项能力清除CD');
      cds = (a.cds || []).slice(0, 3).map(id => { for (const k of ['s', 'u']) { const x = grp.units[k].abilities.find(y => y.id === id); if (x) return x; } return null; });
      if (cds.some(x => !x || (x.cdLeft || 0) < 3)) throw new Error('只能选剩余CD不低于3的能力（至多三项）');
      if (!cds.length) throw new Error('选至少一项CD不低于3的能力');
    }
    if ((bonus === 'heal' || bonus === 'reshuffle') && bu.dead) throw new Error('这个角色已退场');
    let attrs = null;
    if (bonus === 'attrs') {
      if (grp.units.u.arch !== '非法参战者') throw new Error('只有篡者是非法参战者的组可以选④');
      const s = grp.units.s; if (s.dead) throw new Error('幻身已退场');
      attrs = {}; let tot = 0;
      for (const [k, n] of Object.entries(a.attrs || {})) { if (!ATTR_STAT[k] || !(+n > 0)) continue; attrs[k] = Math.floor(+n); tot += attrs[k]; }
      if (tot !== 2) throw new Error('④要分配正好2点属性提升');
    }
    if (bonus === 'reshuffle') { bu.deck = shuffle(g, bu.deck.concat(bu.discard.splice(0))); notes.push(`${unitLabel(g, bu)}重洗牌堆`); }
    if (!only) u.mp = Math.max(u.mp, u.mp + mpGain(g, u, u.mpMax - u.mp));
    const got = only ? 0 : fillHand(g, u);
    if (got) fx(g, { type: 'draw', unit: u.ref, cards: u.hand.slice(-got) }, [grp.id]);
    if (!only) notes.unshift(`${unitLabel(g, u)}回满MP、抽了${got}张`);
    if (bonus === 'cd') { cds.forEach(x => { x.cdLeft = Math.max(0, x.cdLeft - 3); }); notes.push(`清除CD：${cds.map(x => `【${x.name}】→${x.cdLeft}`).join('，')}`); }
    if (bonus === 'heal') { bu.hp = bu.hpMax; notes.push(`${unitLabel(g, bu)}回满HP（${bu.hp}）`); }
    if (attrs) notes.push(...raiseAttrs(g, grp.units.s, attrs));
    const r = grp.reward.shift();
    fx(g, { type: 'killRewardDone', group: grp.id }, [grp.id]);
    log(g, `击杀奖励（${r.victim}）${only ? '·额外一项' : ''}：${notes.join('；') || '不选'}${bonus === 'none' ? '' : `　[${KILL_BONUS[bonus]}]`}`, [grp.id]);
    log(g, `${grp.name} 领取了击杀奖励：${KILL_BONUS[bonus]}`, 'gm');
  }
  // ---------- 阿克夏之钥 ----------
  // 三位幻身退场后的下个回合开始时在随机地点降落；剩4/3/2/1位幻身时需连续16/12/8/4个行动点输入魔力（触发战斗则中止）
  function akashaNeed(g) { const n = aliveGroups(g).filter(x => !x.units.s.dead).length; return n >= 4 ? 16 : n === 3 ? 12 : n === 2 ? 8 : 4; }
  function akashaSync(g) {
    const A = g.akasha; if (!A || !A.carrier) return;
    const c = G(g, A.carrier);
    if (!c || !c.alive) { if (c) A.loc = c.loc; A.carrier = null; log(g, `携带者退场，阿克夏之钥落在 ${A.loc}`); return; }
    if (A.loc !== c.loc) A.loc = c.loc;
  }
  function akashaLand(g, loc) {
    const A = g.akasha;
    A.loc = loc; A.carrier = null; A.progress = {}; A.landed = true; A.landR = g.round;
    fx(g, { type: 'akasha', loc });
    log(g, `阿克夏之钥降落在 ${loc}！到它所在地点连续输入魔力 ${akashaNeed(g)} 个行动点即可许愿获胜（剩余幻身越少，所需越少）`);
    // 秘钥补给：已造成击杀 / 对其他组造成12点伤害 / 受到其他组20点伤害 / 失去所有秘钥
    for (const grp of aliveGroups(g)) {
      const us = grp.units.u; if (us.dead || us.noKeys || us.arch === '非法参战者') continue;
      // 人理救世者：移除区域内所有【人理的重压】并获得1枚秘钥
      const isBurden = id => g.cards[id] && g.cards[id].kind === 'burden', bz = ['deck', 'hand', 'discard'].reduce((n, z) => n + us[z].filter(isBurden).length, 0);
      if (bz || us.arch === '人理救世者') {
        ['deck', 'hand', 'discard'].forEach(z => { us[z] = us[z].filter(id => !isBurden(id)); });
        us.keys++; fireGrp(g, grp, 'keysIn', { n: 1 }); fx(g, { type: 'keyGain', unit: us.ref, keys: us.keys }, [grp.id]);
        log(g, `【人理救世者】移除了${bz}张【人理的重压】，获得1枚秘钥（现有 ${us.keys}）`, [grp.id]);
      }
      const why = grp.kills > 0 ? '已造成击杀' : (grp.dealt || 0) >= 12 ? '已对其他组造成12点伤害' : (grp.taken || 0) >= 20 ? '已受到其他组20点伤害' : us.keys <= 0 ? '已失去所有秘钥' : '';
      if (!why) continue;
      us.keys++; fireGrp(g, grp, 'keysIn', { n: 1 });
      fx(g, { type: 'keyGain', unit: us.ref, keys: us.keys }, [grp.id]);
      log(g, `阿克夏之钥降落：${why}，篡者获得1枚秘钥（现有 ${us.keys}）`, [grp.id]);
      log(g, `${grp.name} 获得1枚秘钥（${why}）`, 'gm');
    }
    fireAll(g, 'grail');
  }
  function akashaMaybeSpawn(g) {
    const A = g.akasha; if (A.landed || A.loc || aliveGroups(g).some(x => gflag(x, 'noGrail'))) return;
    if (g.groups.filter(x => x.units.s.dead).length < 3) return;
    akashaLand(g, g.grailAt || pickR(g, mapOf(g).nodes.map(n => n.id)));
  }
  function grailNow(g) { const A = g.akasha; if (!A || A.landed || A.loc || aliveGroups(g).some(x => gflag(x, 'noGrail'))) return false; akashaLand(g, g.grailAt || pickR(g, mapOf(g).nodes.map(n => n.id))); return true; }
  function checkBattleEndAfterKill(g, b) {
    if (b.over || b.pending || g.phase === 'over') return;
    const live = b.groups.filter(id => G(g, id).alive);
    if (live.length < 2 && !b.over) finishBattle(g, b, '只剩一组');
    else if (!G(g, b.order[b.cur]).alive) endTurn(g, b);
  }

  // ---------- 能力 ----------
  const mateShut = (g, t, by) => by.role === 'usurper' && t.noUsrR === g.round && !t.hand.length; // 【惊喜礼包雨】
  const chNeed = (ab, s) => (ab.chFree ? 0 : Math.max(Math.min(1, s.charge.need), s.charge.need - (ab.chLess || 0))); // chFree：下一次使用不用充能
  // 正文写明在哪个阶段使用的，别的阶段不能用（脚本自己写了 can / at 的由脚本判断）
  function timingNo(g, seg, inB) {
    const t = seg && !seg.passive && !seg.card && seg.timing; if (!t) return '';
    if (/备战/.test(t) && g.phase === 'preparation' || /战斗/.test(t) && g.phase === 'battle' && inB || /行动/.test(t) && (/开始/.test(t.split(/[或/]/)[0]) ? g.phase === 'action' && g.step <= 1 : ['action', 'encounter', 'answer'].includes(g.phase))) return '';
    return `只能在${t.replace(/内$/, '')}使用`;
  }
  const gainOnly = (seg, p) => p.trig === 'gain' || (!p.when && !p.trig && !p.evt && !p.gm?.length
    && (seg.passive || !(seg.cd || seg.cost || seg.free || seg.charge || seg.counter || seg.card))
    && p.fx.some(e => e.k === 'stat' && !e.until));
  function usableAbilityCard(g, u, ab, id) {
    const c = g.cards[id];
    return c?.abilityId === ab.id && !c.payOnly && !cardUseBlocked(g, u, c, false, true);
  }
  function useAbilityCore(g, grp, u, abilityId, o, defer = false) {
    const ab = u.abilities.find(x => x.id === abilityId);
    if (!ab) throw new Error('没有这项能力'); if (isOff(ab)) throw new Error(`【${ab.name}】现在失效，不能使用`);
    if (ab.cdLeft > 0) throw new Error(`【${ab.name}】还在CD（剩${ab.cdLeft}回合）`);
    checkCosts(o);
    const seg = abilitySegment(ab, o);
    const def = scriptOf(ab);
    const cardUse = seg?.card || (ab.fx?.copies > 0 && def?.segFix?.i === (+o.seg || 0));
    // 无尽炮火的追加炮击只重新支付费用，不再打出宝具牌。
    if (cardUse && !def?.repeatEffect?.({ g, sv: ab.sv || {} })) {
      const matches = id => usableAbilityCard(g, u, ab, id);
      if (!u.hand.some(matches)) throw new Error('手里没有对应的能力牌');
      if (o.cards?.length && !u.hand.some(id => matches(id) && !o.cards.includes(id))) throw new Error('这张牌自己不能当作消耗');
    }
    if (!scriptOf(ab)?.use && seg?.parts.length && seg.parts.every(p => gainOnly(seg, p))) throw new Error('常驻效果不能重复触发');
    const pp = ab.prepaid && ab.prepaid.r === g.round && ab.prepaid.seg === (+o.seg || 0) ? ab.prepaid : null; if (pp) Object.assign(o, { x: pp.X, stage: pp.stage, mp: 0, hp: 0, extraMp: 0, cards: [], keys: 0, hpMax: 0, stylePay: null }); // 消耗已经由别人付清
    const load = ammoLoad(ab, seg);
    const pick = scriptOf(ab)?.pick, inB = liveBattle(g, grp); let picked = null;
    if (g.phase === 'preparation' && !seg?.free && !scriptOf(ab)?.outsidePrep) {
      if (!grp.engaged || grp.skipPrep === g.round) throw new Error('未参战或备战环节被跳过了');
    }
    if (pick === 'foe' && o.target) checkMaster(g, u, U(g, o.target), scriptOf(ab));
    const at = scriptOf(ab)?.at; if (at && g.phase !== at) throw new Error(`【${ab.name}】只能在${at === 'action' ? '行动阶段' : '备战环节'}使用`);
    if (scriptOf(ab) && seg && seg.cost && costLv(seg.cost, o).ap && g.phase !== 'action') throw new Error(`【${ab.name}】要消耗行动点，只能在行动阶段使用`);
    if (scriptOf(ab)?.can) { const no = scriptOf(ab).can(scriptCtx(g, u, ab, 'can', inB, { o })); if (no) throw new Error(`【${ab.name}】${no}`); }
    else if (!at) { const no = timingNo(g, seg, inB); if (no) throw new Error(`【${ab.name}】${no}`); }
    if (g.phase === 'preparation' && !seg?.free && !scriptOf(ab)?.outsidePrep) {
      const i = `${+o.seg || 0}/${ab.sv?.f || ''}`;
      if (!seg?.repeat && !scriptOf(ab)?.repeat && !/可重复使用|可多次使用/.test(seg?.text || '')) {
        if (ab.prepUsed?.[i] === g.round) throw new Error('该段能力本次备战环节已经用过了');
        (ab.prepUsed ||= {})[i] = g.round;
      }
    }
    if (pick && (inB || g.phase === 'preparation')) { // 要选这场战斗中的目标；备战环节选同地点的其他组
      picked = typeof o.target === 'string' ? U(g, o.target) : null; const og = picked && grpOfUnit(g, picked);
      if (!picked || picked.dead || og.id === grp.id || !(inB ? inB.groups.includes(og.id) : og.loc === grp.loc)) throw new Error('请选择这场战斗里的一名对手');
      if (pick === 'foeS' && picked.role !== 'servant') throw new Error('这项能力只能指定幻身');
      if (pick === 'foeU' && picked.role !== 'usurper') throw new Error('这项能力只能指定篡者');
    }
    if (typeof o.target === 'string' && warded(g, U(g, o.target), ab, u)) throw new Error(`【${ab.name}】对这个目标不生效`);
    const interference = ab.name === '恶性弹窗·耳机演绎者';
    const weaving = ab.name === '因果编织';
    const potion = ab.name === '可疑的药';
    const intrusion = ab.name === '跨屏入侵';
    let intrusionTarget;

    if (weaving && (g.phase !== 'preparation' || !u.hand.includes(o.effectCard))) throw new Error('因果编织只能在备战环节选择自己的一张手牌');
    if (potion) {
      const dual = hasAb(u, '魔法☆红宝石') && hasAb(u, '魔法☆蓝宝石');
      if (+o.mp !== 2 || !['r','g','b','black','white','none', ...(dual ? ['rb'] : [])].includes(o.effectColor)) throw new Error('可疑的药需要2MP并宣言颜色');
    }
    if (intrusion) {
      intrusionTarget = typeof o.target === 'string' && U(g, o.target);
      const other = intrusionTarget && grpOfUnit(g, intrusionTarget);
      if (g.phase !== 'battle' || +o.mp !== 1 || !other?.alive || other.id === grp.id || other.loc !== grp.loc || intrusionTarget.dead || !intrusionTarget.hand.length) throw new Error('跨屏入侵需要1MP，并选择同地点有手牌的其他组角色');
    }
    if (interference && (g.phase !== 'preparation' || +o.mp !== 1)) throw new Error('恶性弹窗只能在备战环节消耗1MP使用');
    if (seg?.parts.some(p => p.fx.some(e => e.sameLoc))) {
      const target = typeof o.target === 'string' && U(g, o.target);
      const other = target && groupOfRef(g, target.ref);
      if (!target || target.dead || !other?.alive || other.id === grp.id || other.loc !== grp.loc) throw new Error('请选择当前地点一名存活的其他组角色');
      if (!['preparation', 'battle'].includes(g.phase)) throw new Error('此技能只能在备战或战斗阶段使用');
      if (+o.mp !== 1) throw new Error('此技能需要消耗1MP');
    }
    if (load && load.name !== '帷幕弹' && g.phase !== 'preparation') throw new Error('这种弹药只能在备战阶段装填');
    if (load?.name === '帷幕弹' && (g.phase !== 'action' || o.kind !== 'ability' || +o.mp !== 3)) throw new Error('装填帷幕弹需要在行动阶段花费1行动点和3MP');
    // 篡者战术风格：替幻身支付一次至多两张与风格同色的色卡（万色可以不同颜色组合）
    const styleCols = stylePayment(grp, u, o);
    const styleTxt = styleCols.length ? `战术风格代付${styleCols.map(c => COLOR_NAME[c]).join('')}色卡${styleCols.length}张` : '';
    const xv = pp ? pp.X : prePay(g, u, ab, seg, o, inB, styleCols), ch0 = ab.charge || 0;
    if (o.hpMax && u.hpMax <= +o.hpMax) throw new Error('HP上限不足以支付');
    if (o.keys && purple(g)) o.keys = +o.keys + 1; // 【虚式-茈】消耗秘钥时多付1枚
    if (o.keys && !keyCan(g, grp, o.keys)) throw new Error(grp.units.u.keys < o.keys ? '秘钥不足' : '能力写明本回合不能使用或消耗这枚秘钥');
    // 宝具可以用篡者的资源：mateMp / mateX = 篡者出几点MP、几点额外MP，其余由自己出；payer:'u' = 全由篡者出
    const us = grp.units.u, part = (tot, x) => (u === us || us.dead ? 0 : o.payer === 'u' ? +tot || 0 : ab.type !== 'noble' ? 0 : Math.min(+tot || 0, Math.max(0, Math.floor(+x) || 0)));
    if (part(o.mp, o.mateMp) && scriptOf(ab) && scriptOf(ab).ownMp && !ab.acu) throw new Error(`【${ab.name}】的MP不能由御主代付`);
    if (ab.type === 'noble' && flag(u, 'mateNoPay') && (part(o.mp, o.mateMp) || part(o.extraMp, o.mateX) || styleTxt || (o.cards || []).some(id => grp.units.u.hand.includes(id)))) throw new Error('能力写明御主现在不能为你支付宝具消耗');
    if (typeof o.target === 'string' && U(g, o.target) && U(g, o.target) !== u && grpOfUnit(g, U(g, o.target)) === grp && mateShut(g, U(g, o.target), u)) throw new Error('能力写明他没有手牌时不能成为同组篡者能力的目标');
    if (ab.mpCut && +o.mp > 0) { const k = Math.min(ab.mpCut, +o.mp); o.mp = +o.mp - k; delete ab.mpCut; log(g, `【${ab.name}】这次使用少消耗${k}MP`, [grp.id]); }
    if (+o.mp > 0 && flag(u, 'mpLess')) o.mp = +o.mp - 1; // mpLess：所有MP消耗-1
    const mpNext = ab.type !== 'noble' && u.mpNext; if (mpNext && mpNext.r === g.round) { o.mp = (+o.mp || 0) + mpNext.n; log(g, `${unitLabel(g, u)} 这次使用技能多消耗${mpNext.n}MP`, [grp.id]); }
    { const z = ab.type === 'noble' && +o.mp > 0 && u.nobUp; if (z && z.r === g.round) { o.mp = +o.mp + z.n; log(g, `${unitLabel(g, u)} 本回合宝具多消耗${z.n}MP`, [grp.id]); } }
    if (o.cards?.some(id => ![grp.units.s, grp.units.u].some(t => t.hand.includes(id) && !cardUseBlocked(g, t, g.cards[id], !!scriptOf(ab)?.payShield, true)))) throw new Error('手里没有要消耗的牌或该牌不能使用或消耗');
    if (!(+o.mp > 0)) o.mateOwn = Math.max(0, Math.floor(+o.mateMp) || 0); // 脚本自己扣MP的宝具：留给 c.pay
    o.mateMp = part(o.mp, o.mateMp); o.mateX = part(o.extraMp, o.mateX);
    { const lack = o.mateMp ? +o.mp - o.mateMp - mpAll(g, u) : 0; if (lack > 0) o.mateMp += Math.min(lack, Math.max(0, mpAll(g, us) - o.mateMp - o.mateX)); } // 临时多消耗的那几点，自己不够就由篡者补上
    const mpBy = [[u, (+o.mp || 0) - o.mateMp], [us, o.mateMp]].filter(z => z[1] > 0);
    for (const [t, n] of mpBy) { mpFill(g, t, n); if (mpBy.length > 1 && t.mp + t.extraMp < n) throw new Error(`${t === us ? '篡者' : '幻身'}的MP不够（要出${n}，现有${t.mp + t.extraMp}）`); spendMp(t, n); }
    if (mpNext) delete u.mpNext;
    if (o.hp && flag(u, 'rose')) o.hp = 1; if (o.hp) { if (u.hp <= +o.hp) throw new Error('HP不足以支付'); u.hp -= +o.hp; emit(g, u, 'hpLoss'); fireScript(g, u, 'drop', inB, { n: +o.hp, kind: 'cost' }); }
    const payers = [grp.units.s, grp.units.u].map(x => [x, (o.cards || []).filter(id => x.hand.includes(id))]);
    (o.cards || []).forEach(c => { const owner = [grp.units.s, grp.units.u].find(x => x.hand.includes(c)); discardCard(owner, c); if (g.cards[c].name === '哈皮！') applyHappyCard(g, grp, owner); }); curseSync(g);
    for (const [x, ids] of payers) if (ids.length) { fireScript(g, x, 'spentCards', inB, { ids }); if (x !== u) fireScript(g, u, 'mateSpent', inB, { ids, ab }); }
    if (o.keys) { if (grp.units.u.keys < o.keys) throw new Error('秘钥不足'); grp.units.u.keys -= o.keys; keysOut(g, grp, o.keys); }
    for (const [t, n] of [[u, (+o.extraMp || 0) - o.mateX], [us, o.mateX]]) if (n > 0) { if (t.extraMp < n) throw new Error('额外MP不足'); spendExtra(t, n); fireScript(g, t, 'spentX', inB, { n }); }
    if (o.hpMax) { u.hpMax -= +o.hpMax; u.hp = Math.min(u.hp, u.hpMax); }
    if (styleTxt) useStyle(grp.units.u);
    if (seg && seg.charge) { ab.charge = Math.max(0, (ab.charge || 0) - chNeed(ab, seg)); delete ab.chFree; }
    const cd = Math.max(0, (seg && seg.cd ? seg.cd : ab.cd) - (ab.cdCut || 0));
    if (cd) { ab.cdLeft = cd; fireScript(g, u, 'cded', inB, { ab, n: cd }); }
    for (const [t, n] of mpBy) spentMp(g, grp, t, n, inB);
    if (mpBy.length > 1) log(g, `【${ab.name}】的MP：${mpBy.map(([t, n]) => `${unitLabel(g, t)}出${n}`).join('，')}`, [grp.id]);
    trkTurn(g, u, inB).cards += (o.cards || []).filter(id => u.discard.includes(id)).length; if (pp) { delete ab.prepaid; o.cards = pp.cards.slice(); }
    u.usedRound = (u.usedRound || 0) + 1; abSeen(g, u, ab.id); if (/公屏/.test(ab.body)) { annMark(g, u, ab); if (ab.type === 'noble') u.pubNoble = g.round; }
    if (ab.type === 'noble' && cd) trkRound(g, u).nobleCd = true;
    const lvTag = seg && seg.cost && seg.cost.stages ? `·${lvOf(seg.cost, o)}段解放` : '';
    const cost = [xv != null ? `X=${xv}` : '', o.mp ? `${o.mp}MP` : '', o.extraMp ? `${o.extraMp}额外MP` : '', o.hp ? `${o.hp}HP` : '', o.hpMax ? `${o.hpMax}HP上限` : '', (o.cards || []).length ? `${o.cards.length}张牌` : '', o.keys ? `${o.keys}秘钥` : '', seg && seg.charge ? `${seg.charge.need}充能` : '', styleTxt].filter(Boolean).join('+');
    const vis = (scriptOf(ab) || {}).quietUse ? [grp.id] : grp.battle ? (g.battles.find(x => x.id === grp.battle) || {}).groups : [grp.id]; // quietUse：使用时不公示
    fx(g, { type: 'ability', unit: u.ref, name: ab.name }, vis || [grp.id]);
    showAb(g, u, ab, vis || [], 'use', g.battles.find(x => x.id === grp.battle)); if (pubUse(ab)) pubAb(g, ab);
    log(g, `${unitLabel(g, u)} 使用【${ab.name}】${seg && seg.form ? '·' + seg.form : ''}${lvTag}${cost ? '（消耗 ' + cost + '）' : ''}${o.note ? '：' + o.note : ''}`, vis || [grp.id]);
    const data = { o, xv, ch0, styleCols, styleTxt, pickedRef: picked?.ref, load, weaving, potion, intrusion, interference };
    if (defer) return data;
    return resolveAbility(g, grp, u, ab, data);
  }

  function resolveAbility(g, grp, u, ab, data) {
    const { o, xv, ch0, styleCols, styleTxt, pickedRef, load, weaving, potion, intrusion, interference } = data;
    const inB = liveBattle(g, grp), seg = abilitySegment(ab, o), pick = scriptOf(ab)?.pick;
    const picked = pickedRef ? U(g, pickedRef) : null, intrusionTarget = intrusion && U(g, o.target);
    const vis = (scriptOf(ab) || {}).quietUse ? [grp.id] : grp.battle ? (g.battles.find(x => x.id === grp.battle) || {}).groups : [grp.id]; // quietUse：使用时不公示
    const recolor = (card, color) => {
      card.colorBeforeSkill ??= card.color;
      card.color = color;
    };
    // 自动结算：玩家勾选的效果（o.pick = ['part.effect', …]）；没传就跑没有附带条件的句子
    const gmLeft = [];
    if (weaving) {
      recolor(g.cards[o.effectCard], 'none');
      if (draw(g, u, 1)) recolor(g.cards[u.hand.at(-1)], 'r');
      log(g, '【因果编织】原手牌变无色，新抽牌变红色，回合结束恢复', [grp.id]);
    }
    if (potion) {
      const drawn = draw(g, u, 2);
      const keep = colorSet(o.effectColor);
      for (const id of (drawn ? u.hand.slice(-drawn) : [])) {
        const color = g.cards[id].color;
        if (color !== 'rainbow' && !colorSet(color).some(c => keep.includes(c))) discardCard(u, id);
      }
      log(g, `【可疑的药】宣言${colorLabel(o.effectColor)}，已按颜色保留本次摸到的牌`, [grp.id]);
    }
    if (intrusion) {
      if (!intrusionTarget?.hand.length) return ab;
      const card = g.cards[pickR(g, intrusionTarget.hand)];
      card.lockT = turnKey(g, inB);
      log(g, `【跨屏入侵】查看并锁定「${card.name}」（${colorLabel(card.color)}）至本轮结束`, [grp.id]);
      log(g, `【跨屏入侵】你的「${card.name}」本轮不能使用或消耗`, [intrusionTarget.ref.split(':')[0]]);
    }
    if (interference) {
      for (const enemy of aliveGroups(g)) {
        if (enemy.id === grp.id || enemy.loc !== grp.loc) continue;
        for (const target of Object.values(enemy.units)) {
          if (target.dead || hasAb(target, '目醒')) continue;
          if (target.interference?.round !== g.round) target.interference = { round: g.round, count: 0 };
          target.interference.count++;
        }
      }
      log(g, '【恶性弹窗·耳机演绎者】同地点其他组首轮动作−1', vis || [grp.id]);
    }
    if (load) {
      const count = loadAmmo(g, u, load.name, 2, inB);
      log(g, `【${ab.name}】装填后 ${load.name} ${count}/${ammoCap(u, load.name)}`, vis || [grp.id]);
    }
    if (seg && !weaving && !potion && !intrusion) {
      const done = [];
      seg.parts.forEach((p, pi) => {
        if (p.evt || gainOnly(seg, p) || p.stage > lvOf(seg.cost, o)) return; // 事件触发的句子由引擎在事件发生时结算；没解放到的段不结算
        const list = p.fx.filter((e, ei) => e.k !== 'attack' && (e.sameLoc || (o.pick ? o.pick.includes(pi + '.' + ei) : !p.gm.length)));
        if (list.length) done.push(...runFx(g, grp, u, ab, list, o));
        if (p.gm.length) gmLeft.push(...p.gm.filter(line => {
          if (load && /装填|同步消耗|此次攻击消耗MP|本次攻击转变/.test(line)) return false;
          if (interference && /首轮动作-1/.test(line)) return false;
          if (ab.name === '深渊之爪' && /未造成超过0点的伤害/.test(line)) return false;
          if (ab.name === '勇者之拳' && /随机弃置一张普通牌/.test(line)) return false;
          return true;
        }));
      });
      if (done.length) log(g, `【${ab.name}】效果：${done.join('，')}`, vis || [grp.id]);
    }
    {
      const b = liveBattle(g, grp);
      let redo = null, late = null; // used 里 c.redo()：这项能力的使用效果再来一次
      if (pick && !picked) gmLeft.push(ab.body); // 战斗外使用：目标由GM处理
      else if (!seg || !seg.passive) { const pc = (o.cards || []).map(id => g.cards[id] && g.cards[id].color).filter(Boolean).concat(styleCols, Array(o.xtra || 0).fill('rainbow')); const ux = { o, target: picked, X: xv, payCols: pc, payCol: sameCol(pc), stage: lvOf(seg && seg.cost, o), alt: +o.alt || 0 }; const q = useSeen(g, u, ab, picked, b); if (q) late = { u: u.ref, ab: ab.id, q, tr: picked ? picked.ref : null, ux: Object.assign({}, ux, { target: null }) }; else { runHook(g, u, ab, 'use', b, ux); redo = () => runHook(g, u, ab, 'use', b, ux); } }
      const fin = { ch: Math.max(0, ch0 - (ab.charge || 0)), act: +o.actions || 0, useMp: (+o.mp || 0) + (+o.extraMp || 0), useN: (o.cards || []).length, paid: !!(+o.mp || +o.hp || +o.extraMp || (o.cards || []).length), byMate: !!(o.mateMp || o.mateX || o.mateDid || styleTxt) };
      if (late) (g.uses ||= []).push(Object.assign(late, { fin })); else { fireScript(g, u, 'used', b, Object.assign({ ab, redo }, fin)); if (SC) fireAll(g, 'anyUsed', { w: u, ab }); }
    }
    const left = [o.note, gmLeft.length ? '未自动结算：' + gmLeft.join('；') : '', !seg ? '（无解析）' : ''].filter(Boolean).join('　');
    if (left) log(g, `GM请结算：${grp.name}【${ab.name}】${left}`, 'gm');
    return ab;
  }
  // 有人主动使用能力：付完消耗、生效之前，问其他组要不要反制（钩子 seen：c.w 使用者、c.ab 能力、c.to 指定的目标）。返回要等的选择
  function useSeen(g, u, ab, t, b) {
    if (!SC || !u.ref) return null; const n = g.askSeq || 0, me = grpOfUnit(g, u);
    for (const y of aliveGroups(g)) if (y !== me) for (const k of ['s', 'u']) fireScript(g, y.units[k], 'seen', liveBattle(g, y), { w: u, ab, to: t });
    const q = (g.asks || []).filter(k => +k.id.slice(1) > n).map(k => k.id); return q.length ? q : null;
  }
  function runUses(g) { // 都答完了：没被反制的照常生效
    while (g.uses && g.uses.length) {
      const i = g.uses.findIndex(z => !(g.asks || []).some(k => z.q.includes(k.id))); if (i < 0) return;
      const z = g.uses.splice(i, 1)[0]; if (!g.uses.length) delete g.uses;
      const u = U(g, z.u), ab = u && !u.dead && u.abilities.find(y => y.id === z.ab); if (!ab) continue;
      const b = liveBattle(g, grpOfUnit(g, u)), run = () => runHook(g, u, ab, 'use', b, Object.assign({}, z.ux, { target: z.tr ? U(g, z.tr) : null }));
      if (z.no) log(g, `${unitLabel(g, u)} 的【${ab.name}】被反制，没有生效`, b ? b.groups : aliveGroups(g).filter(y => y.loc === grpOfUnit(g, u).loc).map(y => y.id)); else run();
      fireScript(g, u, 'used', b, Object.assign({ ab, redo: z.no ? null : run }, z.fin)); if (!z.no) fireAll(g, 'anyUsed', { w: u, ab });
    }
  }
  // 被动的手动触发：跑一个句子的效果（不付消耗；带CD的被动进CD）
  function triggerPassive(g, grp, u, a, o) {
    const ab = u.abilities.find(x => x.id === a.abilityId); if (!ab || !ab.fx) throw new Error('没有这项能力');
    if (isOff(ab)) throw new Error(`【${ab.name}】现在失效`);
    const seg = abilitySegment(ab, a), p = seg?.parts[+a.part || 0];
    if (!p) throw new Error('没有这个效果');
    if (gainOnly(seg, p)) throw new Error('常驻效果不能重复触发');
    if (seg.cd && ab.cdLeft > 0) throw new Error(`【${ab.name}】还在CD（剩${ab.cdLeft}回合）`);
    if (seg.cd) ab.cdLeft = seg.cd;
    const done = runFx(g, grp, u, ab, p.fx.filter(e => e.k !== 'attack'), o);
    const vis = grp.battle ? (g.battles.find(x => x.id === grp.battle) || {}).groups : [grp.id];
    log(g, `${unitLabel(g, u)}【${ab.name}】触发${p.when ? '（' + p.when + '）' : ''}：${done.join('，') || '（无自动效果）'}`, vis || [grp.id]);
    if (p.gm.length) log(g, `GM请结算：${grp.name}【${ab.name}】${p.gm.join('；')}`, 'gm');
  }

  // 窗口中的秘钥先支付，和能力一样在弹出时才执行效果。
  function useKey(g, grp, a) {
    const us = grp.units.u;
    if (us.dead && !us.ghostKey) throw new Error('篡者已退场');
    if (us.keys < 1) throw new Error('没有秘钥了');
    if (keyBanned(g, grp)) throw new Error('能力写明你们无法使用秘钥');
    if (a.use === 'move' && grp.engaged && (grp.noOutR === g.round || gflag(grp, 'noKeyOut') || noLeave(g, grp) || ((inUbw(g, grp.loc) || inDuo(g, grp.loc)) && !us.dead && !grp.units.s.dead))) throw new Error('能力写明你们不能用秘钥撤离');
    if (a.use === 'move' && gflag(grp, 'noKeyMove')) throw new Error('能力写明你们不能用秘钥移动或撤离');
    const taxB = a.use === 'move' && g.battles.find(x => x.id === grp.battle && !x.over && x.started), tax = taxB ? taxB.groups.filter(id => id !== grp.id && gflag(G(g, id), 'keyTax')).length : 0; if (us.keys < 1 + tax) throw new Error(`能力写明用秘钥撤退要多付${tax}枚`);
    if (!keyCan(g, grp, 1 + tax)) throw new Error('不能消耗最后一枚秘钥');
    const b = chainEnabled(g) && g.phase === 'battle' && liveBattle(g, grp);
    const use = a.use || 'note', cost = 1 + tax;
    if (b && (b.chain?.window || use === 'counter')) {
      const t = grp.units[a.unit === 's' ? 's' : 'u'];
      let frameId;
      if (use === 'counter') {
        const target = counterTarget(g, b, grp, a.frameId);
        if (!b.chain?.window || !target) throw new Error('没有可用的秘钥反制机会');
        frameId = target.id;
        grp.counterKey = 0;
      } else if (use === 'mp' || use === 'redraw') {
        if (t.dead || keyBar(g, t)) throw new Error('这个角色现在不能成为秘钥的目标');
        if (use === 'redraw') checkCosts(a);
      } else if (use === 'move') checkKeyMove(g, grp, a.to);
      else if (use !== 'note' || !String(a.note || '').trim()) throw new Error('请说明秘钥的用途');
      us.keys -= cost; keysOut(g, grp, cost, 'use');
      return declareFrame(g, b, grp, us, 'key', '秘钥', null, [], { a, frameId });
    }
    resolveKey(g, grp, a, cost);
  }

  function resolveKey(g, grp, a, cost) {
    const us = grp.units.u;
    const loc0 = grp.loc;
    const use = a.use || 'note';
    let note, gmNote = '';
    if (use === 'note') {
      note = String(a.note || '').trim().slice(0, 200);
      if (!note) throw new Error('写一下这一枚秘钥用来做什么');
      gmNote = ' —— 请GM结算效果';
    } else if (use === 'mp') { // ① 回复所有MP
      const t = grp.units[a.unit === 's' ? 's' : 'u']; if (t.dead) throw new Error('这个角色已退场');
      if (keyBar(g, t)) throw new Error('能力写明这个角色现在不能成为秘钥的目标'); t.mp = Math.max(t.mp, t.mp + mpGain(g, t, t.mpMax - t.mp));
      note = `①${unitLabel(g, t)}回复所有MP（${t.mp}）`;
    } else if (use === 'redraw') { // ① 弃抽：弃置选中的牌，补满手牌
      const t = grp.units[a.unit === 's' ? 's' : 'u']; if (t.dead) throw new Error('这个角色已退场');
      if (keyBar(g, t)) throw new Error('能力写明这个角色现在不能成为秘钥的目标'); const cards = (a.cards || []).filter(id => t.hand.includes(id));
      cards.forEach(id => discardCard(t, id));
      const got = fillHand(g, t);
      if (got) fx(g, { type: 'draw', unit: t.ref, cards: t.hand.slice(-got) }, [grp.id]);
      note = `①${unitLabel(g, t)}弃抽：弃${cards.length}张，抽${got}张`;
    } else if (use === 'move') { // ② 整组立即移动一次（战斗中为强制撤退）
      note = '②' + keyMove(g, grp, a.to);
    } else throw new Error('未知的秘钥用法');
    if (cost) { us.keys -= cost; keysOut(g, grp, cost, 'use'); }
    fx(g, { type: 'keyUse', unit: us.ref, keys: us.keys, note }, [grp.id]);
    log(g, `${unitLabel(g, us)} 使用了一枚秘钥：${note}（剩余 ${us.keys} 枚）`, [grp.id]);
    log(g, gmNote ? `GM请结算：${grp.name}【令咒】${note}` : `${grp.name} 用秘钥：${note}`, 'gm');
    if (use === 'move') noteMove(g, grp, loc0, 'key');
    { const kt = ['mp', 'redraw'].includes(use) ? grp.units[a.unit === 's' ? 's' : 'u'] : null; fireGrp(g, grp, 'key', { use, t: kt }); if (kt) keyAim(g, grp, kt); }
  }

  // 秘钥②：战斗第二轮之后才能强制撤退。
  function keyMoveDests(g, grp) {
    return Array.from(new Set(adjMoves(g, grp.loc, grp).map(m => m.to).concat(chainMoves(g, grp.loc, grp), grp.strongholds))).filter(l => l !== grp.loc);
  }
  function checkKeyMove(g, grp, to) {
    if (fearStop(g, grp)) throw new Error(FEAR(g, grp)); if (!keyMoveDests(g, grp).includes(to)) throw new Error('只能移动到相邻地点、开放的锁链或自己的据点');
    if (g.decls.some(x => x.to === grp.id && x.status === 'await')) throw new Error('被宣战中，不能用秘钥离开');
    if (g.phase === 'encounter' && (grp.encounter || aliveGroups(g).some(o => o.encounter && o.encounter.others.includes(grp.id)))) throw new Error('遭遇中，等宣战结算后再用');

    const b = g.battles.find(x => x.id === grp.battle && !x.over);

    if (b) {
      if (g.phase !== 'battle' || !b.started) throw new Error('交战中：战斗开始后（第二轮之后）才能用秘钥强制撤退');
      if (b.round <= 2) throw new Error(`秘钥强制撤退要在战斗的第二轮之后（现在第${b.round}轮）`);
      if (b.pending) throw new Error('等当前攻击结算完');
    }
    return b;
  }
  function keyMove(g, grp, to) {
    const b = checkKeyMove(g, grp, to), from = grp.loc;
    let what;
    if (b) {
      const idx = b.order.indexOf(grp.id); const wasCur = idx === b.cur;
      if (idx >= 0) { b.order.splice(idx, 1); if (idx < b.cur) b.cur--; }
      (b.leavers ||= []).push({ id: grp.id, name: grp.name, how: '消耗秘钥强制撤退', round: b.round }); // 规则书只写了战术撤离会被看到方向，强制撤退不公开去向
      b.groups = b.groups.filter(id => id !== grp.id);
      grp.engaged = false; grp.battle = null;
      grp.loc = to;
      log(g, `${grp.name} 使用秘钥强制撤退，离开了战斗`, b.groups.concat([grp.id]), { own: [grp.id], pub: `${grp.name} 使用秘钥强制撤退，离开了战斗（去向不明）` });
      const live = b.groups.filter(id => G(g, id).alive);
      if (live.length < 2) finishBattle(g, b, `${grp.name} 消耗秘钥强制撤退`);
      else if (wasCur) { if (b.cur >= b.order.length) { b.cur = b.order.length - 1; endTurn(g, b); } else beginTurn(g, b); }
      what = `强制撤退到 ${to}`;
    } else {
      grp.loc = to; grp.absorb = 0;
      if (grp.submitted) { grp.submitted = null; log(g, '位置变了，这个行动点已提交的行动作废，请重新提交', [grp.id]); }
      what = `整组移动到 ${to}`;
    }
    akashaSync(g);
    fx(g, { type: 'move', group: grp.id, from, to }, [grp.id]);
    return what;
  }
  function setUsurper(g, grp, us) {
    const old = grp.units.u;
    [...old.deck, ...old.hand, ...old.discard].forEach(id => delete g.cards[id]);
    grp.units.u = mkUsurper(g, grp.id, Object.assign({ player: old.player }, us), grp.loc);
    log(g, `${grp.name} 的篡者卡已更新：${grp.units.u.name}`, 'gm');
  }


  // ---------- AI（单人对战用） ----------
  // grp.bot = {s:true,u:true} 表示这个角色由AI操作；两个都是AI时，这组的共同决定（移动、宣战…）也由AI做
  const isBot = (grp, k) => !!(grp.bot && grp.bot[k]);
  const groupBot = grp => isBot(grp, 's') && isBot(grp, 'u');
  const hpPct = grp => { const s = grp.units.s; return s.dead ? 0 : s.hp / s.hpMax; };
  function pickR(g, arr) { return arr[Math.floor(rngNext(g) * arr.length)]; }
  function tryAct(g, grp, role, a, fallback) {
    const who = { group: grp.id, role, bot: true };
    try { act(g, who, a); return a; }
    catch (e) { if (g.headless && e.name !== 'Error') throw e; /* 批量模拟时程序错误要暴露出来 */ if (fallback) { try { act(g, who, fallback); return fallback; } catch (e2) { /* 放弃 */ } } return null; }
  }
  function botResponse(g, b, p) {
    const tref = p.queue[p.idx]; const grp = groupOfRef(g, tref); const k = tref.split(':')[1];
    const tryUnit = kk => {
      const u = grp.units[kk]; if (u.dead || !isBot(grp, kk)) return null;
      if ((kk === 'u' && k === 's') || (kk === 's' && k === 'u' && flag(u, 'noCover'))) return null; // 篡者不能替幻身响应
      const plan = responsePlan(g, p, u);
      return plan && { type: 'respond', unit: kk, ...plan };
    };
    const own = tryUnit(k) || (k === 'u' ? tryUnit('s') : null);
    if (own) return { role: own.unit, a: own };
    const us = grp.units.u;
    if (isBot(grp, 'u') && !us.dead && !us.styleUsed && !(us.styleOne && p.difficulty > 1) && !p.handOnly && p.noMate !== p.idx && colorSet(p.color).some(c => beats(p)[c] && (us.style === 'rainbow' || beats(p)[c] === us.style))) return { role: 'u', a: { type: 'respond', style: true } };
    if (isBot(grp, k)) return { role: k, a: { type: 'respond', take: true } };
    return null;
  }
  // 批量模拟：第4回合后AI越来越敢打，免得残血的组互相躲到回合上限；正常对局不变
  const nerve = (g, pct) => (g.headless ? pct * Math.max(0, 1 - Math.max(0, g.round - 4) / 6) : pct);
  function botChooseAction(g, grp) {
    const loc = grp.loc; const us = grp.units.u;
    const locCards = us.hand.filter(id => g.cards[id].kind === 'loc' && !frozenOn(g, g.cards[id]));
    const opts = [];
    { const z = botActionAbility(g, grp); if (z) return z; }
    const known = new Set(); grp.intel.filter(i => i.r === g.round).forEach(i => { if (i.units.some(x => !x.left) || (i.entered || []).length) known.add(i.loc); });
    const adj = grp.adjMoved ? [] : adjMoves(g, loc, grp).map(m => m.to);
    const brave = hpPct(grp) >= nerve(g, 0.5);
    // 阿克夏之钥：在它旁边就输入魔力（进行中的不打断），相邻就过去
    const AK = g.akasha;
    if (AK.loc && !AK.carrier && (!AK.secret || AK.loc === loc)) {
      if (AK.loc === loc) return { kind: 'akasha', op: 'channel' };
      if (adj.includes(AK.loc) && rngNext(g) < 0.6) return { kind: 'move', mode: 'adj', to: AK.loc };
    }
    if (AK.carrier === grp.id) return { kind: 'akasha', op: 'place' };
    if (!brave && !gflag(grp, 'noShMove') && grp.strongholds.some(l => l !== loc)) return { kind: 'move', mode: 'stronghold', to: grp.strongholds.find(l => l !== loc) };
    const hunt = adj.filter(l => known.has(l));
    if (brave && hunt.length && rngNext(g) < 0.7) return { kind: 'move', mode: 'adj', to: pickR(g, hunt) };
    const alone = !aliveGroups(g).some(o => o.id !== grp.id && o.loc === loc);
    const w = [];
    if (adj.length) w.push([45, () => ({ kind: 'move', mode: 'adj', to: pickR(g, adj) })]);
    const ch = chainMoves(g, loc, grp); if (ch.length) w.push([10, () => ({ kind: 'move', mode: 'chain', to: pickR(g, ch) })]);
    const st = scoutTargets(g, loc, 1, grp), pin = feared(g, grp) || scoutPin(g, grp); w.push([25, () => ({ kind: 'scout', target: pin ? loc : pickR(g, st.main), extra: st.extra.length && !pin ? pickR(g, st.extra) : undefined })]);
    const here = locCards.find(id => g.cards[id].loc === loc);
    if (here && !grp.strongholds.includes(loc) && g.round > grp.noCardsUntil) w.push([10, () => ({ kind: 'build', card: here, remove: shCount(grp) >= shCap(grp) ? grp.strongholds.find(l => !(grp.shKeep || []).includes(l)) : undefined })]);
    const away = locCards.filter(id => g.cards[id].loc !== loc);
    if (away.length && g.round > grp.noCardsUntil && !gflag(grp, 'noCardMove')) w.push([6, () => { const c = pickR(g, away); return { kind: 'move', mode: 'card', card: c, to: g.cards[c].loc }; }]);
    if (grp.units.s.dead || !(g.spirits && g.spirits[grp.loc] > 0)) { /* 幻身不在或这里没有残灵，不能吸收残灵 */ }
    else if (alone && grp.absorb > 0) w.push([60, () => ({ kind: 'absorb' })]);
    else if (alone) w.push([8, () => ({ kind: 'absorb' })]);
    w.push([4, () => ({ kind: 'pass' })]);
    const tot = w.reduce((t, x) => t + x[0], 0); let r = rngNext(g) * tot;
    for (const [n, f] of w) { if ((r -= n) <= 0) return f(); }
    return { kind: 'pass' };
  }
  // AI用手牌付消耗：颜色要对，付完至少还留一张；付不起返回 null
  function botPayCards(g, u, cost, X) {
    if (typeof cost.cards !== 'number' && !hasX(cost) && cost.cards) return null;
    const need = costAt(cost, X); if (!need.cards) return [];
    const left = u.hand.filter(id => g.cards[id].kind === 'base' && !cardUseBlocked(g, u, g.cards[id], false, true)).sort((x, y) => !!g.cards[y].payOnly - !!g.cards[x].payOnly), out = [];
    const take = f => { const i = left.findIndex(id => f(g.cards[id].color)); if (i < 0) return false; out.push(left.splice(i, 1)[0]); return true; };
    for (const [k, n] of Object.entries(need.colorCards || {})) for (let i = 0; i < n; i++) if (!take(y => colHas(y, k))) return null;
    if (need.same) { const k = ['r', 'g', 'b', 'black', 'white', 'none'].find(z => left.filter(id => colHas(g.cards[id].color, z)).length >= need.same); if (!k) return null; for (let i = 0; i < need.same; i++) take(y => colHas(y, k)); }
    for (let i = 0; i < (need.colored || 0); i++) if (!take(y => y !== 'none')) return null;
    while (out.length < need.cards) if (!take(() => true)) return null;
    return u.hand.length > out.length ? out : null;
  }
  // AI选X：脚本定的就用脚本的；否则在付得起的范围里取最大（默认最多3，脚本可用 aiX 改）
  function botX(g, u, ab, seg, b, lv) {
    const def = scriptOf(ab), cost = seg && costLv(seg.cost, lv); if (!def) return null;
    if (def.x) return def.x(scriptCtx(g, u, ab, 'x', b, {}));
    if (!hasX(cost)) return null;
    const [lo, hi0] = xRange(g, u, ab, b), hi = Math.min(hi0, def.aiX ? def.aiX(scriptCtx(g, u, ab, 'ai', b, {})) : 3), grp = grpOfUnit(g, u);
    for (let X = hi; X >= lo; X--) {
      const n = costAt(cost, X);
      if (mpAll(g, u) >= (n.mp || 0) + (n.extraMp || 0) && u.extraMp >= (n.extraMp || 0) && (!n.hp || u.hp > n.hp + 8) && (!n.hpMax || u.hpMax > n.hpMax + 8)
        && (!n.ap || g.phase !== 'action' || grp.ap >= n.ap) && (!n.act || !b || (b[u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft'] || 0) >= n.act) && botPayCards(g, u, cost, X)) return X;
    }
    return null;
  }
  // AI选分段解放的段数 / 二选一的消耗：脚本 aiStage(c) 定最多解放到第几段（不写=只用第1段），从高往低取第一档付得起的；okc 过滤这个场合付不了的消耗
  function botLv(g, u, ab, seg, b, okc) {
    const def = scriptOf(ab) || {}, cost = seg && seg.cost, grp = grpOfUnit(g, u), multi = !!(cost && (cost.stages || cost.alts));
    const top = cost && cost.stages ? Math.max(1, Math.min(lvMax(cost), def.aiStage ? def.aiStage(scriptCtx(g, u, ab, 'ai', b, {})) || 1 : 1)) : 1;
    const opts = cost && cost.alts ? cost.alts.map((_, i) => ({ alt: i })) : cost && cost.stages ? Array.from({ length: top }, (_, i) => ({ stage: top - i })) : [{}];
    for (const lv of opts) {
      const c = costLv(cost, lv) || {}; if ((okc && !okc(c)) || (multi && c.other)) continue;
      if (def.canLv && def.canLv(scriptCtx(g, u, ab, 'can', b, { stage: lv.stage || 1, alt: lv.alt || 0 }))) continue;
      const X = botX(g, u, ab, seg, b, lv); if ((hasX(c) || def.x) && X == null) continue;
      const need = costAt(c, X), pay = botPayCards(g, u, c, X); if (!pay) continue;
      if (multi && (mpAll(g, u) < (need.mp || 0) + (need.extraMp || 0) || (need.hp && u.hp <= need.hp + 8) || (need.keys && grp.units.u.keys < need.keys) || (need.ap && g.phase === 'action' && grp.ap < need.ap)
        || (need.act && b && (b[u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft'] || 0) < need.act))) continue;
      return { lv, cost: c, X, need, pay };
    }
    return null;
  }
  /** AI在自己的战斗行动里用一项能力：只用能完整结算的（有脚本，或解析后没有要GM处理的句子） */
  function botUseAbility(g, grp, b, foe) {
    const tried = b.botTried || (b.botTried = {});
    for (const k of ['s', 'u']) {
      const u = grp.units[k]; if (u.dead || !isBot(grp, k)) continue;
      for (const ab of u.abilities) {
        const key = `${ab.id}/${b.round}`;
        if (!ab.fx || ab.cdLeft > 0 || isOff(ab) || tried[key]) continue;
        const def = scriptOf(ab);
        const si = ab.fx.segs.findIndex(s => (!s.card || s.use) && !s.passive && !s.counter && (!s.charge || (ab.charge || 0) >= chNeed(ab, s))); if (si < 0) continue;
        const seg = ab.fx.segs[si], cost = seg.cost || {}, fxs = seg.parts.flatMap(p => p.fx), atk = fxs.find(e => e.k === 'attack');
        if (seg.timing && !/战斗/.test(seg.timing)) continue;
        if ((cost.stages || cost.alts) && !def) continue;
        const L = botLv(g, u, ab, seg, b, z => !z.ap && !(z.other && !(def && (def.act || def.selfPay))) && !(hasX(z) && !def)); if (!L) continue;
        const X = L.X, need = L.need, pay = L.pay; if (need.keys && !(def && def.ai)) continue;
        if (def ? !def.use : (!fxs.length || seg.parts.some(p => p.gm.length || p.trig || p.evt || p.when) || (!seg.cd && !seg.cost && !seg.charge) || (atk && (atk.series || atk.times !== 1)) || ammoLoad(ab, seg) || fxs.some(e => !['attack', 'draw', 'heal', 'mp', 'ac', 'extraMp', 'stat'].includes(e.k)))) continue;
        const act1 = def ? (need.act && def.actCut ? Math.max(0, need.act - def.actCut((pay || []).map(id => (g.cards[id] || {}).color))) : need.act) || (typeof def.act === 'function' ? def.act(scriptCtx(g, u, ab, 'ai', b, {})) : def.act != null ? def.act : seg.free ? 0 : 1) : atk ? 1 : 0; // 不是[自由]的主动能力要1动作
        if (mpAll(g, u) < (need.mp || 0) || u.extraMp < (need.extraMp || 0) || (need.hp && u.hp <= need.hp + 6) || (need.hpMax && u.hpMax <= need.hpMax + 6) || (need.keys && grp.units.u.keys < need.keys) || b[u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft'] < act1) continue;
        if (def && (def.at || (def.can && def.can(scriptCtx(g, u, ab, 'can', b, { o: { seg: si, alt: L.lv.alt, x: X } }))))) continue;
        if (def && def.ai && !def.ai(scriptCtx(g, u, ab, 'ai', b, {}))) continue;
        if (!def && !atk && fxs.every(e => e.k === 'heal') && u.hp > u.hpMax - fxs[0].n) continue;
        const tgt = def && def.pick === 'foeU' ? grpOfUnit(g, foe).units.u : foe; if (def && def.pick && tgt.dead) continue;
        tried[key] = 1;
        const done = tryAct(g, grp, k, { type: 'useAbility', unit: k, abilityId: ab.id, seg: si, actions: act1, mp: need.mp || 0, hp: need.hp || 0, extraMp: need.extraMp || 0, keys: need.keys || 0, x: X, cards: pay, stage: L.lv.stage, alt: L.lv.alt, target: tgt.ref, attack: atk ? { targets: [foe.ref], declared: 'r' } : undefined });
        if (done) return done;
      }
    }
    return null;
  }
  /** AI在行动阶段用写了脚本的能力：要行动点的提交，[自由]的直接用；每项每回合最多试一次 */
  function botActionAbility(g, grp, free) {
    for (const k of ['s', 'u']) {
      const u = grp.units[k]; if (u.dead || !isBot(grp, k)) continue;
      for (const ab of u.abilities) {
        const def = scriptOf(ab); if (!def || !def.use || ab.cdLeft > 0 || ab.botR === g.round) continue;
        const si = ab.fx.segs.findIndex(s => !s.card && !s.passive && !!s.free === !!free && (!s.charge || (ab.charge || 0) >= chNeed(ab, s))); if (si < 0) continue;
        const L = botLv(g, u, ab, ab.fx.segs[si], null, z => (z.ap || def.at === 'action') && !z.other); if (!L) continue;
        const X = L.X, nd = L.need, pay = L.pay, need = apNeed(u, ab, si, X, L.lv);
        if (!pay || (!free && grp.ap < need) || mpAll(g, u) < (nd.mp || 0) || u.extraMp < (nd.extraMp || 0) || (nd.hp && u.hp <= nd.hp + 8) || (nd.hpMax && u.hpMax <= nd.hpMax + 8) || (nd.keys && (!def.ai || grp.units.u.keys < nd.keys))) continue;
        const c = scriptCtx(g, u, ab, 'ai', null, {}); if (def.can && def.can(c)) continue;
        ab.botR = g.round; if (def.ai ? !def.ai(c) : rngNext(g) > 0.5) continue;
        return { kind: 'ability', unit: k, abilityId: ab.id, seg: si, mp: nd.mp || 0, hp: nd.hp || 0, extraMp: nd.extraMp || 0, keys: nd.keys || 0, x: X, cards: pay, stage: L.lv.stage, alt: L.lv.alt };
      }
    }
    return null;
  }
  /** AI在备战环节用写了脚本的能力，每项每回合最多一次 */
  function botPrep(g, grp) {
    for (const k of ['s', 'u']) {
      const u = grp.units[k]; if (u.dead || !isBot(grp, k)) continue;
      for (const ab of u.abilities) {
        const def = scriptOf(ab); if (!def || !def.use || def.at !== 'preparation' || ab.cdLeft > 0 || ab.botR === g.round) continue;
        ab.botR = g.round;
        const si = ab.fx.segs.findIndex(s => !s.card && !s.passive); if (si < 0) continue;
        const L = botLv(g, u, ab, ab.fx.segs[si], null); if (!L) continue;
        const X = L.X, nd = L.need, pay = L.pay;
        if (!pay || mpAll(g, u) < (nd.mp || 0) || u.extraMp < (nd.extraMp || 0) || (nd.hp && u.hp <= nd.hp + 8) || (nd.hpMax && u.hpMax <= nd.hpMax + 8) || (nd.keys && (!def.ai || grp.units.u.keys < nd.keys))) continue;
        if (def.ai && !def.ai(scriptCtx(g, u, ab, 'ai', null, {}))) continue;
        const foes = aliveGroups(g).filter(o => o.id !== grp.id && o.loc === grp.loc).flatMap(o => [o.units.s, o.units.u]).filter(y => !y.dead && (!def.pick || def.pick === 'foe' || (def.pick === 'foeS') === (y.role === 'servant')));
        if (def.pick && !foes.length) continue;
        if (tryAct(g, grp, k, { type: 'useAbility', unit: k, abilityId: ab.id, seg: si, actions: 0, mp: nd.mp || 0, hp: nd.hp || 0, extraMp: nd.extraMp || 0, keys: nd.keys || 0, x: X, cards: pay, stage: L.lv.stage, alt: L.lv.alt, target: foes[0] && foes[0].ref })) return { gid: grp.id, role: k, type: 'useAbility' };
      }
    }
    return null;
  }
  /** 让一个AI做一个决定。做了返回描述 {gid, role, type, mine}，没有要做的返回 null */
  function botAct(g) {
    if (awaitingGM(g) || !g.groups.some(x => x.bot)) return null;
    const ph = g.phase;
    for (const k of (g.asks || []).slice()) { // 技能要AI做的选择
      const [gid, role] = k.unit.split(':'), grp = G(g, gid); if (!isBot(grp, role)) continue;
      // 选不下去就不选，还不行就放弃这个选择，把停住的战斗接着往下推。出错时整局会退回出手前，g.asks 里已经不是 k 这个对象，要按编号删，不然会一直重试
      if (!tryAct(g, grp, role, { type: 'choose', id: k.id, pick: askDefault(g, k) }, k.skip ? { type: 'choose', id: k.id, pick: [] } : null)) { g.asks = g.asks.filter(z => z.id !== k.id); askFlow(g); }
      return { gid, role, type: 'choose', battle: k.b };
    }
    // 残灵吸收完成：把最低的三项属性各升一级
    for (const grp of aliveGroups(g)) {
      if (!grp.absorbPick || !groupBot(grp)) continue;
      const s = grp.units.s; const max = RULES.servantAttrs.levels.length - 1;
      const attrs = {}; const at = k => (s.attrs[k] || 0) + (attrs[k] || 0);
      for (let i = 0; i < grp.absorbPick.n; i++) {
        const k = Object.keys(ATTR_STAT).filter(k => at(k) < max && (grp.absorbPick.free || !attrs[k])).sort((x, y) => at(x) - at(y))[0];
        if (k) attrs[k] = (attrs[k] || 0) + 1;
      }
      tryAct(g, grp, 's', { type: 'absorbPick', attrs }, null);
      if (grp.absorbPick) grp.absorbPick = null; // 兜底：分不出去就放弃
      return { gid: grp.id, type: 'absorb' };
    }
    // 大奖额外替换：拿第一项大奖，换掉一项非高稀有的能力
    for (const grp of aliveGroups(g)) {
      if (!grp.prizeOffer || !groupBot(grp)) continue;
      const old = swapOlds(g, grp.units.s).sort((x, y) => (x.hr ? 1 : 0) - (y.hr ? 1 : 0))[0];
      tryAct(g, grp, 's', old ? { type: 'prizeReplace', pick: grp.prizeOffer.offer[0], replace: old.id } : { type: 'prizeReplace' }, { type: 'prizeReplace' });
      return { gid: grp.id, type: 'prize' };
    }
    // 战斗外的攻击：AI目标先响应/处理濒死（有待选询问时先等玩家选完）
    for (const s of (g.strikes || [])) {
      const p = s.pending; if (!p || asking(g, s)) continue;
      if (p.type === 'respond') {
        const r = botResponse(g, s, p); if (!r) continue;
        const grp = groupOfRef(g, p.queue[p.idx]);
        if (tryAct(g, grp, r.role, r.a, { type: 'respond', take: true })) return { gid: grp.id, type: 'respond', strike: s.id };
      }
      if (p.type === 'death') {
        const grp = groupOfRef(g, p.unit); if (!isBot(grp, 'u') && !isBot(grp, p.unit.split(':')[1])) continue;
        const us = grp.units.u;
        if (tryAct(g, grp, 'u', { type: 'death', useKey: !us.dead && us.keys > 0 }, { type: 'death', useKey: false })) return { gid: grp.id, type: 'death', strike: s.id };
      }
    }
    for (const grp of aliveGroups(g)) {
      if (ph === 'prep' && !askOf(g, grp.id)) for (const k of ['s', 'u']) {
        const n = grp.pendingDiscard[k]; if (!n || !isBot(grp, k)) continue;
        const u = grp.units[k], d = cards => ({ type: 'discardDown', unit: k, cards });
        if (!tryAct(g, grp, k, d(u.hand.filter(id => !frozenOn(g, g.cards[id])).slice(-n)), d(dumpPlan(g, u, (grp.mustDiscard || {})[k]).pick))) { delete grp.pendingDiscard[k]; maybeLeavePrep(g); } // 兜底：弃不掉就算了，不能停在这里
        return { gid: grp.id, role: k, type: 'discard' };
      }
      if (!groupBot(grp)) continue;
      if (askOf(g, grp.id)) continue;
      if ((grp.reward || []).length && ph !== 'over') {
        const k = grp.units.s.dead ? 'u' : 's'; const t = grp.units[k];
        if (tryAct(g, grp, 's', { type: 'killReward', unit: k, bonus: t.hp < t.hpMax * 0.7 ? 'heal' : 'none' }, { type: 'killReward', unit: k, bonus: 'none' })) return { gid: grp.id, type: 'killReward' };
      }
      if (ph === 'action' && !g.wait && grp.ap > 0 && !grp.engaged && !grp.submitted) { const z = botActionAbility(g, grp, true); if (z && tryAct(g, grp, z.unit, Object.assign({ type: 'useAbility', free: true }, z))) return { gid: grp.id, type: 'useAbility' }; const a = botChooseAction(g, grp); if (tryAct(g, grp, 's', { type: 'submit', action: a }, { type: 'submit', action: { kind: 'pass' } })) return { gid: grp.id, type: 'submit' }; }
      if (ph === 'encounter' && grp.encounter && !grp.encounter.decided) {
        const others = grp.encounter.others.filter(id => !G(g, id).engaged || rngNext(g) < 0.3);
        const go = others.length && hpPct(grp) >= nerve(g, 0.4) && rngNext(g) < 0.75;
        if (tryAct(g, grp, 's', { type: 'declare', targets: go ? [pickR(g, others)] : [] })) return { gid: grp.id, type: 'declare' };
      }
      if (ph === 'answer' && g.decls.some(x => x.to === grp.id && x.status === 'await')) {
        const f = canFlee(g, grp);
        const a = (hpPct(grp) < nerve(g, 0.35) && f.ok) ? { type: 'answer', choice: 'flee', to: pickR(g, f.dests) } : { type: 'answer', choice: 'fight' };
        if (tryAct(g, grp, 's', a, { type: 'answer', choice: 'fight' })) return { gid: grp.id, type: 'answer' };
      }
      if (ph === 'answer' && (g.pursuits || []).some(p => p.from === grp.id && p.status !== 'done')) { if (tryAct(g, grp, 's', { type: 'pursue', skip: true })) return { gid: grp.id, type: 'pursue' }; }
      if (ph === 'preparation' && !grp.ready) { const z = botPrep(g, grp); if (z) return z; if (tryAct(g, grp, 's', { type: 'ready' })) return { gid: grp.id, type: 'ready' }; }
    }
    if (ph === 'battle') {
      for (const b of g.battles) {
        if (b.over) {
          for (const id in b.post) {
            const grp = G(g, id); const p = b.post[id]; if (!groupBot(grp) || askOf(g, id)) continue;
            if (p.retreat === null) { if (tryAct(g, grp, 's', { type: 'retreat', to: '' })) return { gid: id, type: 'post', battle: b.id }; continue; }
            if (p.replaced === null) {
              const s = grp.units.s; const old = swapOlds(g, s).sort((x, y) => (x.hr ? 1 : 0) - (y.hr ? 1 : 0))[0];
              const pick = p.offer.find(pid => { const o = offerItem(g, pid); return o && o.location; }) || p.offer.find(pid => { const o = g.pool.find(x => x.pid === pid); return o && o.hr; });
              if (tryAct(g, grp, 's', pick && old && !old.hr ? { type: 'replace', pick, replace: old.id } : { type: 'replace', pick: null }, { type: 'replace', pick: null })) return { gid: id, type: 'post', battle: b.id };
            }
          }
          continue;
        }
        if (!b.started || asking(g, b)) continue;
        if (b.chain?.window) {
          const gid = b.chain.window.priorityGroup, owner = G(g, gid);
          if (owner && (owner.bot === true || groupBot(owner)) && tryAct(g, owner, 's', { type: 'chainPass' })) {
            return { gid, type: 'chainPass', battle: b.id };
          }
          continue;
        }
        const p = b.pending;
        if (p && p.type === 'respond') {
          const r = botResponse(g, b, p); if (!r) continue;
          const grp = groupOfRef(g, p.queue[p.idx]);
          if (tryAct(g, grp, r.role, r.a, { type: 'respond', take: true })) return { gid: grp.id, type: 'respond', battle: b.id };
          continue;
        }
        if (p && p.type === 'death') {
          const grp = groupOfRef(g, p.unit); if (!isBot(grp, 'u') && !grp.units.u.dead) continue;
          if (!isBot(grp, 'u') && !isBot(grp, p.unit.split(':')[1])) continue;
          const us = grp.units.u; const canKey = !us.dead && us.keys > 0 && keyCan(g, grp, 1);
          if (tryAct(g, grp, 'u', { type: 'death', useKey: canKey }, { type: 'death', useKey: false })) return { gid: grp.id, type: 'death', battle: b.id };
          continue;
        }
        if (p) continue;
        const grp = curGroup(g, b);
        if (!grp) continue;
        b.botDone = b.botDone || {};
        const doneKey = grp.id + '@' + b.round;
        // 只有幻身是AI（玩家操作篡者）：回合一开始AI幻身先出牌，之后交给玩家
        const attackerK = isBot(grp, 's') && !grp.units.s.dead ? 's' : (isBot(grp, 'u') && !grp.units.u.dead && grp.units.s.dead ? 'u' : null);
        if (!attackerK || (b.botDone[doneKey] && !groupBot(grp))) continue;
        const u = grp.units[attackerK];
        const foes = b.groups.filter(id => id !== grp.id && G(g, id).alive).flatMap(id => ['s', 'u'].map(k => G(g, id).units[k]).filter(x => !x.dead));
        const cards = u.hand.filter(id => g.cards[id].kind !== 'loc' && !cardUseBlocked(g, u, g.cards[id]));
        const lure = pairOf(g, b, u.ref) || lures(g, grp, b)[0], lowFoe = lure ? U(g, lure) : foes.slice().sort((x, y) => (x.role === 'servant' ? 0 : 1) - (y.role === 'servant' ? 0 : 1) || x.hp - y.hp)[0];
        if (lowFoe && botUseAbility(g, grp, b, lowFoe)) return { gid: grp.id, type: 'ability', battle: b.id };
        const reserve = lowFoe && lowFoe.hp <= u.dmg * 2 ? 0 : 1;
        if (b.actionsLeft > 0 && foes.length && cards.length > reserve && (mpAll(g, u) >= 1 || (flag(u, 'hpPay') && u.hp > 14)) && g.round > grp.noCardsUntil) {
          const card = pickR(g, cards);
          const ok = tryAct(g, grp, attackerK, { type: 'attack', unit: attackerK, card, declared: pickR(g, ['r', 'g', 'b']), targets: [lowFoe.ref], bonus: 0, hpPay: mpAll(g, u) < 1, ammo: plainAtk(g.cards[card]) && anyAmmo(u, '燧发枪子弹') ? ['燧发枪子弹'] : undefined });
          if (ok) return { gid: grp.id, type: 'attack', battle: b.id };
        }
        if (groupBot(grp)) { if (tryAct(g, grp, 's', { type: 'endTurn' })) return { gid: grp.id, type: 'endTurn', battle: b.id }; }
        b.botDone[doneKey] = true;
        continue;
      }
    }
    return null;
  }
  /** 单人模式：这次AI的动作是否和玩家所在的战斗有关（决定动画节奏） */
  function botTouches(g, res, gid) {
    if (!res) return false;
    if (res.gid === gid) return true;
    if (res.battle) { const b = g.battles.find(x => x.id === res.battle); return !!(b && b.groups.includes(gid)); }
    if (res.strike) { const s = (g.strikes || []).find(x => x.id === res.strike); return !s || s.groups.includes(gid); }
    return false;
  }

  // ---------- 入口 ----------
  function snapshot(g) {
    const s = clone({ ...g, history: [] });
    if (!g.headless) { g.history.push(s); if (g.history.length > 30) g.history.shift(); }
    return s;
  }
  // 保留调用方持有的组、角色和战斗对象，失败的操作也不挤掉旧的撤销记录。
  function restoreState(dst, src) {
    for (const key of Object.keys(dst)) if (!Object.hasOwn(src, key)) delete dst[key];
    if (Array.isArray(dst)) dst.length = src.length;
    for (const [k, v] of Object.entries(src)) {
      if (dst[k] === v) continue;
      if (v && typeof v === 'object' && dst[k] && typeof dst[k] === 'object' && Array.isArray(v) === Array.isArray(dst[k])) restoreState(dst[k], v);
      else dst[k] = v;
    }
  }

  // 最后没提交的组阵亡（或不再需要行动）时，没有人会再点提交：每次操作收尾时补查一次，免得行动点停住
  function settleStep(g, alive0) {
    if (g.phase !== 'action' || RESOLVING || g.wait || awaitingGM(g) || (g.asks || []).length || g.fieldQueue?.length) return false;
    if (fieldStrikes(g).some(s => s.pending || s.chain?.frames.length)) return false;
    const acting = actingGroups(g);
    if (acting.length) { if (!acting.every(x => x.submitted)) return false; resolveStep(g); return true; }
    if (aliveGroups(g).length >= alive0) return false; // 没人阵亡：GM 正在改行动点之类，不替他推进
    nextStepOrPhase(g); return true;
  }

  function act(g, who, a) {
    ERASED = g.cards; CUR_G = g;
    const alive0 = aliveGroups(g).length;
    if (who.gm) {
      refreshScaledStatusSkills(g); const r = gmAct(g, a);
      const sync = () => { if (SC) { flushLeaves(g); curseSync(g); rmSync(g); askFlow(g); pumpAll(g); offSync(g); } };
      sync(); if (a.type !== 'undo') while (settleStep(g, alive0)) sync();
      return r;
    }
    if (awaitingGM(g) && a.type !== 'note') throw new Error('等待 GM 完成当前结算');
    const grp = G(g, who.group);
    if (!grp) throw new Error('没有这个组');
    if (!grp.alive && !['note'].includes(a.type)) throw new Error('你们已经退场了');
    const role = who.role;
    // 同组队友可以互相操作（看得到对方手牌，也可以替对方出牌）；没写操作哪个角色时默认是自己
    if ((role === 's' || role === 'u') && a.type === 'respond' && !a.take && !a.style && !a.unit) a = Object.assign({}, a, { unit: role });
    if (a.type !== 'choose' && a.type !== 'note') {
      const mine = askOf(g, grp.id); if (mine) throw new Error(`先完成【${mine.name}】的选择`);
      if ([...g.battles, ...fieldStrikes(g)].some(b => !b.over && b.groups.includes(grp.id) && asking(g, b))) throw new Error('等对方做完选择');
    }
    const history = g.history.slice(), before = snapshot(g);
    try {
      refreshScaledStatusSkills(g);
      const by = who.bot ? null : who.by || grp.id;
      if (by) tallyAct(g, grp, by, a);
      playerAct(g, grp, a, by);
      const sync = () => { if (SC) { flushLeaves(g); curseSync(g); rmSync(g); askFlow(g); pumpAll(g); offSync(g); fireAll(g, 'tick'); stSync(g); } };
      sync(); while (settleStep(g, alive0)) sync();
    } catch (e) {
      g.history = before.history = history;
      restoreState(g, before);
      ERASED = g.cards;
      throw e;
    }
    g.updatedAt = Date.now();
    return g;
  }

  // ---------- 操作计数（个人风格用，见 style.js） ----------
  // g.tally[谁按的][场合][哪一类] = 次数。场合：m 地图上的选择，s / u 从者、御主在战斗里的选择。没有别的选项时不算
  function tally(g, by, part, k) { const x = ((g.tally ||= {})[by] ||= {}), y = (x[part] ||= {}); y[k] = (y[k] || 0) + 1; }
  const STEP_TALLY = { scout: 'scout', move: 'move', build: 'base', destroy: 'base', ability: 'power', absorb: 'soak', akasha: 'key', pass: 'rest' };
  function tallyAct(g, grp, by, a) {
    const fight = liveBattle(g, grp) && g.phase === 'battle', k = a.unit === 'u' ? 'u' : 's';
    switch (a.type) {
      case 'declare': return tally(g, by, 'm', (a.targets || []).some(t => (grp.encounter?.others || []).includes(t)) ? 'war' : 'calm');
      case 'answer': if (a.choice === 'flee') tally(g, by, 'm', 'flee'); else if (canFlee(g, grp).ok) tally(g, by, 'm', 'stand'); return;
      case 'pursue': if (a.to) tally(g, by, 'm', 'chase'); return;
      case 'retreat': if (a.to) tally(g, by, 'm', 'leave'); return;
      case 'trueName': { const x = ((g.tally ||= {})[by] ||= {}); if (x.named !== g.round) { x.named = g.round; tally(g, by, 'm', 'guess'); } return; } // 猜错能一直猜，每回合只算一次
      case 'attack': return tally(g, by, a.source === 'style' ? 'u' : k, a.source === 'ability' || g.cards[a.card]?.kind === 'ability' ? 'cast' : 'atk');
      case 'respond': {
        const p = holderFor(g, grp, 'respond')?.pending, t = p && p.queue[p.idx]; if (!t) return;
        if (!a.take) tally(g, by, a.style || a.counter ? 'u' : k, 'resp'); else if (canAnswer(g, p, U(g, t))) tally(g, by, t.split(':')[1], 'take');
        return;
      }
      case 'useAbility': return fight ? tally(g, by, k, 'cast') : tally(g, by, 'm', 'power');
      case 'useKey': return tally(g, by, 'u', 'seal');
      case 'chainNegate': return tally(g, by, 's', 'resp');
    }
  }

  function playerAct(g, grp, a, by) {
    const battle = liveBattle(g, grp);
    const w = battle?.chain?.window;
    if (!w && battle?.chain?.frames.length && !['note', 'choose', 'respond', 'death'].includes(a.type)) {
      throw new Error('请先完成连锁中的攻击响应');
    }
    if (w && !['note', 'choose'].includes(a.type)) {
      if (w.priorityGroup !== grp.id) throw new Error('现在不是你们的连锁优先权');
      if (!['chainPass', 'chainNegate', 'useAbility', 'useKey'].includes(a.type)) throw new Error('请先完成连锁响应');
    }
    switch (a.type) {
      case 'setChainMode': return setChainMode(g, a.mode);
      case 'chainPass':
        if (!w) throw new Error('没有开启的连锁窗口');
        return passChain(g, battle, grp.id);
      case 'chainNegate': return negateFrame(battle, a.frameId);
      case 'discardDown': {
        const k = a.unit, need = grp.pendingDiscard[k], ids = a.cards || [];
        if (!need) throw new Error('不需要弃牌');
        const u = grp.units[k], must = (grp.mustDiscard || {})[k] || 0;
        if (ids.length > need || ids.length < Math.min(must, need)) throw new Error(`需要弃 ${need} 张`);
        if (ids.some(id => frozenOn(g, g.cards[id]))) throw new Error('[冻结]的牌不能弃置');
        const cs = ids.map(id => Object.assign({}, g.cards[id])); ids.forEach(id => discardCard(u, id));
        // 一张占几格的牌，弃到不超过就行，不用凑够张数；剩下的都弃不了（或不占上限）也算完
        if (handOver(g, u) > 0 && u.hand.some(id => !frozenOn(g, g.cards[id]) && cardOccupy(g, id, u) > 0)) throw new Error(ids.length < need ? `需要弃 ${need} 张` : '仍超过手牌上限，请弃置占用手牌上限的牌');
        delete grp.pendingDiscard[k]; if (grp.mustDiscard) delete grp.mustDiscard[k]; afterDump(g, u, ids, cs, null, null);
        log(g, `弃置到手牌上限（${ids.length}张）`, [grp.id]);
        maybeLeavePrep(g);
        return;
      }
      case 'submit': {
        if (g.phase !== 'action') throw new Error('现在不是行动阶段');
        strikeBlock(g, grp);
        if (g.wait) throw new Error('等其他组做完选择');
        if (grp.engaged || grp.ap <= 0) throw new Error('你们这个行动点不能行动');
        const desc = validateAction(g, grp, a.action);
        grp.submitted = Object.assign({}, a.action, { desc, by });
        if (a.action.kind === 'ability') { const u = grp.units[a.action.unit || 's']; const ab = u.abilities.find(x => x.id === a.action.abilityId); grp.submitted.apNeed = apNeed(u, ab, a.action.seg, xOf(g, u, ab, ab.fx && ab.fx.segs[+a.action.seg || 0], a.action), a.action); }
        if (actingGroups(g).every(x => x.submitted)) resolveStep(g);
        return;
      }
      case 'unsubmit': { if (g.phase !== 'action') throw new Error('现在不能撤回'); grp.submitted = null; return; }
      case 'declare': {
        if (g.phase !== 'encounter' || !grp.encounter) throw new Error('现在不能宣战');
        const ts = [...new Set((a.targets || []).filter(t => grp.encounter.others.includes(t)).concat(grp.encounter.forced || []))];
        grp.encounter.targets = ts; grp.encounter.decided = true;
        if (aliveGroups(g).every(x => !x.encounter || x.encounter.decided)) resolveEncounters(g);
        return;
      }
      case 'answer': {
        if (g.phase !== 'answer') throw new Error('现在不需要回应');
        answer(g, grp, a); return;
      }
      case 'choose': choose(g, grp, a); return;
      case 'pursue': pursue(g, grp, a); return;
      case 'ready': {
        if (g.phase !== 'preparation') throw new Error('现在不是备战阶段');
        strikeBlock(g, grp);
        grp.ready = true;
        if (aliveGroups(g).every(x => x.ready)) startBattles(g);
        return;
      }
      case 'attack': if (a.script) throw new Error('不能指定内部攻击脚本'); attack(g, grp, a); return;
      case 'respond': if (a.override) throw new Error('只有GM可以强制响应'); respond(g, grp, a); return;
      case 'death': deathChoice(g, grp, a); return;
      // 篡者主动使用一划秘钥（令咒）：扣一划，写明用途，效果交给GM结算
      case 'useKey': return useKey(g, grp, a);
      case 'killReward': claimKillReward(g, grp, a); return;
      case 'absorbPick': absorbPick(g, grp, a); return;
      case 'endTurn': {
        const b = g.battles.find(x => x.id === grp.battle && !x.over);
        if (!b || g.phase !== 'battle') throw new Error('现在不在战斗中');
        if (curGroup(g, b).id !== grp.id) throw new Error('还没轮到你们');
        log(g, `${grp.name} 结束行动`, b.groups);
        for (const k of ['s', 'u']) { const y = grp.units[k]; if (!y.dead && charmed(y) && (b[k === 'u' && y.ownActions ? 'uLeft' : 'actionsLeft'] || 0) >= 2) { addStatus(g, y, '魅惑', -1); log(g, `${unitLabel(g, y)} 放弃了剩下的全部动作，解除1层[魅惑]`, b.groups); } }
        endTurn(g, b); return;
      }
      case 'useAbility': {
        const u = grp.units[a.unit || 's'];
        if (!u || u.dead) throw new Error('这个角色不能行动');
        const b = g.battles.find(x => x.id === grp.battle && !x.over);
        const inBattle = b && g.phase === 'battle';
        checkCosts(a);
        const ab0 = u.abilities.find(x => x.id === a.abilityId);
        if (!ab0 || isOff(ab0)) throw new Error(ab0 ? `【${ab0.name}】现在失效，不能使用` : '没有这项能力');
        const seg0 = abilitySegment(ab0, a);
        const chaining = inBattle && chainEnabled(g);
        if (chaining && b.chain?.window && !seg0?.free) throw new Error('连锁中只能响应[自由]能力或秘钥');
        if (chaining && seg0?.free) {
          if (b.chain && Chain.hasUsedFree(b.chain, u.ref, ab0.id)) throw new Error('同一时点不能重复使用同一[自由]能力');
          a = { ...a, free: true };
        }
        let cost = +a.actions || 0;
        const pool = u.role === 'usurper' && u.ownActions ? 'uLeft' : 'actionsLeft';
        { const ab = u.abilities.find(x => x.id === a.abilityId), d = ab && scriptOf(ab), s = ab && ab.fx && ab.fx.segs[+a.seg || 0]; if (d && d.actCut && s && s.cost) cost = a.actions = Math.max(0, (s.cost.act || 0) - d.actCut((a.cards || []).map(id => (g.cards[id] || {}).color))); else { const ab = u.abilities.find(x => x.id === a.abilityId), s = ab && ab.fx && ab.fx.segs[+a.seg || 0];
          if (inBattle && s && s.cost) { const sc1 = costLv(s.cost, a), n = costAt(sc1, xOf(g, u, ab, s, a, b)).act || 0; if (n && flag(u, 'noActCost') && !hasX(sc1)) cost = a.actions = Math.max(0, cost - n); else if (n && (sc1.x && sc1.x.act ? cost !== n : cost < n)) throw new Error(`【${ab.name}】要消耗${n}个动作`); } } }
        { const ab = u.abilities.find(x => x.id === a.abilityId), d = ab && scriptOf(ab); if (inBattle && d && d.actAuto) cost = a.actions = typeof d.act === 'function' ? d.act(scriptCtx(g, u, ab, 'act', b, { o: a })) : d.act; }
        if (inBattle && b.preN && curGroup(g, b).id === grp.id) { const ab = u.abilities.find(x => x.id === a.abilityId), s = ab && ab.fx && ab.fx.segs[+a.seg || 0]; if ((s && s.free) || cost > 1) throw new Error('抢先行动时，只能普通攻击一次，或使用一项没有[自由]和额外动作消耗的技能/宝具'); cost = a.actions = 1; }
        if (inBattle && cost < 1 && flag(u, 'act1')) cost = a.actions = 1; // act1：使用技能、宝具至少消耗1动作
        if (inBattle && !seg0?.free && curGroup(g, b).id !== grp.id) throw new Error('还没轮到你们（只有[自由]能力可以在对手行动时使用）');
        if (inBattle && (cost || !(seg0?.free || seg0?.swift))) { if ((b[pool] || 0) < cost) throw new Error('动作不够'); if (charmed(u) && !stNull(g, u)) throw new Error('[魅惑]：行动时只能进行普通攻击'); }
        if (a.free && purple(g)) throw new Error('本阶段所有角色不能使用[自由]能力');
        if (a.free && banned(g, grp, 'free')) throw new Error('这次攻击结算期间不能使用[自由]能力');
        if (g.phase === 'action' && g.wait) throw new Error('等其他组做完选择');
        if (g.phase === 'action' && a.free && scriptOf(u.abilities.find(x => x.id === a.abilityId)) && !((u.abilities.find(x => x.id === a.abilityId).fx.segs[+a.seg || 0] || {}).free)) throw new Error('这项能力要用行动点，不是[自由]能力');
        if (g.phase === 'action' && !a.free) throw new Error('行动阶段使用主动能力要消耗行动点：请在“行动点”里选择「使用能力」；不消耗行动点的[自由]能力请勾选“自由”');
        // 能力自带的攻击：先检查能不能打，再付消耗
        const attackEffect = seg0?.parts.flatMap(p => p.fx).find(e => e.k === 'attack');
        const seriesKind = attackEffect?.series;
        if (seriesKind) {
          if (!inBattle || b.pending || curGroup(g, b)?.id !== grp.id) throw new Error('连续攻击只能在自己的战斗行动中发动');
          if (cost !== 1) throw new Error('发动连续攻击需要1个动作');
          if (!a.attack) throw new Error('请选择连续攻击的目标');
          const targets = b.groups.filter(id => id !== grp.id).flatMap(id => {
            const enemy = G(g, id);
            return enemy?.alive && enemy.loc === grp.loc ? Object.values(enemy.units).filter(t => !t.dead).map(t => t.ref) : [];
          });
          const chosen = seriesKind === 'curtain' ? targets : [...new Set(a.attack.targets || [])];
          if (!chosen.length || !chosen.every(ref => targets.includes(ref)) || (seriesKind === 'nightmare' && chosen.length !== 1)) throw new Error('请选择合法的同地点攻击目标');
          const shots = seriesKind === 'curtain' ? a.attack.shots : 3;
          if (seriesKind === 'curtain' && (!Number.isInteger(shots) || shots < 1 || shots > 3 || shots > (u.ammo?.['帷幕弹'] || 0) + (u.ammo?.['通用子弹'] || 0))) throw new Error('请选择1至3枚已有的帷幕弹');
          if (seriesKind === 'nightmare') {
            const cards = [...new Set(a.cards || [])];
            const style = a.stylePay;
            const mate = grp.units.u;
            const styleCount = style ? +style.n : 0;
            const validStyle = !style || (u.role === 'servant' && !mate.dead && !mate.styleUsed && Number.isInteger(styleCount) && styleCount >= 1 && styleCount <= (mate.styleOne ? 1 : 2)
              && (mate.style === 'b' || (mate.style === 'rainbow' && style.colors?.length === styleCount && style.colors.every(c => c === 'b'))));
            if (+a.mp !== 3 || !validStyle || cards.length !== (a.cards || []).length || cards.length + styleCount !== 3 || cards.some(id => !g.cards[id] || noUse(g.cards[id]) || shieldOn(g, g.cards[id]) || frozenOn(g, g.cards[id]) || !grp.units.s.hand.includes(id) && !grp.units.u.hand.includes(id) || !colHas(g.cards[id].color, 'b'))) throw new Error('神圣梦魇需要3MP和3张蓝色牌');
          }
          if (seriesKind === 'curtain' && (a.mp || a.extraMp || a.hp || a.keys || a.cards?.length || a.stylePay)) throw new Error('连射只消耗动作和帷幕弹');
          const data = useAbilityCore(g, grp, u, a.abilityId, a, chaining);
          b[pool] -= cost; acted(g, grp, u, b, cost);
          if (seriesKind === 'curtain') for (let i = 0; i < shots; i++) spendAmmo(g, u, '帷幕弹');
          const series = { kind: seriesKind, unit: u.ref, ability: ab0.id, targets: chosen, total: shots, done: 0, missBonus: 0 };
          if (chaining) return declareAbility(g, b, grp, u, ab0, seg0, { ...data, series });
          b.abilitySeries = series;
          nextSeriesAttack(g, b);
          return;
        }
        const atkE = a.attack && attackEffect;
        if (atkE) {
          if (inBattle) {
            if (b.pending) throw new Error('上一次攻击还没结算完');
            if (!(chaining && seg0.free) && curGroup(g, b).id !== grp.id) throw new Error('还没轮到你们');
            if (chaining) {
              if (atkE.color === 'rainbow' && a.attack.declared && !['r', 'g', 'b'].includes(a.attack.declared)) throw new Error('万色攻击只能宣言红、绿或蓝');
              if (!Array.isArray(a.attack.targets)) throw new Error('要选择攻击目标');
              for (const ref of a.attack.targets) {
                const t = U(g, ref), other = t && grpOfUnit(g, t);
                if (!other?.alive || t.dead || other === grp || !b.groups.includes(other.id)) throw new Error('请选择这场战斗里的一名对手');
                if (!atkE.aoe || !a.attack.targets.includes(other.units.s.ref)) checkMaster(g, u, t, scriptOf(ab0));
              }
            }
          } else {
            if (['lobby', 'over'].includes(g.phase)) throw new Error('现在不能攻击');
            if (fieldStrikes(g).some(s => s.srcGroup === grp.id)) throw new Error('你们上一次攻击还没结算完');
            if (a.attack.loc && !aliveGroups(g).some(o => o.id !== grp.id && o.loc === a.attack.loc)) throw new Error(`${a.attack.loc} 没有其他组的角色`);
          }
          if (!(a.attack.targets || []).length && !(a.attack.loc && !inBattle)) throw new Error('要选择攻击目标'); if ((a.attack.targets || []).length) lureCheck(g, grp, a.attack.targets, inBattle ? b : null);
          if (seg0.charge && (ab0.charge || 0) < chNeed(ab0, seg0)) throw new Error(`充能不足（${ab0.charge || 0}/${seg0.charge.need}）`);
        } else if (seg0 && seg0.charge && (ab0.charge || 0) < chNeed(ab0, seg0)) throw new Error(`充能不足（${ab0.charge || 0}/${seg0.charge.need}）`);
        const data = useAbilityCore(g, grp, u, a.abilityId, a, chaining);
        if (inBattle && cost) { b[pool] -= cost; acted(g, grp, u, b, cost); }
        if (chaining) return declareAbility(g, b, grp, u, ab0, seg0, { ...data, atkE, pool });
        if (atkE) {
          if (inBattle) b[pool] += 1; // attack() 自己会扣 1 个动作；能力的动作消耗已在上面扣过
          abilityAttack(g, grp, u, ab0, atkE, a);
        }
        return;
      }
      case 'trigger': {
        const u = grp.units[a.unit || 's'];
        if (!u || u.dead) throw new Error('这个角色不能行动');
        triggerPassive(g, grp, u, a, a);
        return;
      }
      case 'retreat': case 'replace': {
        const b = g.battles.find(x => x.over && x.post[grp.id] && (a.type === 'retreat' ? x.post[grp.id].retreat === null : x.post[grp.id].replaced === null));
        if (!b) throw new Error('现在不需要这个操作');
        const p = b.post[grp.id];
        if (a.type === 'retreat') {
        if (a.to) fx(g, { type: 'move', group: grp.id, from: grp.loc, to: a.to }, [grp.id]);
          if (a.to) {
            if (noLeave(g, grp)) throw new Error('能力写明战斗阶段你们不能离开当前地点'); if (fearStop(g, grp)) throw new Error(FEAR(g, grp));
            if (!adjMoves(g, grp.loc, grp).some(m => m.to === a.to) && !chainMoves(g, grp.loc, grp).includes(a.to)) throw new Error('战术撤离只能去相邻地点');
            { const shy = gflag(grp, 'hide'); if (shy) log(g, `${grp.name} 战术撤离了`, b.groups.filter(id => id !== grp.id)); log(g, `${grp.name} 战术撤离，往 ${a.to} 方向`, shy ? [grp.id] : b.groups); }
            { const l0 = grp.loc; if (!gflag(grp, 'hide')) trail(g, b.groups, grp, l0, a.to, '撤离'); grp.loc = a.to; akashaSync(g); noteMove(g, grp, l0, 'retreat'); }
          }
          p.retreat = a.to || ''; if (!a.to) log(g, `${grp.name} 留在 ${grp.loc}，没有撤离`, b.groups);
        } else {
          if (a.pick != null) {
            const opt = p.offer.includes(a.pick) ? offerItem(g, a.pick) : null;
            if (!opt) throw new Error('只能从抽到的选项里选');
            doReplace(g, grp, opt, a.replace, false);
          }
          releaseOffer(g, grp, p.offer);
          p.replaced = a.pick != null ? a.pick : 'skip'; if (a.pick == null) fireGrp(g, grp, 'noReplace', {});
        }
        checkBattlePhaseOver(g);
        return;
      }
      case 'prizeReplace': { // 战斗外击杀后的大奖额外替换（不消耗替换次数）
        const z = grp.prizeOffer; if (!z) throw new Error('现在没有大奖替换机会');
        if (a.pick != null) {
          const opt = z.offer.includes(a.pick) ? offerItem(g, a.pick) : null;
          if (!opt || !opt.location) throw new Error('这项大奖已经不在了');
          doReplace(g, grp, opt, a.replace, true);
        } else log(g, '放弃了大奖替换', [grp.id]);
        grp.prizeOffer = null;
        return;
      }
      case 'self': { // 玩家自己调整资源（会记日志，GM可见）
        const u = grp.units[a.unit];
        const f = a.field;
        if (!['mp', 'extraMp', 'ac', 'dr', 'status'].includes(f) && !f.startsWith('charge:') && !f.startsWith('st:')) throw new Error('这一项只能由GM修改');
        if (f.startsWith('st:')) { const name = f.slice(3).slice(0, 20); const got = addStatus(g, u, name, +a.delta || 0, grp.id); log(g, `${unitLabel(g, u)} [${name}] ${got >= 0 ? '+' : ''}${got}（${stText(u) || '无状态'}）`, [grp.id]); log(g, `${unitLabel(g, u)} 自行调整状态 [${name}] ${got}`, 'gm'); return; }
        if (f.startsWith('charge:')) {
          const ab = u.abilities.find(x => x.id === f.slice(7)); const d = +a.delta || 0;
          // 加充能走引擎的充能效果（充满时自动换形态牌、提示可用）
          if (d > 0) { const done = runFx(g, grp, u, ab, [{ k: 'charge', n: d }], {}); log(g, done.join('，'), [grp.id]); return; }
          ab.charge = Math.max(0, (ab.charge || 0) + d); log(g, `【${ab.name}】充能 ${ab.charge}`, [grp.id]); return;
        }
        if (f === 'status') { u.status = String(a.value || '').slice(0, 200); return; }
        u[f] = Math.max(0, u[f] + (+a.delta || 0));
        log(g, `${unitLabel(g, u)} ${{ mp: 'MP', extraMp: '额外MP', ac: 'AC', dr: '减伤' }[f]} ${a.delta > 0 ? '+' : ''}${a.delta} → ${u[f]}`, [grp.id]);
        log(g, `${unitLabel(g, u)} 自行调整 ${f} ${a.delta > 0 ? '+' : ''}${a.delta}`, 'gm');
        return;
      }
      case 'draw': { const u = grp.units[a.unit]; const n = draw(g, u, +a.n || 1); if (n) fx(g, { type: 'draw', unit: u.ref, cards: u.hand.slice(-n) }, [grp.id]); log(g, `${unitLabel(g, u)} 摸了${n}张（能力效果）`, [grp.id]); log(g, `${unitLabel(g, u)} 摸了${n}张`, 'gm'); return; }
      case 'discard': { const u = grp.units[a.unit]; discardCard(u, a.card); log(g, `${unitLabel(g, u)} 弃置 ${g.cards[a.card].name}`, [grp.id]); log(g, `${unitLabel(g, u)} 弃置 ${g.cards[a.card].name}`, 'gm'); return; }
      case 'setUsurper': {
        if (g.phase !== 'lobby') throw new Error('开局后不能再换篡者卡');
        setUsurper(g, grp, a.usurper); return;
      }
      case 'note': { log(g, `${grp.name}：${String(a.text || '').slice(0, 300)}`, 'gm'); log(g, `你给GM留言：${String(a.text || '').slice(0, 300)}`, [grp.id]); return; }
      // 真名看破：猜错可以再猜；猜中后锁定，可以一直看到对方幻身的属性等级和色卡分布
      case 'trueName': {
        const o = G(g, a.target);
        if (!o || o.id === grp.id) throw new Error('选一个其他组');
        grp.tn = grp.tn || {};
        if (grp.tn[o.id] && grp.tn[o.id].ok) throw new Error('这一组已经看破了');
        if (gflag(grp, 'noNote')) throw new Error('能力写明你们不能使用真名系统的记录功能');
        const guess = String(a.name || '').trim().slice(0, 40);
        if (!guess) throw new Error('先输入真名');
        if (gflag(o, 'noTrue')) { log(g, `${o.name} 不受真名系统影响，真名看破无效`, [grp.id]); return; }
        const real = o.units.s.name;
        const base = tnKey(stripParens(real));
        const ok = !!real && real !== '幻身' && (tnKey(guess) === tnKey(real) ||
          (!!base && tnKey(stripParens(guess)) === base));
        const prev = grp.tn[o.id];
        grp.tn[o.id] = ok ? { name: guess, ok: true, r: g.round } : { ok: false, wrong: ((prev && prev.wrong) || []).concat(guess).slice(-10) };
        log(g, ok ? `真名看破成功：${o.name} 的幻身是「${real}」` : `真名看破失败：${o.name} 不是「${guess}」`, [grp.id]);
        log(g, `${grp.name} 对 ${o.name} 进行真名看破：「${guess}」${ok ? '（正确）' : '（错误）'}`, 'gm');
        fx(g, { type: 'trueName', group: grp.id, target: o.id, ok }, [grp.id]);
        // 不带对方地点：猜错也会发事件，带上就等于免费侦查
        emitEvent(g, 'TRUE_NAME', { group: grp.id, target: o.id, targetUnit: o.id + ':s',
          targetName: o.name, ok, real: ok ? real : undefined, guess }, [grp.id]);
        if (ok) fireGrpIn(g, o, 'named', liveBattle(g, o), { by: grp }); // 真名被猜中
        return;
      }
      default: throw new Error('未知操作 ' + a.type);
    }
  }

  function gmAct(g, a) {
    ERASED = g.cards; CUR_G = g;
    if (awaitingGM(g) && (['start','advance','strikeHit','strikeCancel','endBattle','cancelPending','forceHit','forceMiss'].includes(a.type))) throw new Error('请先确认当前 GM 待办已结算');
    if ((g.asks || []).length && ['advance', 'strikeHit', 'strikeCancel', 'endBattle', 'cancelPending', 'forceHit', 'forceMiss'].includes(a.type)) throw new Error('还有玩家没选完，可以先替他们选');
    if (a.type === 'undo') {
      const prev = g.history.pop(); if (!prev) throw new Error('没有可以撤销的操作');
      const hist = g.history;
      const eventSeq = g.eventSeq || 0;
      Object.keys(g).forEach(k => delete g[k]); Object.assign(g, prev, { history: hist });
      g.eventSeq = eventSeq; // 撤销后不能复用已下发的序号
      log(g, 'GM撤销了上一步', 'gm');
      return g;
    }
    if (!g.headless) snapshot(g);
    try { gmCore(g, a); } catch (e) { if (!g.headless) g.history.pop(); throw e; }
    g.updatedAt = Date.now();
    return g;
  }
  function gmCore(g, a) {
    switch (a.type) {
      case 'setChainMode': return setChainMode(g, a.mode);
      case 'chainNegate': return negateFrame(g.battles.find(b => b.chain?.frames.some(f => f.id === a.frameId)), a.frameId);
      case 'respond': return respond(g, G(g, a.group), a);
      case 'settleGM': settleGM(g, a.id); return;
      case 'start': start(g); return;
      case 'setUsurper': { if (g.phase !== 'lobby') throw new Error('开局后不能再换篡者卡'); setUsurper(g, G(g, a.group), a.usurper); return; }
      case 'setStart': {
        if (g.phase !== 'lobby') throw new Error('开局后用「移动」');
        const grp = G(g, a.group); grp.loc = a.loc; grp.start = a.loc;
        // 起始地点额外一张地点牌要跟着换
        const u = grp.units.u; const extra = u.deck.filter(id => g.cards[id].kind === 'loc');
        const seen = {}; extra.forEach(id => { const l = g.cards[id].loc; if (seen[l]) g.cards[id].loc = g.cards[id].name = a.loc; seen[l] = 1; });
        return;
      }
      case 'setMap': { if (g.phase !== 'lobby') throw new Error('开局后不能换地图'); if (!MAPS[a.mapId]) throw new Error('没有这张地图'); g.mapId = a.mapId; fitMap(g); return; }
      case 'spirit': {
        const loc = a.loc;
        const valid = mapOf(g).nodes.some(n => n.id === loc) || (g.xn || []).some(n => n.id === loc);
        if (!valid) throw new Error('没有这个地点');
        g.spirits = g.spirits || {};
        const cur = g.spirits[loc] || 0;
        const next = a.count != null ? Math.max(0, Math.floor(+a.count)) : Math.max(0, cur + Math.floor(a.delta != null ? +a.delta : 1));
        if (next > 0) g.spirits[loc] = next; else delete g.spirits[loc];
        trimSpirits(g, loc);
        log(g, `GM调整了 ${loc} 的残灵（现有 ${next}）`, 'all');
        return;
      }
      case 'strikeHit': { // GM：目标迟迟不响应，判定命中当前目标
        const s = (g.strikes || []).find(x => x.id === a.strike);
        if (!s || !s.pending || s.pending.type !== 'respond') throw new Error('这次攻击不在等响应');
        hitCurrent(g, s, '未响应（GM判定命中）'); return;
      }
      case 'strikeCancel': {
        const s = (g.strikes || []).find(x => x.id === a.strike); if (!s) throw new Error('没有这次攻击');
        g.strikes = g.strikes.filter(x => x !== s); log(g, 'GM取消了一次战斗外攻击', s.groups); return;
      }
      case 'chooseFor': { const k = (g.asks || []).find(z => z.id === a.id); if (!k) throw new Error('这个选择已经处理过了'); choose(g, null, { id: a.id, pick: a.pick || askDefault(g, k) }); return; }
      case 'advance': {
        if ((g.strikes || []).some(s => s.pending)) throw new Error('还有战斗外攻击没结算完（等目标响应，或用「强制命中」）');
        if (g.phase === 'prep') { aliveGroups(g).forEach(x => x.pendingDiscard = {}); maybeLeavePrep(g); return; }
        if (g.phase === 'action') { resolveStep(g); return; }
        if (g.phase === 'encounter') { aliveGroups(g).forEach(x => { if (x.encounter) x.encounter.decided = true; }); resolveEncounters(g); return; }
        if (g.phase === 'answer') { g.decls.filter(x => x.status === 'await').forEach(x => answer(g, G(g, x.to), { choice: 'fight' })); (g.pursuits || []).forEach(p => { p.status = 'done'; }); maybeEndAnswer(g); return; }
        if (g.phase === 'preparation') { aliveGroups(g).forEach(x => { x.ready = true; }); startBattles(g); return; }
        if (g.phase === 'battle') {
          for (const b of g.battles.filter(x => !x.over)) finishBattle(g, b, 'GM结束');
          for (const b of g.battles) for (const id in b.post) { const p = b.post[id]; if (p.retreat === null) p.retreat = ''; if (p.replaced === null) { releaseOffer(g, G(g, id), p.offer); p.replaced = 'skip'; fireGrp(g, G(g, id), 'noReplace', {}); } }
          checkBattlePhaseOver(g); return;
        }
        if (g.phase === 'end') { log(g, `第${g.round}回合结束`); roundStart(g); return; }
        throw new Error('现在没有可以推进的');
      }
      case 'edit': {
        const u = U(g, a.unit); if (!u) throw new Error('没有这个角色');
        const f = a.field;
        if (['hp', 'hpMax', 'mp', 'mpMax', 'extraMp', 'ac', 'dr', 'dmg', 'actions', 'handLimit', 'keys'].includes(f)) u[f] = +a.value;
        else if (f === 'status' || f === 'name' || f === 'style') u[f] = String(a.value);
        else if (f === 'dead') { u.dead = !!a.value; }
        else if (f.startsWith('cd:')) { const ab = u.abilities.find(x => x.id === f.slice(3)); ab.cdLeft = Math.max(0, +a.value); }
        else if (f.startsWith('acu:')) { const ab = u.abilities.find(x => x.id === f.slice(4)); if (!ab) throw new Error('没有这项能力'); if (+a.value) acuOn(g, u, ab); else delete ab.acu; }
        else if (f.startsWith('off:')) { const ab = u.abilities.find(x => x.id === f.slice(4)); if (!ab) throw new Error('没有这项能力'); offDrop(g, u, ab, e => e.until !== 'aura'); if (+a.value) offOn(g, u, ab, { until: +a.value === 1 ? 'round' : 'game', r: g.round, ab: 'gm' }, null, true); }
        else if (f.startsWith('charge:')) { const ab = u.abilities.find(x => x.id === f.slice(7)); ab.charge = Math.max(0, +a.value); }
        else if (f.startsWith('st:')) { const name = f.slice(3).slice(0, 20); const cur = (u.statuses && u.statuses[name]) ? u.statuses[name].n : 0; addStatus(g, u, name, Math.max(0, +a.value) - cur, a.src || ''); }
        else if (f.startsWith('attr:')) { u.attrs[f.slice(5)] = +a.value; }
        else throw new Error('不能修改 ' + f);
        log(g, `GM修改 ${unitLabel(g, u)} ${f} = ${a.value}`, 'gm');
        return;
      }
      case 'group': {
        const grp = G(g, a.group);
        if (a.field === 'loc') { grp.loc = a.value; akashaSync(g); log(g, `GM把你们移动到了 ${a.value}`, [grp.id]); }
        else if (['ap', 'replacements', 'kills', 'apMax'].includes(a.field)) grp[a.field] = +a.value;
        else if (a.field === 'name') grp.name = String(a.value);
        else if (a.field === 'alive') grp.alive = !!a.value;
        else if (a.field === 'strongholds') grp.strongholds = a.value;
        else throw new Error('不能修改 ' + a.field);
        log(g, `GM修改 ${grp.name} ${a.field} = ${JSON.stringify(a.value)}`, 'gm');
        return;
      }
      case 'draw': { const u = U(g, a.unit); const n = draw(g, u, +a.n || 1); log(g, `GM让 ${unitLabel(g, u)} 摸了${n}张`, 'gm'); log(g, `摸了${n}张`, [u.ref.split(':')[0]]); return; }
      case 'gmCombatEdit': {
        if (a.kind === 'attack') {
          const b = [...g.battles, ...fieldStrikes(g)].find(x => x.id === a.battle && !x.over);
          const p = b?.pending;
          if (!p || p.type !== 'respond' || p.from !== a.from || p.queue[p.idx] !== a.target) throw new Error('当前攻击已经变化，请重新打开');
          if (!['r','g','b','none','black','white','yellow','unknown','rb','rg','gb','r0','g0','b0'].includes(a.color)) throw new Error('攻击颜色无效');
          p.color = a.color;
          p.fromRainbow = false;
          log(g, `GM将当前攻击改为${colorLabel(a.color)}`, b.groups);
        } else {
          const u = U(g, a.unit);
          if (!u) throw new Error('没有这个角色');
          if (a.kind === 'ammo') {
            setAmmo(u, a.ammo, a.count);
            log(g, `GM设置${unitLabel(g, u)}的${a.ammo}为${a.count}`, [u.ref.split(':')[0]]);
          } else if (a.kind === 'card') {
            if (!u.hand.includes(a.card)) throw new Error('这张牌已不在手牌');
            if (!Object.hasOwn(COLOR_NAME, a.color) && !['rb','rg','gb','r0','g0','b0'].includes(a.color)) throw new Error('卡牌颜色无效');
            g.cards[a.card].color = a.color;
            log(g, `GM将${g.cards[a.card].name}染为${colorLabel(a.color)}`, [u.ref.split(':')[0]]);
          } else throw new Error('未知的战斗调整');
        }
        return;
      }
      case 'gmDiscard': { const u = U(g, a.unit); discardCard(u, a.card); log(g, `GM弃置了 ${unitLabel(g, u)} 的 ${g.cards[a.card].name}`, 'gm'); return; }
      case 'damage': {
        const u = U(g, a.unit); const r = applyDamage(g, u, +a.amount || 0, +a.bonus || 0, a.dmgType || 'normal');
        damageEvent(g, u, r);
        log(g, `${unitLabel(g, u)} 受到${DMG_TYPES[a.dmgType || 'normal'].n} ${r.hp}，HP ${u.hp}/${u.hpMax}${a.note ? '（' + a.note + '）' : ''}`, [u.ref.split(':')[0]]);
        log(g, `GM对 ${unitLabel(g, u)} 造成 ${r.hp}`, 'gm');
        if (r.hp > 0) fireScript(g, u, 'drop', liveBattle(g, groupOfRef(g, u.ref)), { n: r.hp, kind: 'dmg' }); // HP减少后
        if (r.hp > 0 && u.hp > 0) fireScript(g, u, 'hurt', liveBattle(g, groupOfRef(g, u.ref)), { t: u, from: null, dmg: r.hp, dtype: a.dmgType || 'normal' });
        if (u.hp <= 0 && a.kill) { const vg = groupOfRef(g, u.ref); killUnit(g, u, g.battles.find(x => x.id === vg.battle && !x.over) || null); }
        return;
      }
      case 'heal': { const u = U(g, a.unit); u.hp = Math.min(u.hpMax, u.hp + (+a.amount || 0)); log(g, `${unitLabel(g, u)} 回复 ${a.amount} HP → ${u.hp}`, [u.ref.split(':')[0]]); return; }
      case 'kill': { const u = U(g, a.unit); const vg = groupOfRef(g, u.ref); killUnit(g, u, g.battles.find(x => x.id === vg.battle && !x.over) || null); return; }
      case 'actions': { const b = g.battles.find(x => x.id === a.battle); b.actionsLeft = +a.value; return; }
      case 'endBattle': { const b = g.battles.find(x => x.id === a.battle); if (b.pending) b.pending = null; finishBattle(g, b, 'GM结束'); return; }
      case 'cancelPending': { const b = g.battles.find(x => x.id === a.battle); b.pending = null; delete b.abilitySeries; log(g, 'GM取消了当前攻击', b.groups); return; }
      case 'forceHit': { const b = g.battles.find(x => x.id === a.battle); if (!b.pending || b.pending.type !== 'respond') throw new Error('没有待响应的攻击'); hitCurrent(g, b, 'GM判定命中'); return; }
      case 'forceMiss': { const b = g.battles.find(x => x.id === a.battle); if (!b.pending || b.pending.type !== 'respond') throw new Error('没有待响应的攻击'); missCurrent(g, b, 'GM判定未命中'); return; }
      case 'akasha': {
        const A = g.akasha; const prev = A.loc;
        if (a.loc && !A.landed && !prev) { akashaLand(g, a.loc); return; } // 第一次降落：走完整流程（秘钥补给）
        A.loc = a.loc || null; A.carrier = null; A.progress = {};
        if (a.loc && a.loc !== prev) fx(g, { type: 'akasha', loc: a.loc });
        log(g, a.loc ? `阿克夏之钥移到了 ${a.loc}` : '阿克夏之钥已移除'); return;
      }
      case 'announce': { log(g, `【GM】${String(a.text || '').slice(0, 500)}`, a.to ? [a.to] : 'all'); return; }
      case 'pool': { (a.items || []).forEach(p => g.pool.push(Object.assign({ pid: 'p' + (g.nextId++) }, p))); return; }
      default: throw new Error('未知GM操作 ' + a.type);
    }
  }

  // ---------- 视图（按组裁剪信息） ----------
  // 真名比对：忽略空格、间隔号、引号、大小写
  function stripParens(s) {
    let prev;
    s = String(s || '');
    do {
      prev = s;
      s = s.replace(/（[^（）]*）|\([^()]*\)/g, '');
    } while (s !== prev);
    return s;
  }
  function tnKey(s) { return String(s || '').toLowerCase().replace(/[\s·・•．.\-_—"'“”‘’「」『』《》（）()\[\]【】]/g, ''); }
  // 真名看破后能看到的：幻身真名、各项属性等级、色卡分布
  function revealOf(g, o) {
    const s = o.units.s; const A = RULES.servantAttrs; const a = s.attrs || {};
    let t = s.tactic;
    if (!t) { // 老存档没有记下分布：数基础牌
      t = { r: 0, g: 0, b: 0 };
      [...s.deck, ...s.hand, ...s.discard].forEach(id => { const c = g.cards[id]; if (c && c.kind === 'base' && t[c.color] != null) t[c.color]++; });
    }
    return { trueName: s.name, cls: s.cls, attrs: A.attrs.map(x => ({ k: x.k, n: x.n, d: x.d, lv: A.levels[a[x.k] || 0] || 'E', v: x.v[a[x.k] || 0] })), tactic: { r: t.r || 0, g: t.g || 0, b: t.b || 0 } };
  }
  function refreshScaledStatusSkills(g) {
    if (!AN || g.scaledStatusVersion === 2) return;
    for (const grp of g.groups) for (const u of Object.values(grp.units)) {
      for (const ab of u.abilities) {
        if (!/[XＸ]\s*为你的伤害基准/.test(ab.body || '') && !['魔弹的帷幕', '神圣梦魇'].includes(ab.name)) continue;
        ab.fx = AN.analyze(ab.name, ab.body, ab.fxExtra || '');
      }
    }
    g.scaledStatusVersion = 2;
  }
  function battleView(b, gid) {
    const v = clone({ ...b, chain: undefined });
    if (b.chain) v.chain = Chain.snapshot(b.chain, gid);
    if (gid != null && v.summary && v.summary.groups) v.summary.groups.forEach(y => { if (y.id !== gid) for (const k of ['s', 'u']) if (y[k]) y[k] = { dead: y[k].dead }; }); // 别组剩多少HP保密
    return v;
  }
  function viewFor(g, gid, role) {
    refreshScaledStatusSkills(g);
    const chainMode = g.chainMode || 'off', eventSeq = g.eventSeq || 0;
    if (gid == null) {
      const v = clone({ ...g, history: [], battles: [], chainMode, eventSeq, events: g.events || [] });
      v.battles = g.battles.map(b => battleView(b, gid));
      v.asks = (g.asks || []).map(k => askView(g, k)); v.canUndo = g.history.length; v.gm = true; v.openChain = openChain(g);
      return v;
    }
    const me = G(g, gid);
    const v = { chainMode, eventSeq, events: filterEvents(g, gid), v: g.v, id: g.id, name: g.name, mapId: g.mapId, xn: g.xn, phase: g.phase, round: g.round, step: g.step, maxSteps: g.maxSteps, me: gid, updatedAt: g.updatedAt, winner: g.winner || null, spirits: clone(g.spirits || {}), spiritOf: clone(g.spiritOf || {}),
      // 阿克夏之钥：所在地点公开；自己的输魔进度只给自己
      akasha: g.akasha.secret && !(G(g, gid) && (G(g, gid).loc === g.akasha.loc || G(g, gid).intel.some(z => z.r === g.round && z.loc === g.akasha.loc))) ? { loc: null, secret: true, carried: false, mine: false, need: 0, progress: 0 } : { loc: g.akasha.loc, carried: !!g.akasha.carrier, mine: g.akasha.carrier === gid, need: g.akasha.loc ? pourNeed(g, G(g, gid)) : 0, progress: (g.akasha.progress || {})[gid] || 0 } };
    v.gmPendingCount = g.gmPending?.length || 0;
    v.asks = (g.asks || []).filter(k => k.unit.split(':')[0] === gid).map(k => clone(askView(g, k)));
    { const mb = g.battles.find(b => b.id === me.battle && !b.over); v.askWait = (g.asks || []).filter(k => k.unit.split(':')[0] !== gid && mb && k.b === mb.id).map(k => ({ who: unitLabel(g, U(g, k.unit)), name: k.name })); if (g.wait && !v.asks.length) v.askHold = true; }
    v.keyDests = keyMoveDests(g, me);
    v.pursuit = clone((g.pursuits || []).find(p => p.from === gid && p.status !== 'done') || null);
    if (v.pursuit && v.pursuit.status === 'await') v.pursueWays = pursueWays(g, me);
    const myBattle = g.battles.find(b => b.id === me.battle) || g.battles.find(b => b.groups.includes(gid) && b.post[gid]);
    const sameBattle = myBattle ? myBattle.groups : [];
    v.role = role || null;
    v.groups = g.groups.map(o => {
      if (o.id === gid) {
        const c = clone(o);
        // 据点：上限、占了几个、能不能据点移动、是不是任意地点牌都能建
        c.sh = { cap: shCap(o), used: shCount(o), back: !gflag(o, 'noShMove'), any: !!gflag(o, 'locBuild'), swap: [...new Set(o.strongholds)].filter(l => shAt(o, l).cap > 0), here: shAt(o, o.loc).out };
        // 同组的幻身和篡者互相看得到手牌（牌堆顺序不给，只给数量）
        if (role === 's' || role === 'u') {
          c.locHand = c.units.u.hand.filter(id => g.cards[id].kind === 'loc');
          // 要弃牌时：w 能选的牌各占几格，pick 弃得最少的一种弃法
          if (g.phase === 'prep') for (const k in o.pendingDiscard) { const d = dumpPlan(g, o.units[k], (o.mustDiscard || {})[k]); (c.drop ||= {})[k] = { over: d.over, must: d.must, pick: d.pick, w: Object.fromEntries(d.ok.map(id => [id, cardOccupy(g, id, o.units[k])])) }; }
          for (const k of ['s', 'u']) { const mu = c.units[k]; mu.deckCount = mu.deck.length; mu.handCount = mu.hand.length; mu.handSize = handSize(g, o.units[k]); mu.handFree = mu.hand.filter(id => !cardOccupy(g, id, o.units[k])).length; mu.discardCount = mu.discard.length; mu.deck = mu.deck.slice().sort();
            mu.abilities.forEach((y, i) => { const ab = o.units[k].abilities[i], d = scriptOf(ab); if (d && d.x && !o.units[k].dead) y.xNow = d.x(scriptCtx(g, o.units[k], ab, 'x', liveBattle(g, o), {}));
              const n = d && !o.units[k].dead ? (typeof d.mpUse === 'function' ? d.mpUse(scriptCtx(g, o.units[k], ab, 'x', liveBattle(g, o), {})) : d.mpUse) || 0 : 0; if (n) y.mpUse = Math.max(0, n - (ab.mpCut || 0) - (flag(o.units[k], 'mpLess') ? 1 : 0)); }); }
        }
        return c;
      }
      const seen = o.loc === me.loc || sameBattle.includes(o.id);
      const pub = { id: o.id, name: o.name, alive: o.alive, here: seen && !gflag(o, 'hide') ? o.loc : null, cls: o.units.s.cls };
      if (me.tn && me.tn[o.id] && me.tn[o.id].ok && !gflag(o, 'noTrue')) pub.reveal = revealOf(g, o);
      if (sameBattle.includes(o.id) || (me.encounter && me.encounter.others.includes(o.id))) {
        pub.units = {};
        for (const k of ['s', 'u']) { const u = o.units[k]; pub.units[k] = { ref: u.ref, role: u.role, name: k === 's' ? (u.cls || '幻身') : '篡者', cls: u.cls, dead: u.dead, status: u.status, statuses: clone(u.statuses || {}) }; } // HP、AC、手牌数对其他组保密
      }
      // 人造物：范型组合是见面信息，见过一次之后一直能看到
      const ou = o.units.u;
      if (ou.arch === '人造物' && (ou.artPick || []).length && !(gflag(o, 'secret') && g.phase !== 'battle') && (pub.units || (me.met && me.met[o.id]))) pub.art = ou.artPick.map(n => RULES.artificial[n - 1]);
      // 揭示的牌：在手里时对见到的组明牌展示
      if (seen || pub.units) {
        const rv = [];
        for (const k of ['s', 'u']) o.units[k].hand.forEach(id => { const c = g.cards[id]; if (revealOn(c)) rv.push({ id, name: c.name, kind: c.kind, color: c.color, owner: k }); });
        if (rv.length) pub.revealed = rv;
      }
      return pub;
    });
    const vis = new Set();
    for (const k of ['s', 'u']) { const u = me.units[k]; [...u.deck, ...u.hand, ...u.discard].forEach(id => vis.add(id)); }
    v.battles = g.battles.filter(b => b.groups.includes(gid)).map(b => battleView(b, gid));
    for (const b of v.battles) for (const [id, post] of Object.entries(b.post || {})) {
      if (id !== gid && post.retreat && gflag(G(g, id), 'hide')) delete post.retreat;
    }
    v.strikes = (g.strikes || []).filter(s => s.groups.includes(gid)).map(s => clone(s)); // 战斗外的攻击（自己发起的或打到自己的）
    v.battles.concat(v.strikes).forEach(b => [b.pending, b.held].forEach(p => { const k = p && p.mask; if (!k) return; delete p.mask; if (p.srcGroup === gid) { p.maskOwn = k.base === '？' ? '对方看不到伤害' : `对方看到的伤害是${k.base}`; return; } p.base = k.base; p.bonus = k.bonus || 0; p.rawBonus = p.bonus; delete p.sc; })); // mask：对方看到的伤害是假的或看不到
    v.cards = {}; vis.forEach(id => { const y = g.cards[id], st = cardSt(g, y); v.cards[id] = st || y.id !== id ? Object.assign({}, y, { id }, st && { st }) : y; });
    v.decls = g.decls.filter(x => x.to === gid || x.from.includes(gid));
    v.log = g.log.filter(l => l.vis === 'all' || (Array.isArray(l.vis) && l.vis.includes(gid))).slice(-300).map(l => { if (l.pub == null) return l; const { pub, own, ...z } = l; return own.includes(gid) ? z : Object.assign(z, { text: pub }); });
    v.fx = (g.fx || []).filter(e => e.vis === 'all' || (Array.isArray(e.vis) && e.vis.includes(gid))).map(e => { if (e.type !== 'hit' || e.unit.split(':')[0] === gid) return e; const { hp, hpMax, ...z } = e; return z; });
    v.fxSeq = g.fxSeq || 0;
    // 能力替换的两个候选
    v.offers = {};
    g.battles.forEach(b => { const p = b.post[gid]; if (p && p.replaced === null) p.offer.forEach(pid => { const x = offerItem(g, pid); if (x) v.offers[pid] = clone(x); }); });
    if (me.prizeOffer) me.prizeOffer.offer.forEach(pid => { const x = offerItem(g, pid); if (x) v.offers[pid] = clone(x); });
    Object.values(v.offers).forEach(x => { delete x.holder; });
    // 地点大奖奖池公开（不显示被谁拿走）
    v.prizes = (g.prizes || []).map(z => ({ pid: z.pid, name: z.name, location: z.location, type: z.type, body: z.body, taken: !!z.holder }));
    v.openChain = openChain(g); if (cutsOf(g).length) v.cuts = cutsOf(g).slice(); if (g.rev) v.rev = g.rev;
    v.statusDefs = g.statusDefs || {};
    return v;
  }

  /** 从这个地点能走去哪些地点（双向、单向、下坠、锁链）；空数组就是出不去 */
  function waysOut(mapId, loc) {
    const m = MAPS[mapId], out = new Set();
    for (const e of m.edges) {
      if (e.type === 'block') continue;
      if (e.a === loc) out.add(e.b);
      if (e.b === loc && e.type === 'two') out.add(e.a);
    }
    for (const c of m.chains) for (const [a, b] of c.segments) { if (a === loc) out.add(b); if (b === loc) out.add(a); }
    return Array.from(out);
  }
  /** 单人开局的落点：玩家（第一组）落在 loc，不填就随机；其余各组随机散开。随机时不会分到出不去的地点 */
  function placeStarts(g, loc) {
    if (g.phase !== 'lobby') throw new Error('开局后不能再选落点');
    const ids = mapOf(g).nodes.map(n => n.id);
    if (loc && !ids.includes(loc)) throw new Error('这张地图上没有「' + loc + '」');
    const stuck = ids.filter(id => !waysOut(g.mapId, id).length);
    const left = shuffle(g, ids.filter(id => !stuck.includes(id))).concat(stuck).filter(id => id !== loc);
    g.groups.forEach((grp, i) => gmCore(g, { type: 'setStart', group: grp.id, loc: i === 0 && loc ? loc : left.shift() }));
  }

  /** 从轮抓结果生成对局的各组（篡者没提交的用默认值） */
  function groupsFromDraft(draft, usurpers, seed) {
    const tmp = { seed: seed || 12345 };
    const locs = shuffle(tmp, MAPS.chains.nodes.map(n => n.id));
    const groups = [];
    draft.seats.forEach((s, i) => {
      if (!s.kept) return;
      const b = s.build || {};
      const cls = RULES.classes.find(c => c.id === b.cls);
      const abilities = [];
      if (cls) cls.abilities.forEach(a => abilities.push({ name: a.name, body: a.text, type: 'class', opt: a.name === '狂化' ? b.berserkColor : a.name === '阵地作成' ? b.casterOpt : '' }));
      s.kept.forEach(id => { const c = draft.cards[id]; abilities.push({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character }); });
      const us = (usurpers && usurpers[i]) || { name: '篡者', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: ['r', 'g', 'b'][i % 3] };
      groups.push({ name: (b.cls || ('第' + (i + 1))) + '组', start: locs[i % locs.length], servant: { trueName: b.trueName, cls: b.cls, attrs: b.attrs, tactic: b.tactic, player: s.name, abilities }, usurper: Object.assign({ player: s.name }, us) });
    });
    const pool = (draft.field || []).map(id => draft.cards[id]).filter(c => c && !c.location).map(c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character }));
    // 地点大奖：轮抓开始时单独留下的（老轮抓没有 prizes，就从卡池里找带地点的条目）
    const prizeIds = draft.prizes || Object.keys(draft.cards).filter(id => draft.cards[id].location);
    const prizes = prizeIds.map(id => draft.cards[id]).filter(c => c && c.location).map(c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character, location: c.location }));
    return { groups, pool, prizes };
  }

  const api = { mapFor: v => mapOf(v, true), AMMO_NAMES: Object.keys(AMMO), mpAll, isLoc, respCard, xCap, gainX, keyCan, cardUseBlocked, plainAtk, draw, revertTmp, gflag, flag, newGame, dump, keyBanned, needN, warded, muteList, offSync, fireAll, poke: (g, u, hook, x) => fireScript(g, u, hook, liveBattle(g, grpOfUnit(g, u)), x), topAct, quietWar, apNeed, costAt, costLv, lvMax, hasX, waysOut, placeStarts, groupsFromDraft, botAct, botTouches, addGroup, act, viewFor, canRespond, parseColor, colorLabel, adjMoves, chainMoves, freeMoves, scoutTargets, openChain, canFlee, mapOf, layerOf, COLOR_NAME, PHASE_NAME, DMG_TYPES, BEATEN_BY, handSize, MAPS };
  if (isNode) module.exports = api; else root.SGGame = api;
})(typeof self !== 'undefined' ? self : this);
