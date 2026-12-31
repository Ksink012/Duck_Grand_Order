/* 圣杯杀·时缝之战 技能解析：把技能正文拆成段落和效果。
 * 认得出的效果（消耗、CD、抽牌、回复、AC、层数状态、加入手牌/洗入牌堆的衍生牌、卡牌攻击修正…）由引擎自动结算，
 * 认不出的句子原样列出，交给GM。纯函数，浏览器 / Node 通用。
 */
(function (root) {
  const NUMS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const N = '(\\d+|[一二两三四五六七八九十])';
  const num = s => /^\d+$/.test(s) ? +s : (NUMS[s] || 0);
  const COLORS = { 红色: 'r', 蓝色: 'b', 绿色: 'g', 黑色: 'black', 白色: 'white', 黄色: 'yellow', 无色: 'none', 万色: 'rainbow', 虹色: 'rainbow', 红蓝双色: 'rb', 红绿双色: 'rg', 蓝绿双色: 'gb', 颜色不明: 'unknown' };
  const COLOR_RE = '红蓝双色|红绿双色|蓝绿双色|颜色不明|万色|虹色|红色|蓝色|绿色|黑色|白色|黄色|无色';
  const SHORT_COLOR = { 红: 'r', 蓝: 'b', 绿: 'g', 无色: 'none', 黑: 'black', 白: 'white' };
  const STAT = { MP上限: 'mpMax', 手牌上限: 'handLimit', 伤害基准: 'dmg', 减伤: 'dr', AC: 'ac', 动作: 'actions', HP上限: 'hpMax' };
  const DT = { 贯穿: 'pierce', 真实: 'true', 钝性: 'blunt', 固定: 'fixed' };

  // 行首标签：[CD2] [被动] [自由] [反制] [充能5/10] [卡牌2] [红色] [临时] [抹消] <1MP+1牌>
  function headTags(line) {
    const h = { rest: line };
    let m;
    for (;;) {
      const s = h.rest.replace(/^\s+/, '');
      if ((m = s.match(/^[\[【]([^\[\]【】]{1,14})[\]】]/))) {
        const t = m[1].trim(); let x;
        if ((x = t.match(/^CD\s*(\d+)$/i))) h.cd = +x[1];
        else if (/^被动/.test(t)) h.passive = t.replace(/^被动-?/, '') || true;
        else if (t === '自由') h.free = true;
        else if ((x = t.match(/^可用次数上限(\d+)$/))) h.uses = +x[1]; // 后面的<消耗>照常读
        else if (t === '反制') h.counter = true;
        else if (t === '迅捷') h.swift = true;
        else if (/^CD\s*X$/i.test(t)) h.cd = 0;
        else if ((x = t.match(/^充能(\d+)(?:\/(\d+))?$/))) h.charge = { need: +x[1], max: x[2] ? +x[2] : +x[1] };
        else if ((x = t.match(/^(虚色)?(?:卡牌(\d+)|(\d+)牌)$/))) { h.copies = +(x[2] || x[3]); if (x[1]) h.void = true; }
        else if ((x = t.match(/^((?:红|蓝|绿)(?:\/(?:红|蓝|绿))+)各\d+$/))) h.each = x[1].split('/').map(k => SHORT_COLOR[k]);
        else if (COLORS[t] || COLORS[t + '色']) h.color = COLORS[t] || COLORS[t + '色']; // [红] 等同 [红色]
        else if (t === '临时') h.temp = true;
        else if (t === '抹消') h.erase = true;
        else if (t === '护盾') h.shield = true;
        else if (t === '揭示') h.reveal = true;
        else break;
        h.rest = s.slice(m[0].length); h.any = true; continue;
      }
      if ((m = s.match(/^<([^<>]{0,30})>/))) { h.cost = parseCost(m[1]); h.rest = s.slice(m[0].length); h.any = true; continue; }
      break;
    }
    if (h.copies && h.cost && COLORS[h.cost.text.trim()]) { h.color = COLORS[h.cost.text.trim()]; delete h.cost; } // [卡牌1]<万色> 写的是颜色
    if (h.void) { const V = k => ({ r: 'r0', g: 'g0', b: 'b0', rb: 'rb0', rg: 'rg0', gb: 'gb0', rainbow: 'w0' }[k] || k); if (h.color) h.color = V(h.color); if (h.each) h.each = h.each.map(V); }
    h.rest = h.rest.replace(/^\s+/, '');
    return h;
  }
  // <1MP+1牌>  <3牌+3MP>  <2行动点>  <3额外MP>  <3MP+3红>  <-/5层散华>（分段，交给玩家填）
  function parseCost(s) {
    // 分段解放 <A（B（C））>：括号里是解放下一段要追加的消耗（逐段累加）；<-/A/B> 同样按段写（- = 不用消耗）；<A/B> 是二选一
    const pm = s.match(/^([^（(]*)[（(](.*)[）)]\s*$/);
    const r0 = pm && parseCost(pm[2]); // 括号里认不出消耗（如“（不可使用临时AC）”）就不算分段
    if (pm && Object.keys(r0).some(k => k !== 'text' && k !== 'other')) { const c = parseCost(pm[1].trim() || '-'), r = r0; c.stages = [Object.assign({}, r)].concat(r.stages || []); c.stages.forEach(x => { delete x.stages; }); c.text = s; return c; }
    if (/^\s*\d+\s*(MP|HP)\s*或\s*\d+\s*(MP|HP)\s*$/i.test(s)) return { text: s, alts: s.split('或').map(x => parseCost(x.trim())) };
    if (/\//.test(s)) { const ps = s.split('/').map(x => x.trim()); if (ps[0] === '-') return { text: s, stages: ps.slice(1).map(parseCost) }; return { text: s, alts: ps.map(parseCost) }; }
    const c = { text: s };
    if (/^\s*-?\s*$/.test(s)) return c;
    // 数值写在字段里；带X的部分记在 c.x（系数），只有X时字段写 'X'。牌类（有色/同色/指定颜色）同时计入 cards
    const F = { 额外MP: 'extraMp', MP: 'mp', HP上限: 'hpMax', HP: 'hp', 行动点: 'ap', 动作: 'act', 动: 'act', 令咒: 'keys', 有色牌: 'colored', 同色牌: 'same', 有色: 'colored', 同色: 'same', 牌: 'cards', 张牌: 'cards' };
    const addX = (f, k) => { (c.x = c.x || {})[f] = (c.x[f] || 0) + k; if (c[f] == null) c[f] = 'X'; };
    const addN = (f, n) => { c[f] = (typeof c[f] === 'number' ? c[f] : 0) + n; };
    for (const p of s.split('+').map(x => x.trim()).filter(Boolean)) {
      const m = p.match(/^(\d*)\s*(X?)\s*(额外MP|MP|HP上限|HP|行动点|动作|动|令咒|有色牌|同色牌|有色|同色|张?牌|红|蓝|绿|无色|黑|白)(?:色)?(?:牌)?$/i);
      const w = m && m[3].replace(/mp/i, 'MP').replace(/hp/i, 'HP'), col = m && SHORT_COLOR[w];
      if (!m || (!m[1] && !m[2] && !col)) { (c.other = c.other || []).push(p); continue; }
      const k = m[2] ? (m[1] ? +m[1] : 1) : 0, n = m[2] ? 0 : (m[1] ? +m[1] : 1), f = col ? null : F[w];
      if (col) { if (k) { c.x = c.x || {}; (c.x.colorCards = c.x.colorCards || {})[col] = (c.x.colorCards[col] || 0) + k; addX('cards', k); } else { c.colorCards = c.colorCards || {}; c.colorCards[col] = (c.colorCards[col] || 0) + n; addN('cards', n); } continue; }
      if (k) addX(f, k); else addN(f, n);
      if (f === 'colored' || f === 'same') { if (k) addX('cards', k); else addN('cards', n); }
    }
    return c;
  }

  // 状态定义行：[蝎毒]：上限9层…   *[伤害免疫]：…   [世界公敌]状态：…
  const STATUS_DEF = /^\*?\s*[\[【]([^\[\]【】：:]{1,12})[\]】](?:状态)?\s*[：:](.*)$/;
  function parseStatus(name, text) {
    const d = { name, text: text.trim() };
    let m;
    if (/无上限/.test(text)) d.max = 0;
    else if ((m = text.match(/上限(?:为)?(\d+)层?/))) d.max = +m[1];
    else if (/上限/.test(text)) d.maxNote = true; // 上限是算式（如 HP上限/4），交给GM
    if (/回合结束时移除/.test(text)) d.until = 'turnEnd';
    if ((m = text.match(/持续(\d+)回合/))) d.dur = +m[1];
    if (/单独计算持续时间/.test(text)) d.perStack = true;
    if (/超出上限时失去最先/.test(text)) d.dropOld = true;
    const mods = {};
    const re = /每层\S{0,3}?使你的(MP上限|手牌上限|伤害基准|减伤|动作|HP上限)\+(\d+)/g;
    while ((m = re.exec(text))) mods[STAT[m[1]]] = +m[2];
    if (Object.keys(mods).length) d.mods = mods;
    if ((m = text.match(/受到(你造成的)?(?:攻击)?伤害时，每有1层，该次伤害\+(\d+)/))) { d.dmgPerStack = +m[2]; d.fromSrc = !!m[1]; d.consume = /移除所有层数/.test(text); }
    if (/每1层可防止你受到的一次伤害/.test(text)) d.prevent = true;
    if (/^无效果/.test(d.text)) d.inert = true;
    d.auto = !!(d.mods || d.dmgPerStack || d.prevent || d.until || d.dur || d.inert);
    if (root.SGScripts && root.SGScripts.status && root.SGScripts.status(name)) d.auto = d.script = true; // 写了状态脚本，按原文自动结算
    return d;
  }

  // 衍生牌：》》库洛牌·X / 》》[Naked Impact][卡牌1][蓝色] 响应成功后… / 》》光与暗（Light & Dark）
  function parseToken(head, lines) {
    let name = head.replace(/^》》\s*/, '');
    let inline = '';
    const bm = name.match(/^\[([^\]]+)\](.*)$/);
    if (bm) { name = bm[1]; inline = bm[2]; } else { const sp = name.search(/[\[【]/); if (sp > 0) { inline = name.slice(sp); name = name.slice(0, sp); } }
    name = name.trim();
    const t = { name, copies: 1, color: 'none', text: '', variants: [] };
    const all = [inline].concat(lines).map(x => x.trim()).filter(Boolean);
    const body = [];
    for (const ln of all) {
      const h = headTags(ln);
      if (h.copies) t.copies = h.copies;
      if (h.color) t.color = h.color;
      if (h.temp) t.temp = true;
      if (h.erase) t.erase = true;
      if (h.shield) t.shield = true;
      if (h.reveal) t.reveal = true;
      const rest = h.rest;
      const vm = rest.match(/^\[([^\]]{1,3})\](.+)$/);
      if (vm && !COLORS[vm[1]]) { t.variants.push({ tag: vm[1], text: vm[2].trim(), fx: cardText(vm[2]) }); continue; }
      if (rest) body.push(rest);
    }
    t.text = body.join('\n');
    t.fx = cardText(t.text);
    t.key = coreName(name);
    return t;
  }
  const coreName = s => String(s).replace(/[\[\]【】]/g, '').replace(/[（(].*$/, '').replace(/·X$/, '').trim();

  // ---------- 句子 → 效果 ----------
  // 卡牌（攻击/响应时生效）
  const CARD_WHEN = /^(攻击使用时|攻击使用后|攻击命中后|命中后|响应成功后|响应使用时|使用或消耗后|用于消耗时)[，,]?/;
  function cardText(text) {
    const out = { atk: {}, onHit: [], onAttack: [], onRespond: [], onUse: [], gm: [] };
    for (let s of sentences(text)) {
      let when = '';
      const w = s.match(CARD_WHEN); if (w) { when = w[1]; s = s.slice(w[0].length); }
      for (const c of clauses(s)) {
        let m;
        if ((m = c.match(/^响应难度\+(\d+)$/))) out.atk.diff = (out.atk.diff || 0) + +m[1];
        else if ((m = c.match(/^伤害基准\+(\d+)$/))) out.atk.base = (out.atk.base || 0) + +m[1];
        else if ((m = c.match(/^具有(\d+)点增伤$/))) out.atk.bonus = (out.atk.bonus || 0) + +m[1];
        else if ((m = c.match(/^造成\[伤害基准\*(\d+)\](?:点|的)?(贯穿|真实|钝性|固定)?伤害$/))) { out.atk.mul = +m[1]; if (m[2]) out.atk.type = DT[m[2]]; }
        else if ((m = c.match(/^须额外消耗(\d+)MP$/))) out.atk.mp = +m[1];
        else if ((m = c.match(/^令目标获得(\d+|[一二三])层\[(.+?)\]$/)) && /命中后|^$/.test(when)) out.onHit.push({ k: 'status', name: m[2], n: num(m[1]), who: 'target' });
        else if ((m = c.match(/^令目标获得(\d+|[一二三])层\[(.+?)\]$/)) && when === '攻击使用后') out.onAttack.push({ k: 'status', name: m[2], n: num(m[1]), who: 'target' });
        else {
          const e = /^(响应成功后|使用或消耗后|攻击使用后)$/.test(when) ? clauseFx(c, []) : null;
          if (e && ['draw', 'heal', 'mp', 'extraMp', 'ac', 'status'].includes(e.k) && e.who !== 'target') (when === '响应成功后' ? out.onRespond : out.onUse).push(e);
          else out.gm.push((when ? when + '：' : '') + c);
        }
      }
    }
    out.auto = !!(Object.keys(out.atk).length || out.onHit.length || out.onRespond.length || out.onUse.length || out.onAttack.length);
    return out;
  }

  const sentences = t => String(t || '').replace(/([^。；;：:！？\n])[ \t]*\n(?=[^\[【<*①②③④⑤IⅠ\d一二三])/g, '$1').replace(/（[^（）]*）|\([^()]*\)/g, '').split(/[。；;\n]+/).map(x => x.trim()).filter(Boolean);
  const clauses = s => s.split(/[，,]/).map(x => x.trim().replace(/^(?:然后|而后|并且?|且|再|则|你可以|可以)/, '').replace(/^(?:然后|而后|并且?|且)/, '').trim()).filter(Boolean);

  const TRIG = [
    [/^游戏开始时?\/替换上(?:此|本|该)?(?:基础|连携)?(?:技能|宝具|能力|技)?时|^游戏开始时|^替换上(?:此|本|该)(?:基础|连携)?(?:技能|宝具|能力|技)(?:时|\/游戏开始时)/, 'gain', '获得时（开局/替换上）'],
    [/^准备阶段(?:结束时)?/, 'roundStart', '每回合准备阶段'],
    [/^战斗阶段开始时/, 'battleStart', '战斗阶段开始时'],
    [/^备战(?:环节|阶段)/, 'preparation', '备战环节'],
  ];
  const ACT_TIMING = /^((?:(?:备战环节|备战阶段|战斗阶段|行动阶段)(?:开始时|内)?(?:或|\/)?)+)(?:使用)?[，,：:]?/;

  // 被动的触发条件 → 引擎里的事件（只认“之后”发生的事；“攻击时”会改动攻击本身，仍交给GM）
  function evtOf(w) {
    if (/击杀/.test(w)) return 'kill';
    if (/HP减少|失去HP|受到(?:一次)?(?:攻击)?伤害后?/.test(w)) return 'hpLoss';
    if (/成功响应|响应成功|进行一次响应后|响应一次攻击后?$/.test(w)) return 'respond';
    if (/使用(?:一张)?特殊牌后?$/.test(w)) return 'useSpecial';
    if (/普通攻击后$/.test(w)) return 'normalAttack';
    let m = w.match(/使用(?:一张)?\[?([A-Za-z\u4e00-\u9fa5]+?)\]?牌后?$/);
    if (m && !/特殊|普通|手|卡/.test(m[1])) return 'use:' + m[1];
    if (/进行(?:一次)?攻击后$/.test(w)) return 'attack';
    if (/攻击命中(?:目标)?后$|命中(?:一名)?目标后$/.test(w)) return 'hit';
    return '';
  }
  const UNTIL = [[/^直至(?:该次|本次|本)?战斗(?:阶段)?结束(?:时|前)?$/, 'battleEnd'], [/^(?:直至|直到)(?:本)?回合结束(?:时|前)?$|^本回合(?:内)?$/, 'roundEnd']];
  // 一句话里认出效果。返回 {fx:[], gm:[]}
  function sentenceFx(s, toks) {
    const r = sentenceFx0(s, toks);
    // “直至该次战斗阶段结束，你的伤害基准+3”：数值改动带上期限，由引擎到点收回
    const ui = r.gm.findIndex(x => UNTIL.some(([re]) => re.test(x)));
    if (ui >= 0 && r.fx.some(e => e.k === 'stat')) {
      const until = UNTIL.find(([re]) => re.test(r.gm[ui]))[1];
      r.fx.forEach(e => { if (e.k === 'stat') e.until = until; });
      r.gm.splice(ui, 1);
    }
    return r;
  }
  function sentenceFx0(s, toks) {
    const fx = [], gm = [];
    // 若/如果 之后是条件，交给GM
    let tail = '';
    const ci = s.search(/[，,](?:若|如果|如|否则)|^(?:若|如果)/);
    if (ci >= 0) { tail = s.slice(ci).replace(/^[，,]/, ''); s = s.slice(0, ci); }
    let m;
    // 整句：攻击（“你在进行一次红色攻击后…”这类是触发条件，不算）
    m = s.match(new RegExp('进行(一次|X次|[一二两三四五六七八九]次)?(?:响应难度为?(\\d)的)?(?:无消耗的)?[\\[【]?(' + COLOR_RE + ')[\\]】]?(?:普通)?攻击'));
    if (m && /^[后时]/.test(s.slice(m.index + m[0].length))) m = null;
    if (m && /(?:每当|你在|^当(?!前))[^，,]*$/.test(s.slice(0, m.index))) m = null;
    if (m) {
      const a = { k: 'attack', color: COLORS[m[3]], times: m[1] === 'X次' ? 'X' : (m[1] ? num(m[1].replace('次', '')) || 1 : 1) };
      if (m[2]) a.diff = +m[2];
      const d = s.match(/响应难度(?:为|依次为)?(\d)/); if (d && !a.diff) a.diff = +d[1];
      // 响应难度随局面变化：“为你本回合已使用的技能/宝具数量（至多为3）”
      const dd = s.match(/响应难度为你本回合已使用的技能[\/／与和]?宝具(?:的)?数量(?:[（(]至多为?(\d)[)）])?/);
      if (dd) { a.diffDyn = 'used'; if (dd[1]) a.diffMax = +dd[1]; }
      const mu = s.match(/\[伤害基准\*(\d+)\]/); if (mu) a.mul = +mu[1];
      const ty = s.match(/(贯穿|真实|钝性|固定)伤害/); if (ty) a.type = DT[ty[1]];
      const b = s.match(/具有(\d+)点增伤/); if (b) a.bonus = +b[1];
      if (/所有(?:其他组)?(?:角色|从者)/.test(s)) a.aoe = true;
      // 打哪里：当前地点 / 指定地点（战斗外按地点结算目标）
      if (/当前地点/.test(s)) a.where = 'here'; else if (/(?:指定|任意|一个|任一)(?:相邻)?地点/.test(s)) a.where = 'pick';
      if (/包括自己/.test(s)) a.self = true;
      fx.push(a);
      // 攻击句里其他分句：描述攻击本身的吃掉，其余照常认
      for (const c of clauses(s)) {
        if (/攻击/.test(c) && /进行/.test(c)) continue;
        if (/^(?:造成|响应难度|并?具有\d+点增伤|对.*(?:角色|目标|从者)$)/.test(c)) { if (/X/.test(c)) gm.push(c); continue; }
        const e = clauseFx(c, toks);
        if (e) fx.push(e); else gm.push(c);
      }
      if (/依次为|X次/.test(s)) gm.push(s);
      if (tail) gm.push(tail);
      return { fx, gm };
    }
    // 整句：随机颜色的临时牌（祈愿之矢）
    if ((m = (s + (tail ? '，' + tail : '')).match(new RegExp('将' + N + '张具有((?:\\[[^\\]]+\\])*)的牌加入你的手中，他们的颜色随机从(.+?)中选择')))) {
      const cols = (m[3].match(new RegExp(COLOR_RE, 'g')) || []).map(x => COLORS[x]);
      fx.push({ k: 'cards', n: num(m[1]), colors: cols, random: true, temp: /临时/.test(m[2]), erase: /抹消/.test(m[2]) });
      const rest = (s + '，' + tail).slice((s + '，' + tail).indexOf('中选择') + 3).replace(/^[，,]/, '');
      if (tail && rest.trim()) gm.push(rest.trim());
      return { fx, gm };
    }
    let prev = '';
    for (const c of clauses(s)) {
      // “其中每名其他组角色，获得3层…”：主语在前一分句，不是自己
      const e = /^获得/.test(c) && /角色|目标|其/.test(prev) && !clauseFx(prev, toks) ? null : clauseFx(c, toks);
      if (e) fx.push(e); else gm.push(c);
      prev = c;
    }
    if (tail) gm.push(tail);
    return { fx, gm };
  }
  function findToken(toks, name) {
    const k = coreName(name);
    return toks.find(t => t.key === k) || toks.find(t => k && (t.key.startsWith(k) || k.startsWith(t.key)));
  }
  function clauseFx(c, toks) {
    const one = clauseFx1(c, toks);
    if (one || !/[且并]/.test(c)) return one;
    // “本技能获得1点充能且你获得1点[临时]AC”：每一半都认得才算
    const bits = c.split(/且|并(?!展示)/).map(x => x.trim()).filter(Boolean);
    if (bits.length < 2) return null;
    const fxs = bits.map(b => clauseFx1(b, toks));
    return fxs.every(Boolean) ? { k: 'multi', list: fxs } : null;
  }
  const SELF_AB = '(?:本|该|此)(?:基础|连携)?(?:技能|宝具|能力|技)';
  const KEEP_RE = new RegExp('^(?:' + SELF_AB + '(?:均)?(?:不可|无法|不能|不会)(?:被)?(?:替换下?|换下)|(?:无法|不可|不能)(?:被)?(?:替换下?|换下)' + SELF_AB + ')$');
  const NOPOOL_RE = new RegExp('^' + SELF_AB + '(?:(?:也)?(?:无法|不可|不能)用于替换|进入地图池时立即移除)$');
  const SHOW_RE = new RegExp('^(?:于)?公屏(?:展示|公示|揭示)(?:' + SELF_AB + ')?$|^公示' + SELF_AB + '$');
  function clauseFx1(c, toks) {
    let m;
    if (KEEP_RE.test(c.replace(/^你/, ''))) return { k: 'keep' };
    if (NOPOOL_RE.test(c)) return { k: 'noPool' };
    if (SHOW_RE.test(c)) return { k: 'announce' };
    c = c.replace(/^你/, '').replace(/^令自身/, '');
    // 充能：本技能充能+1 / 该宝具获得1点充能 / 本基础技能获得1点充能 / 本宝具额外充能+1
    if ((m = c.match(new RegExp('^(?:本|该|此)(?:基础)?(?:技能|宝具)(?:额外)?(?:充能\\+' + N + '|获得' + N + '点充能)$')))) return { k: 'charge', n: num(m[1] || m[2]) };
    if ((m = c.match(new RegExp('^(?:抽|摸)' + N + '张牌(?:并展示)?$')))) return { k: 'draw', n: num(m[1]) };
    if ((m = c.match(new RegExp('^(?:回复|恢复)' + N + '(?:点)?HP$')))) return { k: 'heal', n: num(m[1]) };
    if ((m = c.match(new RegExp('^(?:回复|恢复|返还)' + N + '点?MP$')))) return { k: 'mp', n: num(m[1]) };
    if ((m = c.match(new RegExp('^获得' + N + '点(\\[临时\\])?额外MP$')))) return { k: 'extraMp', n: num(m[1]), temp: !!m[2] };
    if ((m = c.match(new RegExp('^获得' + N + '点?(\\[临时\\])?AC$')))) return { k: 'ac', n: num(m[1]), temp: !!m[2] };
    if ((m = c.match(new RegExp('^获得' + N + '层(\\[临时\\])?\\[(.+?)\\]$')))) return { k: 'status', name: m[3], n: num(m[1]), who: 'self' };
    if ((m = c.match(new RegExp('^令(目标|响应者|伤害来源)获得' + N + '层\\[(.+?)\\]$')))) return { k: 'status', name: m[3], n: num(m[2]), who: 'target' };
    if ((m = c.match(new RegExp('^令当前地点(?:一|1)名其他(?:组)?角色获得' + N + '层\\[(.+?)\\]$')))) return { k: 'status', name: m[2], n: num(m[1]), who: 'pick' };
    // 普通牌加入手牌：将一张[临时][红色]普通牌加入手牌
    if ((m = c.match(new RegExp('^将' + N + '张((?:\\[(?:临时|抹消)\\])*)[\\[【](' + COLOR_RE + ')[\\]】]普通牌加入(?:你的)?手(?:牌|中|卡)$')))) return { k: 'cards', n: num(m[1]), colors: [COLORS[m[3]]], temp: /临时/.test(m[2]), erase: /抹消/.test(m[2]) };
    // 衍生牌
    if ((m = c.match(new RegExp('^将' + N + '张[\\[【]?([^\\]】]+?)[\\]】]?加入(?:你的)?手(?:牌|中|卡)$')))) { const t = findToken(toks, m[2]); if (t) return { k: 'token', name: t.name, n: num(m[1]), to: 'hand' }; }
    if ((m = c.match(/^将[\[【]?([^\]】]+?)[\]】]?洗入(?:你的)?牌堆$/))) { const t = findToken(toks, m[1]); if (t) return { k: 'token', name: t.name, n: 1, to: 'deck' }; }
    if ((m = c.match(new RegExp('^将' + N + '张(.+?)依次随机替换你的牌堆中的' + N + '张牌$')))) { const t = findToken(toks, m[2]); if (t) return { k: 'token', name: t.name, n: num(m[1]), to: 'replace', distinct: t.variants.length > 1 }; }
    if (/^从牌堆中检索一张特殊牌加入手牌$/.test(c)) return { k: 'search', what: 'special' };
    if (/^重洗(?:你的)?牌堆$/.test(c)) return { k: 'reshuffle' };
    if ((m = c.match(/^(\d+)HP$/))) return { k: 'heal', n: +m[1] };
    // 常驻数值（只在无条件的被动里自动生效）
    if ((m = c.match(/^(?:的)?(行动点|伤害基准|动作|手牌上限|MP上限|HP上限)\+(\d+)$/))) return { k: 'stat', stat: { 行动点: 'apMax', 伤害基准: 'dmg', 动作: 'actions', 手牌上限: 'handLimit', MP上限: 'mpMax', HP上限: 'hpMax' }[m[1]], n: +m[2] };
    if ((m = c.match(/^获得(\d+)(?:点)?伤害基准$/))) return { k: 'stat', stat: 'dmg', n: +m[1] };
    if ((m = c.match(/^具有(\d+)点?减伤$/))) return { k: 'stat', stat: 'dr', n: +m[1] };
    if ((m = c.match(/^具有(\d+)点?增伤$/))) return { k: 'stat', stat: 'bonus', n: +m[1] };
    if ((m = c.match(/^HP上限\+(\d+)并回复(\d+)HP$/))) return { k: 'stat', stat: 'hpMax', n: +m[1], heal: +m[2] };
    return null;
  }

  function analyze(name, body, extra) {
    const rawBody = body;
    const R = { name, copies: 0, color: 'none', segs: [], statuses: [], tokens: [], notes: [] };
    body = String(body || '').replace(/[［］＜＞]/g, x => ({ '［': '[', '］': ']', '＜': '<', '＞': '>' })[x]); // 全角括号按半角处理
    const lines = body.split('\n');
    // 1) 先把衍生牌块、状态定义拿出来
    const main = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim(); if (!ln) continue;
      if (/^》》/.test(ln)) {
        const blk = [];
        while (i + 1 < lines.length) {
          const nx = lines[i + 1].trim();
          if (/^》》/.test(nx) || STATUS_DEF.test(nx)) break;
          const h = headTags(nx);
          if (h.passive || h.cd != null || h.free || h.charge || h.counter || h.cost) break;
          blk.push(nx); i++;
        }
        R.tokens.push(parseToken(ln, blk));
        continue;
      }
      const sd = ln.match(STATUS_DEF);
      if (sd && !/^\[(被动|自由|反制|CD\d|充能)/.test(ln)) { R.statuses.push(parseStatus(sd[1].trim(), sd[2])); continue; }
      main.push(ln);
    }
    // 2) 正文按行首标签分段
    let seg = null, inTok = false;
    const newSeg = (h, form) => { seg = { i: R.segs.length, form: form || '', cd: h.cd || 0, passive: !!h.passive, free: !!h.free, counter: !!h.counter, swift: !!h.swift, charge: h.charge || null, cost: h.cost || null, timing: '', trig: '', when: '', text: '', parts: [], gm: [] }; R.segs.push(seg); };
    for (let ln of main) {
      if (/^——/.test(ln)) continue; // 台词
      if (/^\*/.test(ln)) { R.notes.push(ln.replace(/^\*\s*/, '')); continue; }
      let form = '';
      const fm = ln.match(/^([IⅠ]?[A-Z]\s*形态|[一二三四]段解放)\s*[|｜：:]?/);
      if (fm) { form = fm[1].replace(/\s/g, ''); ln = ln.slice(fm[0].length); }
      const h = headTags(ln);
      if (!R.segs.length && (h.copies || h.color) && !h.passive && h.cd == null && !h.cost && !h.free && !h.charge) {
        if (h.copies) R.copies = h.copies; if (h.each) { R.each = h.each; R.color = h.each[0]; } if (h.color) R.color = h.color; if (h.shield) R.shield = true; if (h.reveal) R.reveal = true;
        if (h.temp) R.temp = true; if (h.erase) R.erase = true;
        newSeg({}, form); seg.card = true;
        if (h.rest) seg.text += h.rest;
        continue;
      }
      if (/^>>/.test(ln)) inTok = true; // “>>【衍生牌】”之后写的是衍生牌
      if (h.copies && !R.copies && !inTok) R.copies = h.copies;
      if (h.color && R.color === 'none' && !inTok && (R.segs.length === 0 || h.void)) R.color = h.color;
      const starts = form || h.passive || h.cd != null || h.free || h.counter || h.charge || h.cost;
      if (starts || !seg || (seg.card && seg.text && false)) newSeg(h, form);
      seg.text += (seg.text ? '\n' : '') + h.rest;
    }
    // 3) 每段：时机 + 句子效果
    for (const s of R.segs) {
      if (s.card) { s.cardFx = cardText(s.text); continue; }
      for (let sen of sentences(s.text)) {
        const part = { raw: sen, fx: [], gm: [], trig: '', when: '' };
        let m;
        if (!s.timing && (m = sen.match(ACT_TIMING)) && !s.passive) { s.timing = m[1].replace(/[或/]$/, ''); sen = sen.slice(m[0].length); }
        for (const [re, key, label] of TRIG) { if ((m = sen.match(re))) { part.trig = key; part.trigLabel = label; sen = sen.slice(m[0].length).replace(/^[，,：:]/, ''); break; } }
        if (!part.trig && (s.passive || /^(?:每当|你每)/.test(sen))) {
          // 被动的触发条件：第一个以“时/后”结尾的分句
          const cl = sen.split(/[，,]/);
          if (cl.length > 1 && (/(时|后)$/.test(cl[0]) || /^(?:每当|你每)/.test(cl[0]))) { part.when = cl[0]; sen = cl.slice(1).join('，'); }
        }
        if (part.when) { const ev = evtOf(part.when); if (ev) part.evt = ev; }
        const scaled = sen.match(/^令当前地点(?:一|1)名其他组角色获得[XＸ]层\[([^\]]+)\][，,]\s*[XＸ]\s*为你的伤害基准\s*$/);
        const r = scaled
          ? { fx: [{ k: 'status', name: scaled[1], scale: 'dmg', who: 'pick', sameLoc: true }], gm: [] }
          : sentenceFx(sen, R.tokens);
        part.fx = r.fx; part.gm = r.gm;
        const volley = s.cd === 3 && name === '魔弹的帷幕' && /帷幕弹/.test(s.text);
        const nightmare = name === '神圣梦魇' && /响应难度依次为1、2、3/.test(s.text);
        if (volley || nightmare) {
          for (const effect of part.fx) if (effect.k === 'attack') effect.series = volley ? 'curtain' : 'nightmare';
          if (part.fx.some(e => e.series) || (nightmare && /每有一次未命中，令下一次攻击具有2点增伤/.test(part.raw))) part.gm = [];
        }
        // 被动里没有效果、只是描述规则的句子（如“该技能不可替换”）一并交给GM
        s.parts.push(part);
      }
    }
    // 4) 玩家手动补充（同一套句式），写在 #2 开头的行补到第2段
    if (extra) {
      for (const ln of String(extra).split('\n').map(x => x.trim()).filter(Boolean)) {
        const mm = ln.match(/^#(\d+)\s*(.*)$/);
        const s = R.segs[mm ? Math.max(0, +mm[1] - 1) : 0] || (R.segs[0] = { i: 0, form: '', cd: 0, passive: false, parts: [], text: '' });
        const r = sentenceFx(mm ? mm[2] : ln, R.tokens);
        s.parts.push({ raw: mm ? mm[2] : ln, fx: r.fx, gm: r.gm, trig: '', when: '', manual: true });
      }
    }
    // 替换规则：无条件的“本技能不可替换”“本宝具无法用于替换”，获得时公屏展示。写了脚本的能力也照这几条走
    { const hasK = (k, f) => R.segs.some(s => (s.parts || []).some(p => f(p) && p.fx.some(e => e.k === k)));
      if (hasK('keep', p => !p.when)) R.keep = true; if (hasK('noPool', p => !p.when && !p.trig)) R.noPool = true; if (hasK('announce', p => p.trig === 'gain')) R.announce = true; }
    // 5) 注释里的改色条件：“若你同时持有[A]与[B]，此次攻击视为[红蓝双色]” → 挂到攻击上，由引擎按持有的能力判断
    const DUAL = { '红蓝': 'rb', '蓝红': 'rb', '红绿': 'rg', '绿红': 'rg', '绿蓝': 'gb', '蓝绿': 'gb' };
    R.notes = R.notes.filter(t => {
      const m = t.match(/同时持有((?:\[[^\]]+\][与和、]?)+)[^。]*?视为\[?(红蓝|蓝红|红绿|绿红|绿蓝|蓝绿)双色/);
      const atk = m && R.segs.flatMap(s => s.parts.flatMap(p => p.fx)).find(e => e.k === 'attack');
      if (!atk) return true;
      atk.alt = { need: (m[1].match(/\[([^\]]+)\]/g) || []).map(x => x.slice(1, -1)), color: DUAL[m[2]] };
      return false;
    });
    // 充能满时，[A]变为[B]；[B]使用后变回[A]，充能清零 → 引擎自动换牌
    const mo = String(body).match(/充能满时[，,]\s*\[([^\]]+)\]变为\[([^\]]+)\][；;。]\s*\[\2\]使用后变回\[\1\]/);
    if (mo && R.tokens.some(t => t.name === mo[1]) && R.tokens.some(t => t.name === mo[2])) {
      R.morph = { from: mo[1], to: mo[2], reset: /充能清零/.test(body) };
      R.segs.forEach(s => s.parts.forEach(p => { p.gm = p.gm.filter(x => !/^充能满时$|变为\[|变回\[|^充能清零$/.test(x)); }));
    }
    if (/被替换下时移除这张牌/.test(body) && R.tokens.length) {
      R.removeOnLose = true;
      R.segs.forEach(s => s.parts.forEach(p => { p.gm = p.gm.filter(x => !/^被替换下时移除这张牌$/.test(x)); }));
    }
    R.segs.forEach(s => (s.parts || []).forEach(p => { if (!p.fx.length && !p.gm.length) p.empty = true; }));
    // 括号里的“（至多为3）”在分句时被去掉了，回到原文找上限
    const dmax = String(body).match(/已使用的技能[\/／与和]?宝具(?:的)?数量[（(]至多为?(\d)/);
    if (dmax) R.segs.forEach(s => s.parts.forEach(p => p.fx.forEach(e => { if (e.k === 'attack' && e.diffDyn && !e.diffMax) e.diffMax = +dmax[1]; })));
    // 分段解放：带分段消耗那段后面的“一段解放/二段解放…”并进来，句子记上第几段（引擎按玩家选的段数结算）
    for (let i = 0; i < R.segs.length; i++) {
      const s = R.segs[i]; if (!s.cost || !s.cost.stages) continue;
      while (R.segs[i + 1] && /^[一二三四]段解放$/.test(R.segs[i + 1].form) && !R.segs[i + 1].cost && !R.segs[i + 1].cd && !R.segs[i + 1].passive) {
        const t = R.segs.splice(i + 1, 1)[0], n = '一二三四'.indexOf(t.form[0]) + 1;
        t.parts.forEach(p => { p.stage = n; s.parts.push(p); }); s.text += (s.text ? '\n' : '') + t.form + '：' + t.text;
        if (!s.timing && t.timing && n === 1) s.timing = t.timing;
      }
    }
    R.segs.forEach((s, i) => { s.i = i; });
    // 统计
    let ok = 0, left = 0;
    for (const s of R.segs) {
      if (s.cardFx) { ok += s.cardFx.auto ? 1 : 0; left += s.cardFx.gm.length; continue; }
      for (const p of s.parts) { ok += p.fx.length; left += p.gm.length; }
    }
    for (const t of R.tokens) { ok += t.fx.auto ? 1 : 0; t.variants.forEach(v => { ok += v.fx.auto ? 1 : 0; left += v.fx.gm.length; }); left += t.fx.gm.length; }
    R.stat = { auto: ok, gm: left };
    // 有脚本的能力由脚本完整结算：清掉解析出的零散效果（能力自带的攻击保留，界面要用它选目标）；写了手动补充的以手动补充为准
    let sid = !extra && root.SGScripts ? root.SGScripts.find(name, rawBody) : null;
    if (!sid && !extra && left && root.SGScripts && root.SGScripts.compose) { const z = root.SGScripts.compose(name, rawBody, R); if (z && z.def) { sid = z.id; R.composed = true; } } // 没有手写脚本：试着用零件拼一份
    if (sid) {
      R.script = sid; const sdef = root.SGScripts.get(sid);
      for (const s of R.segs) {
        if ((sdef.auto || (sdef.seg != null && R.segs.indexOf(s) !== sdef.seg) || (!sdef.use && !sdef.engine && !sdef.asCard && !s.parts.some(p => p.fx.some(e => e.k === 'attack')))) && !s.card) s.passive = true; // 由脚本在合适的时候自动触发或询问（没有主动效果的也算），不用手动使用
        if (sdef.asCard && !s.passive) s.card = true; // 只能当牌打出，没有主动使用
        if (sdef.active === R.segs.indexOf(s)) { s.passive = false; s.free = true; }
        if (sdef.segFix && s.i === sdef.segFix.i) { s.card = false; delete s.cardFx; s.passive = false; s.free = !!sdef.segFix.free; s.cost = Object.assign({}, sdef.segFix.cost); }
        // 衍生牌的手牌上限、形态的颜色与触发说明都没有独立的发动时机。
        if (R.copies && !s.card && (/^本卡牌每\d+张占用\d+手牌上限/.test(s.text) ||
            (s.form && /^该卡牌获得.色/.test(s.text) && !s.cost && !s.cd))) s.passive = true;
        if (sdef.gen) s.parts.forEach(p => { p.fx = []; });
        if (sdef.pick && !s.passive && !s.card) { s.pick = sdef.pick; s.parts.forEach(p => { p.fx = []; }); }
        if (s.card && sdef.use && R.segs.indexOf(s) === sdef.seg) { s.use = true; if (sdef.pick) s.pick = sdef.pick; } // 手里有这张牌时可以发动效果，界面给「使用」按钮
        if (s.card && sdef.use && R.segs.indexOf(s) === sdef.segUse) { s.use = true; if (sdef.pick) s.pick = sdef.pick; } else if (sdef.segUse != null && !s.card) s.noAct = true;
        if (s.cardFx) { s.cardFx = { atk: {}, onHit: [], onAttack: [], onRespond: [], onUse: [], gm: [], auto: true }; continue; }
        for (const p of s.parts) { p.fx = sdef.use && !s.passive ? [] : p.fx.filter(e => e.k === 'attack'); p.gm = []; p.evt = ''; }
      }
      R.stat = { auto: Math.max(1, ok + left), gm: 0 };
    }
    return R;
  }

  // ---------- 文字说明 ----------
  const CN = { r: '红', g: '绿', b: '蓝', none: '无色', rainbow: '万色', black: '黑', white: '白', yellow: '黄', unknown: '颜色不明', rb: '红蓝', rg: '红绿', gb: '蓝绿' };
  const DTN = { pierce: '贯穿', true: '真实', blunt: '钝性', fixed: '固定' };
  function fxText(e) {
    switch (e.k) {
      case 'keep': return '不能被替换下';
      case 'noPool': return '不会出现在替换选项里';
      case 'announce': return '公屏展示这项能力';
      case 'draw': return `抽${e.n}张牌`;
      case 'heal': return `回复${e.n}HP`;
      case 'mp': return `回复${e.n}MP`;
      case 'extraMp': return `获得${e.n}点${e.temp ? '临时' : ''}额外MP`;
      case 'ac': return `获得${e.n}点${e.temp ? '临时' : ''}AC`;
      case 'status': return `${e.who === 'self' ? '自己' : e.who === 'pick' ? '选一名其他组角色' : '目标'}获得${e.scale === 'dmg' ? '等于你的伤害基准的' : e.n}层[${e.name}]`;
      case 'cards': return `${e.n}张${e.temp ? '[临时]' : ''}${e.erase ? '[抹消]' : ''}${e.random ? '随机' + e.colors.map(c => CN[c]).join('/') : CN[e.colors[0]]}普通牌加入手牌`;
      case 'token': return e.to === 'hand' ? `${e.n}张【${e.name}】加入手牌` : e.to === 'deck' ? `【${e.name}】洗入牌堆` : `${e.n}张${e.distinct ? '不同的' : ''}【${e.name}】随机替换牌堆中的${e.n}张牌`;
      case 'search': return '从牌堆检索一张特殊牌（没有则摸一张）';
      case 'reshuffle': return '重洗牌堆';
      case 'charge': return `本能力充能+${e.n}`;
      case 'multi': return e.list.map(fxText).join('，');
      case 'stat': return `${({ apMax: '行动点', dmg: '伤害基准', actions: '动作', handLimit: '手牌上限', mpMax: 'MP上限', hpMax: 'HP上限', dr: '减伤', bonus: '增伤' })[e.stat]}+${e.n}${e.heal ? `并回复${e.heal}HP` : ''}${e.until === 'battleEnd' ? '（到本次战斗阶段结束）' : e.until === 'roundEnd' ? '（到回合结束）' : '（常驻）'}`;
      case 'attack': return `${e.aoe ? '对所有其他组角色' : ''}${e.times !== 1 ? (e.times === 'X' ? 'X次' : e.times + '次') : ''}${CN[e.color] || ''}攻击${e.alt ? `（同时持有${e.alt.need.map(x => '[' + x + ']').join('与')}时视为${CN[e.alt.color]}双色）` : ''}${e.diff ? '，响应难度' + e.diff : ''}${e.diffDyn === 'used' ? `，响应难度=本回合已使用的技能/宝具数${e.diffMax ? '（至多' + e.diffMax + '）' : ''}` : ''}${e.mul ? `，伤害基准×${e.mul}` : ''}${e.type ? '，' + DTN[e.type] + '伤害' : ''}${e.bonus ? `，${e.bonus}点增伤` : ''}`;
      default: return e.k;
    }
  }
  function atkText(a) {
    const o = [];
    if (a.diff) o.push(`响应难度+${a.diff}`); if (a.base) o.push(`伤害基准+${a.base}`); if (a.bonus) o.push(`${a.bonus}点增伤`);
    if (a.mul) o.push(`伤害基准×${a.mul}`); if (a.type) o.push(DTN[a.type] + '伤害'); if (a.mp) o.push(`额外消耗${a.mp}MP`);
    return o.join('，');
  }
  function costText(c) {
    if (!c) return '';
    if (c.stages || c.alts || c.x) return c.text;
    return [c.mp != null ? c.mp + 'MP' : '', c.extraMp != null ? c.extraMp + '额外MP' : '', c.hp != null ? c.hp + 'HP' : '', c.colorCards ? Object.entries(c.colorCards).map(([k, n]) => n + '张' + CN[k] + '牌').join('+') : c.colored ? c.colored + '张有色牌' : c.same ? c.same + '张同色牌' : (c.cards != null ? c.cards + '张牌' : ''), c.ap ? c.ap + '行动点' : '', c.act ? c.act + '动作' : '', c.keys ? c.keys + '令咒' : '', c.hpMax ? c.hpMax + 'HP上限' : '', (c.other || []).join('+')].filter(Boolean).join('+');
  }
  function statusText(d) {
    const o = [];
    if (d.script) o.push('按原文自动结算');
    o.push(d.max ? `上限${d.max}层` : d.max === 0 ? '无上限' : d.maxNote ? '上限见说明' : '无上限');
    if (d.until === 'turnEnd') o.push('回合结束时清空');
    if (d.dur) o.push(`持续${d.dur}回合${d.perStack ? '（每层单独计时）' : ''}`);
    if (d.mods) o.push(Object.entries(d.mods).map(([k, n]) => `每层${({ mpMax: 'MP上限', handLimit: '手牌上限', dmg: '伤害基准', dr: '减伤', actions: '动作', hpMax: 'HP上限' })[k]}+${n}`).join('，'));
    if (d.dmgPerStack) o.push(`受到${d.fromSrc ? '施加者' : ''}攻击伤害时每层+${d.dmgPerStack}${d.consume ? '，然后清空' : ''}`);
    if (d.prevent) o.push('每层防止一次伤害');
    return o.join('，');
  }

  const api = { analyze, evtOf, fxText, atkText, costText, statusText, parseCost, cardText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SGAnalyze = api;
})(typeof self !== 'undefined' ? self : this);
